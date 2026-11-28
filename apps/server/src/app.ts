import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import QRCode from 'qrcode';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { INTENTS, LANGS, LINE_IDS, isLang, keyterms, langFromBcp47, matchIntent, ui, UI, type Lang, type LineId, type UiKey } from '@naadi/core';
import type { Config } from './config.js';
import { parseSttMessage, speak, sttParams, translateToEnglish } from './sarvam.js';
import {
  CONSOLE_COOKIE,
  RateLimiter,
  SECURITY_HEADERS,
  checkConsoleCookie,
  cookieHeader,
  issueConsoleCookie,
  readCookie,
  safeEqual,
} from './security.js';
import { VoiceCache, defaultSynth, type Synth } from './voices.js';
import { Store, consoleView, reportView, summarize, type Incident, type IncidentEvent, type IncidentEventBody } from './store.js';

const LangZ = z.enum(LANGS);
const TextZ = z.string().trim().min(1).max(500);
const ClientEventZ = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('record'), record: z.string().max(40), detail: z.string().max(80).optional() }),
  z.object({ kind: z.literal('phase'), phase: z.string().max(40) }),
  z.object({ kind: z.literal('utterance'), text: TextZ, lang: LangZ.nullable(), source: z.literal('button'), intent: z.enum(INTENTS as [string, ...string[]]).nullable().optional() }),
  z.object({ kind: z.literal('location'), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(1e6).nullable() }),
  z.object({ kind: z.literal('lang'), lang: LangZ }),
  z.object({ kind: z.literal('handover'), lines: z.array(z.string().max(300)).max(30) }),
  z.object({ kind: z.literal('ended') }),
]);
const EventsBodyZ = z.object({
  events: z
    .array(z.intersection(ClientEventZ, z.object({ cid: z.string().min(1).max(40), at: z.number().int().positive() })))
    .max(50),
});
const CreateBodyZ = z.object({ mode: z.enum(['live', 'practice']), lang: LangZ.nullable() });

export interface AppDeps {
  config: Config;
  store?: Store;
  /** Injected in tests so nothing calls Sarvam. */
  translate?: (text: string, from: Lang | null) => Promise<string>;
  /** Injected in tests; null turns server voices off. */
  synth?: Synth | null;
  /** Speak every line in the background at start (off in tests). */
  warmVoices?: boolean;
  logger?: boolean;
}

function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers['x-incident-token'];
  return typeof h === 'string' ? h : undefined;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const store = deps.store ?? new Store(path.join(config.dataDir), config.retentionMs);
  const translate =
    deps.translate ?? (config.sarvamKey ? (t: string, l: Lang | null) => translateToEnglish(config.sarvamKey!, t, l) : null);

  const synth = deps.synth !== undefined ? deps.synth : defaultSynth(config.sarvamKey, config.elevenKey);
  const voices = synth ? new VoiceCache(config.dataDir, synth) : null;

  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 64 * 1024, trustProxy: true });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    // Some browsers don't count wss: as 'self', so name this host's socket origin outright.
    const host = /^[\w.:-]+$/.test(req.hostname) ? req.hostname : null;
    if (host) reply.header('content-security-policy', SECURITY_HEADERS['content-security-policy']!.replace("connect-src 'self'", `connect-src 'self' wss://${host} ws://${host}`));
    return payload;
  });

  const limits = {
    create: new RateLimiter(10, 10 / 60),
    events: new RateLimiter(120, 4),
    login: new RateLimiter(5, 5 / 60),
    tts: new RateLimiter(10, 10 / 60),
    report: new RateLimiter(60, 2),
    voice: new RateLimiter(120, 4),
    // Each socket opens a paid speech-to-text stream, so cap how fast one address can open them.
    stt: new RateLimiter(30, 30 / 60),
  };
  // A phone needs one socket (two while it reconnects); more for one incident is abuse.
  const sttOpen = new Map<string, number>();
  const limited = (lim: RateLimiter, req: FastifyRequest, reply: FastifyReply, route: string) => {
    if (lim.take(`${route}:${req.ip}`)) return false;
    void reply.code(429).send({ error: 'too_many_requests' });
    return true;
  };

  const incidentFor = (req: FastifyRequest<{ Params: { id: string } }>): Incident | null => {
    const inc = store.get(req.params.id);
    const tok = bearer(req);
    if (!inc || !tok || !safeEqual(tok, inc.token)) return null;
    return inc;
  };

  const isConsole = (req: FastifyRequest) => checkConsoleCookie(config.cookieSecret, readCookie(req.headers.cookie, CONSOLE_COOKIE));

  const baseUrl = (req: FastifyRequest) => {
    if (config.publicUrl) return config.publicUrl.replace(/\/$/, '');
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? req.protocol;
    return `${proto}://${req.headers.host}`;
  };

  /** Translate voice in other languages to English for the console, as its own event. */
  const addTranslation = (inc: Incident, ev: IncidentEvent) => {
    if (ev.kind !== 'utterance' || !translate) return;
    if (ev.lang === 'en') return;
    if (ev.source === 'button' && ev.intent) {
      store.append(inc.id, { kind: 'translation', ref: ev.n, en: ui('en', buttonKey(ev.lang, ev.text, ev.intent)) }, Date.now(), `s:tr:${ev.n}`);
      return;
    }
    translate(ev.text, ev.lang)
      .then((en) => {
        if (en) store.append(inc.id, { kind: 'translation', ref: ev.n, en }, Date.now(), `s:tr:${ev.n}`);
      })
      .catch((err) => app.log.warn({ err: String(err) }, 'translate failed'));
  };

  // ---------- public API ----------

  app.get('/api/health', async () => ({
    ok: true,
    voice: Boolean(config.sarvamKey),
    translate: Boolean(translate),
    voiceCache: voices ? voices.stats() : null,
  }));

  app.get('/api/config', async () => ({
    stt: Boolean(config.sarvamKey),
    translate: Boolean(translate),
    tts: Boolean(config.sarvamKey),
    voices: Boolean(voices),
    demoPin: config.consolePin === '108108',
  }));

  app.post('/api/incidents', async (req, reply) => {
    if (limited(limits.create, req, reply, 'create')) return;
    const body = CreateBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const inc = store.create(body.data.mode, body.data.lang);
    return reply.code(201).send({ id: inc.id, token: inc.token, reportUrl: `${baseUrl(req)}/r/${inc.token}` });
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/events', async (req, reply) => {
    if (limited(limits.events, req, reply, 'events')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const body = EventsBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    let stored = 0;
    for (const e of body.data.events) {
      const { cid, at, ...rest } = e;
      const ev = store.append(inc.id, rest as IncidentEventBody, at, `c:${cid}`);
      if (ev) {
        stored++;
        addTranslation(inc, ev);
      }
    }
    // An empty batch is the phone's heartbeat; any batch proves the phone is still there.
    store.touch(inc.id);
    return { stored, received: body.data.events.length };
  });

  // The coach's fixed lines in the server's voice. Only known lines, so nothing else can be spoken here.
  app.get<{ Params: { lang: string; id: string } }>('/api/voice/:lang/:id', async (req, reply) => {
    if (limited(limits.voice, req, reply, 'voice')) return;
    const { lang } = req.params;
    const id = req.params.id.replace(/\.(mp3|wav)$/, '');
    if (!voices || !isLang(lang) || !(LINE_IDS as string[]).includes(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const audio = await voices.get(lang, id as LineId);
      return reply.type(audio.type).header('cache-control', 'public, max-age=86400').send(audio.bytes);
    } catch (err) {
      req.log.warn({ err: (err as Error).message, lang, id }, 'voice failed');
      return reply.code(503).send({ error: 'voice_unavailable' });
    }
  });

  app.get<{ Params: { token: string } }>('/api/report/:token', async (req, reply) => {
    if (limited(limits.report, req, reply, 'report')) return;
    const inc = store.byReportToken(req.params.token);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    return reportView(inc);
  });

  app.get<{ Params: { token: string } }>('/api/report/:token/qr.svg', async (req, reply) => {
    const inc = store.byReportToken(req.params.token);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const svg = await QRCode.toString(`${baseUrl(req)}/r/${inc.token}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return reply.type('image/svg+xml').header('cache-control', 'private, max-age=3600').send(svg);
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/tts', async (req, reply) => {
    if (limited(limits.tts, req, reply, 'tts')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (!config.sarvamKey) return reply.code(503).send({ error: 'voice_unavailable' });
    const body = z.object({ text: TextZ, lang: LangZ }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    try {
      const wav = await speak(config.sarvamKey, body.data.text, body.data.lang);
      return reply.type('audio/wav').header('cache-control', 'no-store').send(wav);
    } catch (err) {
      req.log.warn({ err: String(err) }, 'tts failed');
      return reply.code(502).send({ error: 'voice_failed' });
    }
  });

  // ---------- speech to text (proxy so the key stays on the server) ----------

  app.get<{ Querystring: { id?: string; token?: string; lang?: string } }>('/api/stt', { websocket: true }, (client, req) => {
    const { id, token, lang } = req.query;
    const inc = id ? store.get(id) : undefined;
    if (!inc || !token || !safeEqual(token, inc.token)) {
      client.close(4004, 'not_found');
      return;
    }
    if (!config.sarvamKey) {
      client.close(4001, 'stt_unavailable');
      return;
    }
    if (!limits.stt.take(`stt:${req.ip}`) || (sttOpen.get(inc.id) ?? 0) >= 2) {
      client.close(4029, 'too_many');
      return;
    }
    sttOpen.set(inc.id, (sttOpen.get(inc.id) ?? 0) + 1);
    let counted = true;
    const uncount = () => {
      if (!counted) return;
      counted = false;
      const n = (sttOpen.get(inc.id) ?? 1) - 1;
      if (n > 0) sttOpen.set(inc.id, n);
      else sttOpen.delete(inc.id);
    };
    let current: Lang | null = isLang(lang) ? lang : null;
    const url = `${config.sttUrl}?${sttParams(current, current ? keyterms(current) : []).toString()}`;
    const upstream = new WebSocket(url, { headers: { 'api-subscription-key': config.sarvamKey } });
    const pending: string[] = [];
    let closed = false;
    const send = (obj: unknown) => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(obj));
    };
    const toUpstream = (msg: string) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(msg);
      else if (upstream.readyState === WebSocket.CONNECTING && pending.length < 30) pending.push(msg);
    };
    const finish = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      uncount();
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
      if (client.readyState === WebSocket.OPEN) client.close(code, reason);
    };

    upstream.on('open', () => {
      send({ type: 'ready' });
      for (const m of pending.splice(0)) upstream.send(m);
    });
    upstream.on('message', (data) => {
      const m = parseSttMessage(data.toString());
      if (m.kind === 'partial' && m.text) send({ type: 'partial', text: m.text });
      else if (m.kind === 'speech_start') send({ type: 'speech_start' });
      else if (m.kind === 'speech_end') send({ type: 'speech_end' });
      else if (m.kind === 'error') send({ type: 'error', error: m.error });
      else if (m.kind === 'final' && m.text) {
        const heard = langFromBcp47(m.bcp47) ?? current;
        const match = matchIntent(m.text, heard ?? null);
        send({ type: 'final', text: m.text, lang: heard, confidence: m.confidence ?? null, intent: match?.intent ?? null });
        const ev = store.append(
          inc.id,
          { kind: 'utterance', text: m.text.slice(0, 500), lang: heard, source: 'voice', intent: match?.intent ?? null },
          Date.now(),
          `s:stt:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        );
        if (ev) addTranslation(inc, ev);
      }
    });
    upstream.on('close', (code) => {
      // 1003: key or quota problem; 1008: idle. The app falls back to buttons either way.
      send({ type: 'closed', code });
      finish(code === 1003 ? 4003 : 4000, 'upstream_closed');
    });
    upstream.on('unexpected-response', (_r, res) => {
      req.log.warn({ status: res.statusCode }, 'stt upstream refused');
      send({ type: 'error', error: `upstream_http_${res.statusCode}` });
      finish(res.statusCode === 401 || res.statusCode === 403 ? 4003 : 4002, 'upstream_refused');
    });
    upstream.on('error', (err) => {
      req.log.warn({ err: String(err) }, 'stt upstream error');
      send({ type: 'error', error: 'upstream' });
      finish(4002, 'upstream_error');
    });

    client.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (buf.length > 32000) return;
        toUpstream(JSON.stringify({ event: 'audio_input', audio: buf.toString('base64') }));
        return;
      }
      let msg: { type?: string; lang?: string };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'lang' && isLang(msg.lang)) {
        current = msg.lang;
        toUpstream(JSON.stringify({ event: 'config.update', language_code: `${msg.lang}-IN`, keyterms: keyterms(msg.lang) }));
      } else if (msg.type === 'ping') {
        toUpstream(JSON.stringify({ event: 'ping' }));
      }
    });
    client.on('close', () => finish(1000, 'client_closed'));
  });

  // ---------- 108 console ----------

  app.post('/api/console/login', async (req, reply) => {
    if (limited(limits.login, req, reply, 'login')) return;
    const body = z.object({ pin: z.string().max(40) }).safeParse(req.body);
    if (!body.success || !safeEqual(body.data.pin, config.consolePin)) return reply.code(401).send({ error: 'wrong_pin' });
    reply.header('set-cookie', cookieHeader(CONSOLE_COOKIE, issueConsoleCookie(config.cookieSecret), { maxAgeSec: 12 * 3600, secure: config.secureCookies }));
    return { ok: true };
  });

  app.post('/api/console/logout', async (_req, reply) => {
    reply.header('set-cookie', cookieHeader(CONSOLE_COOKIE, '', { maxAgeSec: 0, secure: config.secureCookies }));
    return { ok: true };
  });

  app.get('/api/console/me', async (req) => ({ ok: isConsole(req) }));

  app.get('/api/console/incidents', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    return { incidents: store.list().map(summarize) };
  });

  app.get<{ Params: { id: string } }>('/api/console/incidents/:id', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    const inc = store.get(req.params.id);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    return consoleView(inc);
  });

  app.get('/api/console/stream', (req, reply) => {
    if (!isConsole(req)) {
      void reply.code(401).send({ error: 'login_required' });
      return;
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...SECURITY_HEADERS,
    });
    const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    write('snapshot', { incidents: store.list().map(summarize) });
    const off = store.onChange((inc, ev) => {
      write('incident', summarize(inc));
      if (ev) write('event', { id: inc.id, event: ev });
    });
    const beat = setInterval(() => res.write(': keepalive\n\n'), 20000);
    req.raw.on('close', () => {
      off();
      clearInterval(beat);
    });
  });

  // ---------- the web app ----------

  if (config.webDir && existsSync(path.join(config.webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      setHeaders: (res, file) => {
        if (file.endsWith('sw.js') || file.endsWith('index.html') || file.endsWith('manifest.webmanifest')) res.header('cache-control', 'no-cache');
        else if (file.includes(`${path.sep}assets${path.sep}`)) res.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.header('cache-control', 'no-cache').sendFile('index.html');
      return reply.code(404).send({ error: 'not_found' });
    });
  } else {
    app.get('/', async (_req, reply) => reply.type('text/plain').send('Naadi API is running. Build the web app (npm run build) to serve the UI.'));
  }

  const purgeTimer = setInterval(() => store.purge(), 10 * 60_000);
  purgeTimer.unref();
  const warmStop = new AbortController();
  app.addHook('onClose', async () => {
    clearInterval(purgeTimer);
    warmStop.abort();
  });
  if (voices && deps.warmVoices) {
    app.addHook('onReady', async () => {
      // Hero languages up front; the other four are spoken the first time someone needs them.
      void voices.warm(['hi', 'en', 'ta', 'te'], warmStop.signal).then((failed) => app.log.info({ failed }, 'voices ready'));
    });
  }

  return app;
}

/** The English for a tapped button: the same button's label in English, found by its text, else by its intent. */
function buttonKey(lang: Lang | null, text: string, intent: string): UiKey {
  const table = lang ? (UI[lang] as Record<UiKey, string> | undefined) : undefined;
  if (table) for (const k of Object.keys(table) as UiKey[]) if (table[k] === text) return k;
  return intentLabel(intent);
}

function intentLabel(intent: string): UiKey {
  switch (intent) {
    case 'YES':
      return 'yes' as const;
    case 'NO':
      return 'no' as const;
    case 'UNSURE':
      return 'notSure' as const;
    case 'NOT_BREATHING':
      return 'notBreathing' as const;
    case 'BREATHING':
      return 'breathing' as const;
    case 'TIRED':
      return 'tired' as const;
    case 'AMBULANCE':
      return 'ambulance' as const;
    default:
      return 'repeat' as const;
  }
}
