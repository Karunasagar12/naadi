import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import QRCode from 'qrcode';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { DEMO_SCRIPT, INTENTS, LANGS, LINE_IDS, isLang, keyterms, langFromBcp47, matchIntent, ui, UI, type Lang, type LineId, type UiKey } from '@naadi/core';
import type { Config } from './config.js';
import { SarvamError, parseSttMessage, sarvamErrors, sttParams, translateToEnglish } from './sarvam.js';
import {
  CONSOLE_COOKIE,
  RateLimiter,
  SECURITY_HEADERS,
  checkConsoleCookie,
  clientAddress,
  cookieHeader,
  issueConsoleCookie,
  readCookie,
  safeEqual,
} from './security.js';
import { NetworkSim, type StaffAction } from './sim.js';
import { scribeSession } from './scribe.js';
import { TextAudioPath } from './agent/text-path.js';
import { LIVE_VOICE, OPENAI_TTS_MODEL, VoiceCache, defaultSynth, elevenErrors, openaiSynth, type Synth } from './voices.js';
import { registerAgentRoutes, type AgentDeps } from './agent/routes.js';
import { registerCallRoutes, type CallDeps } from './call/routes.js';
import { Store, consoleView, reportTokenOf, reportView, summarize, type Incident, type IncidentEvent, type IncidentEventBody } from './store.js';

const LangZ = z.enum(LANGS);
const TextZ = z.string().trim().min(1).max(500);
const ClientEventZ = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('record'), record: z.string().max(40), detail: z.string().max(80).optional() }),
  z.object({ kind: z.literal('phase'), phase: z.string().max(40) }),
  z.object({ kind: z.literal('utterance'), text: TextZ, lang: LangZ.nullable(), source: z.literal('button'), intent: z.enum(INTENTS as [string, ...string[]]).nullable().optional() }),
  z.object({ kind: z.literal('location'), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(1e6).nullable() }),
  z.object({ kind: z.literal('lang'), lang: LangZ }),
  z.object({
    kind: z.literal('handover'),
    lines: z.array(z.string().max(300)).max(30),
    family: z.object({ lang: LangZ, lines: z.array(z.string().max(300)).max(30) }).optional(),
  }),
  z.object({ kind: z.literal('ended') }),
]);
const ClientItemZ = z.intersection(ClientEventZ, z.object({ cid: z.string().min(1).max(40), at: z.number().int().positive() }));
const EventsBodyZ = z.object({ events: z.array(z.unknown()).max(50) });
const CreateBodyZ = z.object({ mode: z.enum(['live', 'practice']), lang: LangZ.nullable() });

/** A request URL with the short-link code and the stream key replaced, for the request logger. */
export function redactUrl(url: unknown): string {
  return String(url ?? '')
    .replace(/^(\/c\/)[^/?#]*/, '$1[code]')
    .replace(/([?&](?:k|c)=)[^&#]*/g, '$1[redacted]');
}

export interface AppDeps {
  config: Config;
  store?: Store;
  /** Injected in tests so nothing calls Sarvam. */
  translate?: (text: string, from: Lang | null) => Promise<string>;
  /** Injected in tests; null turns server voices off. */
  synth?: Synth | null;
  /** Speak every line in the background at start (off in tests). */
  warmVoices?: boolean;
  /** Tests: the Live-voice synth for the web coach's clips (null turns it off). Default: OpenAI speech when OPENAI_API_KEY is set. */
  liveSynth?: Synth | null;
  logger?: boolean | { level?: string; stream?: { write(s: string): void } };
  /** Injected in tests so nothing calls OpenAI. Without `openai`, a key in the config turns the real client on. */
  agent?: AgentDeps;
  /** The phone line: Vobiz and Twilio, faked in tests. */
  call?: CallDeps;
}

function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers['x-incident-token'];
  return typeof h === 'string' ? h : undefined;
}

/** What a matched intent means, for staff who don't speak the family's language. */
const INTENT_GLOSS: Record<string, string> = {
  YES: 'Yes',
  NO: 'No',
  UNSURE: 'Not sure',
  NOT_BREATHING: 'Not breathing',
  BREATHING: 'Breathing',
  TIRED: 'Tired, needs to switch',
  SCARED: 'Scared',
  AMBULANCE: 'The ambulance is here',
  REPEAT: 'Please repeat',
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const store = deps.store ?? new Store(path.join(config.dataDir), config.retentionMs);
  const translate =
    deps.translate ?? (config.sarvamKey ? (t: string, l: Lang | null) => translateToEnglish(config.sarvamKey!, t, l) : null);

  const synth = deps.synth !== undefined ? deps.synth : defaultSynth(config.sarvamKey, config.elevenKey);
  const voices = synth ? new VoiceCache(config.dataDir, synth) : null;
  // The web coach (English and Hindi) hears its recorded lines in the Live voice: a separate cache, generated on first use.
  const liveVoices = deps.liveSynth !== undefined ? (deps.liveSynth ? new VoiceCache(config.dataDir, deps.liveSynth, Date.now, { subdir: 'voice-live', tag: `openai|${LIVE_VOICE}|${OPENAI_TTS_MODEL}` }) : null) : config.openaiKey ? new VoiceCache(config.dataDir, openaiSynth(config.openaiKey), Date.now, { subdir: 'voice-live', tag: `openai|${LIVE_VOICE}|${OPENAI_TTS_MODEL}` }) : null;
  const warmStop = new AbortController();
  const sim = new NetworkSim(store, config.netMinuteMs);

  const logOpts = deps.logger
    ? {
        ...(typeof deps.logger === 'object' ? deps.logger : {}),
        // The short link code and the call's stream key are secrets in a URL: the request log never carries them.
        serializers: { req: (r: any) => ({ method: r.method, url: redactUrl(r.url), host: r.host, remoteAddress: r.ip, remotePort: r.socket?.remotePort }) },
      }
    : false;
  const app = Fastify({ logger: logOpts, bodyLimit: 64 * 1024, trustProxy: true });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    // Some browsers don't count wss: as 'self', so name this host's socket origin outright.
    const host = /^[\w.:-]+$/.test(req.hostname) ? req.hostname : null;
    if (host) reply.header('content-security-policy', SECURITY_HEADERS['content-security-policy']!.replace("connect-src 'self'", `connect-src 'self' wss://${host} ws://${host}`));
    return payload;
  });

  // Per-minute limits come from config (RATE_*_PER_MIN). Bursty routes (events, report, voice)
  // start with half a minute's allowance as their bucket (at least 1), as before. Login stays fixed: it guards the PIN.
  const { rate } = config;
  const limits = {
    create: new RateLimiter(rate.sessions, rate.sessions / 60),
    events: new RateLimiter(Math.max(1, rate.events / 2), rate.events / 60),
    login: new RateLimiter(5, 5 / 60),
    tts: new RateLimiter(rate.tts, rate.tts / 60),
    report: new RateLimiter(Math.max(1, rate.report / 2), rate.report / 60),
    voice: new RateLimiter(Math.max(1, rate.voice / 2), rate.voice / 60),
    // Each socket opens a paid speech-to-text stream, so cap how fast one address can open them.
    stt: new RateLimiter(rate.stt, rate.stt / 60),
  };
  const who = (req: FastifyRequest) => clientAddress(req.headers['x-forwarded-for'], req.socket.remoteAddress);
  const limited = (lim: RateLimiter, req: FastifyRequest, reply: FastifyReply, route: string) => {
    if (lim.take(`${route}:${who(req)}`)) return false;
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
  /**
   * The judges' PIN is public, so with it the console shows practice sessions only.
   * A private CONSOLE_PIN on the server lets it see live sessions too.
   */
  const publicPin = config.consolePin === '108108';
  const consoleCanSee = (inc: Incident) => !publicPin || (inc.mode === 'practice' && inc.origin !== 'call');

  const baseUrl = (req: FastifyRequest) => {
    if (config.publicUrl) return config.publicUrl.replace(/\/$/, '');
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? req.protocol;
    return `${proto}://${req.headers.host}`;
  };

  /** Translate voice in other languages to English for the console, as its own event. */
  const addTranslation = (inc: Incident, ev: IncidentEvent) => {
    if (ev.kind !== 'utterance') return;
    if (ev.lang === 'en') return;
    // A demo script line carries its own English, written with the script.
    const scripted = ev.source === 'script' ? DEMO_SCRIPT.find((l) => l.text === ev.text) : undefined;
    if (scripted) {
      store.append(inc.id, { kind: 'translation', ref: ev.n, en: scripted.en }, Date.now(), `s:tr:${ev.n}`);
      return;
    }
    if (ev.source === 'button' && ev.intent) {
      store.append(inc.id, { kind: 'translation', ref: ev.n, en: ui('en', buttonKey(ev.lang, ev.text, ev.intent)) }, Date.now(), `s:tr:${ev.n}`);
      return;
    }
    // Without a working translator, staff still get what Naadi understood, marked as a meaning, not a translation.
    const gloss = () => {
      const meaning = ev.intent ? INTENT_GLOSS[ev.intent] : null;
      if (meaning) store.append(inc.id, { kind: 'translation', ref: ev.n, en: `[meaning] ${meaning}` }, Date.now(), `s:tr:${ev.n}`);
    };
    if (!translate) return gloss();
    translate(ev.text, ev.lang)
      .then((en) => {
        if (en) store.append(inc.id, { kind: 'translation', ref: ev.n, en }, Date.now(), `s:tr:${ev.n}`);
        else gloss();
      })
      .catch((err) => {
        app.log.warn({ err: String(err) }, 'translate failed');
        gloss();
      });
  };

  /** Whether the data folder takes writes (a Railway volume mounted for root, with the app not root, doesn't). */
  const dataWritable = () => {
    const probe = path.join(config.dataDir, '.write-probe');
    try {
      writeFileSync(probe, String(Date.now()));
      rmSync(probe, { force: true });
      return true;
    } catch {
      return false;
    }
  };

  // ---------- public API ----------

  app.get('/api/health', async () => ({
    ok: true,
    voice: Boolean(voices),
    sttEngine: config.sttProvider,
    voiceEngine: config.elevenKey ? 'elevenlabs' : config.sarvamKey ? 'sarvam' : null,
    translate: Boolean(translate),
    voiceCache: voices ? voices.stats() : null,
    voiceDisk: voices ? voices.diskStats() : null,
    dataWritable: dataWritable(),
    upstreamErrors: { ...sarvamErrors, ...Object.fromEntries(Object.entries(elevenErrors).map(([k, v]) => [`elevenlabs/${k}`, v])) },
  }));

  app.get('/api/config', async () => ({
    stt: Boolean(config.sttProvider),
    translate: Boolean(translate),
    tts: Boolean(synth),
    voices: Boolean(voices),
    /** Length of one simulated network minute, so ETAs can be labelled as demo time. */
    netMinuteMs: config.netMinuteMs,
    /** Whether the live coach can start. Says nothing else about the key. */
    agent: agentRoutes.available(),
  }));

  app.post('/api/incidents', async (req, reply) => {
    if (limited(limits.create, req, reply, 'create')) return;
    const body = CreateBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const inc = store.create(body.data.mode, body.data.lang);
    return reply.code(201).send({ id: inc.id, token: inc.token, reportUrl: `${baseUrl(req)}/r/${reportTokenOf(inc)}` });
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/events', async (req, reply) => {
    if (limited(limits.events, req, reply, 'events')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const body = EventsBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    let stored = 0;
    let skipped = 0;
    // One bad event must not cost the rest of the batch: keep every good one, count the others.
    for (const raw of body.data.events) {
      const item = ClientItemZ.safeParse(raw);
      if (!item.success) {
        skipped++;
        continue;
      }
      const { cid, at, ...rest } = item.data;
      const ev = store.append(inc.id, rest as IncidentEventBody, at, `c:${cid}`);
      if (ev) {
        stored++;
        addTranslation(inc, ev);
      }
    }
    // An empty batch is the phone's heartbeat; any batch proves the phone is still there.
    store.touch(inc.id);
    return { stored, skipped, received: body.data.events.length };
  });

  /**
   * A scripted demo line, typed rather than spoken. Practice sessions only. It goes through
   * the same matcher and translation as speech, and is marked as scripted for staff.
   */
  app.post<{ Params: { id: string } }>('/api/incidents/:id/script', async (req, reply) => {
    if (limited(limits.events, req, reply, 'events')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice' || inc.ended) return reply.code(403).send({ error: 'practice_only' });
    const body = z.object({ text: TextZ, lang: LangZ.nullable() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const match = matchIntent(body.data.text, body.data.lang);
    const ev = store.append(
      inc.id,
      { kind: 'utterance', text: body.data.text, lang: body.data.lang, source: 'script', intent: match?.intent ?? null },
      Date.now(),
      `s:script:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    );
    if (ev) addTranslation(inc, ev);
    store.touch(inc.id);
    return { intent: match?.intent ?? null };
  });

  // The coach's fixed lines in the server's voice. Only known lines, so nothing else can be spoken here.
  app.get<{ Params: { lang: string; id: string } }>('/api/voice/:lang/:id', async (req, reply) => {
    if (limited(limits.voice, req, reply, 'voice')) return;
    const { lang } = req.params;
    const id = req.params.id.replace(/\.(mp3|wav)$/, '');
    const wantLive = (req.query as { voice?: string }).voice === 'live' && (lang === 'en' || lang === 'hi') && liveVoices !== null;
    if ((!voices && !wantLive) || !isLang(lang) || !(LINE_IDS as string[]).includes(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      let audio;
      if (wantLive) {
        try {
          audio = await liveVoices!.get(lang as Lang, id as LineId);
        } catch {
          // The Live voice's speech service is down: the original voice, so the clip still plays (never the phone's own speech).
          if (!voices) throw new Error('no voice');
          audio = await voices.get(lang as Lang, id as LineId);
        }
      } else audio = await voices!.get(lang as Lang, id as LineId);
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
    const svg = await QRCode.toString(`${baseUrl(req)}/r/${reportTokenOf(inc)}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return reply.type('image/svg+xml').header('cache-control', 'private, max-age=3600').send(svg);
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/tts', async (req, reply) => {
    if (limited(limits.tts, req, reply, 'tts')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (!synth) return reply.code(503).send({ error: 'voice_unavailable' });
    const body = z.object({ text: TextZ, lang: LangZ }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    try {
      // English (the crew handover) goes through the same voices as the coach's English lines.
      const audio = await synth(body.data.lang, body.data.text);
      return reply.type(audio.type).header('cache-control', 'no-store').send(audio.bytes);
    } catch (err) {
      req.log.warn({ err: String(err) }, 'tts failed');
      return reply.code(502).send({ error: 'voice_failed', upstream: err instanceof SarvamError ? err.status : Number(/: (\d{3})$/.exec(String(err))?.[1] ?? 0) });
    }
  });

  // ---------- speech to text (proxy so the key stays on the server) ----------

  type SttOut = { type: string; [k: string]: unknown };
  /**
   * One streaming session with Sarvam for one incident. The phone's socket and the listen check
   * both run through this, so what the check hears is what a phone would hear.
   */
  function sttSession(inc: Incident, lang: Lang | null, out: (m: SttOut) => void, done: (code: number, reason: string) => void, log: FastifyRequest['log']) {
    let current = lang;
    const onFinal = (text: string, heard: Lang | null, confidence: number | null) => {
      const match = matchIntent(text, heard ?? null);
      out({ type: 'final', text, lang: heard, confidence, intent: match?.intent ?? null });
      const ev = store.append(
        inc.id,
        { kind: 'utterance', text: text.slice(0, 500), lang: heard, source: 'voice', intent: match?.intent ?? null },
        Date.now(),
        `s:stt:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      );
      if (ev) addTranslation(inc, ev);
    };
    if (config.sttProvider === 'elevenlabs') {
      // An incident with a text session (the agent coach in Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi) listens through
      // the server's own path: the microphone is gated while a confirming question plays, and each transcript is tied to the audio
      // it came from and handed to the session here, never by the browser. Every other incident is untouched.
      const text = agentRoutes.textSessionOf(inc.id);
      const path = text?.micGate ? new TextAudioPath({ now: Date.now, gate: text.micGate, scribe: () => s, deliver: (t, at, meta) => void text.textUtterance(t, at, meta) }) : null;
      const s = scribeSession({
        key: config.elevenKey!,
        url: config.elevenSttUrl,
        lang,
        log,
        done,
        out: (m) => {
          if (m.kind === 'clock_reset') path?.clockReset();
          else if (m.kind === 'final' && path) path.onFinal({ text: m.text, ...(m.words ? { words: m.words } : {}) });
          else if (m.kind === 'final') onFinal(m.text, m.lang ?? current, null);
          else if (m.kind === 'partial') out({ type: 'partial', text: m.text });
          else if (m.kind === 'error') out({ type: 'error', error: m.error });
          else out({ type: m.kind });
        },
      });
      return {
        audio: (buf: Buffer) => (path ? path.audio(buf) : s.audio(buf)),
        setLang(l: Lang) {
          current = l;
          s.setLang(l);
        },
        ping() {},
        close: () => {
          path?.dispose();
          s.close();
        },
      };
    }
    const url = `${config.sttUrl}?${sttParams(current, current ? keyterms(current) : []).toString()}`;
    const upstream = new WebSocket(url, { headers: { 'api-subscription-key': config.sarvamKey! } });
    const pending: string[] = [];
    let closed = false;
    const toUpstream = (msg: string) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(msg);
      else if (upstream.readyState === WebSocket.CONNECTING && pending.length < 30) pending.push(msg);
    };
    const finish = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
      done(code, reason);
    };
    upstream.on('open', () => {
      out({ type: 'ready' });
      for (const m of pending.splice(0)) upstream.send(m);
    });
    upstream.on('message', (data) => {
      const m = parseSttMessage(data.toString());
      if (m.kind === 'partial' && m.text) out({ type: 'partial', text: m.text });
      else if (m.kind === 'speech_start') out({ type: 'speech_start' });
      else if (m.kind === 'speech_end') out({ type: 'speech_end' });
      else if (m.kind === 'error') out({ type: 'error', error: m.error });
      else if (m.kind === 'final' && m.text) onFinal(m.text, langFromBcp47(m.bcp47) ?? current, m.confidence ?? null);
    });
    upstream.on('close', (code) => {
      // 1003: key or quota problem; 1008: idle. The app falls back to buttons either way.
      out({ type: 'closed', code });
      finish(code === 1003 ? 4003 : 4000, 'upstream_closed');
    });
    upstream.on('unexpected-response', (_r, res) => {
      log.warn({ status: res.statusCode }, 'stt upstream refused');
      out({ type: 'error', error: `upstream_http_${res.statusCode}` });
      finish(res.statusCode === 401 || res.statusCode === 403 ? 4003 : 4002, 'upstream_refused');
    });
    upstream.on('error', (err) => {
      log.warn({ err: String(err) }, 'stt upstream error');
      out({ type: 'error', error: 'upstream' });
      finish(4002, 'upstream_error');
    });
    return {
      audio(buf: Buffer) {
        if (buf.length <= 32000) toUpstream(JSON.stringify({ event: 'audio_input', audio: buf.toString('base64') }));
      },
      setLang(l: Lang) {
        current = l;
        toUpstream(JSON.stringify({ event: 'config.update', language_code: `${l}-IN`, keyterms: keyterms(l) }));
      },
      ping() {
        toUpstream(JSON.stringify({ event: 'ping' }));
      },
      close: () => finish(1000, 'client_closed'),
    };
  }

  // A phone needs one socket (two while it reconnects); more for one incident is abuse.
  const sttOpen = new Map<string, number>();
  const sttAdmit = (inc: Incident, req: FastifyRequest): (() => void) | null => {
    if (!limits.stt.take(`stt:${who(req)}`) || (sttOpen.get(inc.id) ?? 0) >= 2) return null;
    sttOpen.set(inc.id, (sttOpen.get(inc.id) ?? 0) + 1);
    let counted = true;
    return () => {
      if (!counted) return;
      counted = false;
      const n = (sttOpen.get(inc.id) ?? 1) - 1;
      if (n > 0) sttOpen.set(inc.id, n);
      else sttOpen.delete(inc.id);
    };
  };

  app.get<{ Querystring: { id?: string; token?: string; lang?: string } }>('/api/stt', { websocket: true }, (client, req) => {
    const { id, token, lang } = req.query;
    const inc = id ? store.get(id) : undefined;
    if (!inc || !token || !safeEqual(token, inc.token)) {
      client.close(4004, 'not_found');
      return;
    }
    if (!config.sttProvider) {
      client.close(4001, 'stt_unavailable');
      return;
    }
    const release = sttAdmit(inc, req);
    if (!release) {
      client.close(4029, 'too_many');
      return;
    }
    const session = sttSession(
      inc,
      isLang(lang) ? lang : null,
      (m) => {
        if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(m));
      },
      (code, reason) => {
        release();
        if (client.readyState === WebSocket.OPEN) client.close(code, reason);
      },
      req.log,
    );
    client.on('message', (data, isBinary) => {
      if (isBinary) {
        session.audio(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }
      let msg: { type?: string; lang?: string };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'lang' && isLang(msg.lang)) session.setLang(msg.lang);
      else if (msg.type === 'ping') session.ping();
    });
    client.on('close', () => session.close());
  });

  /**
   * Listen check, for practice sessions only: the same Sarvam session a phone's socket opens,
   * fed with recorded 16 kHz PCM at real-time pace. Lets a test bench without a microphone (or
   * behind a proxy that drops sockets) prove that speech in, intent out works on this deploy.
   */
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 600_000 }, (_req, body, done) => done(null, body));
  app.post<{ Params: { id: string }; Querystring: { lang?: string } }>('/api/incidents/:id/listen-check', { bodyLimit: 600_000 }, async (req, reply) => {
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice') return reply.code(403).send({ error: 'practice_only' });
    if (!config.sttProvider) return reply.code(503).send({ error: 'stt_unavailable' });
    const pcm = req.body;
    if (!Buffer.isBuffer(pcm) || pcm.length < 3200 || pcm.length > 16 * 32000) return reply.code(400).send({ error: 'bad_audio' });
    const release = sttAdmit(inc, req);
    if (!release) return reply.code(429).send({ error: 'too_many_requests' });
    const lang = req.query.lang;
    const events: SttOut[] = [];
    let ended: { code: number; reason: string } | null = null;
    let ready = false;
    const session = sttSession(
      inc,
      isLang(lang) ? lang : null,
      (m) => {
        events.push(m);
        if (m.type === 'ready') ready = true;
      },
      (code, reason) => {
        ended = { code, reason };
        release();
      },
      req.log,
    );
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      const t0 = Date.now();
      while (!ready && !ended && Date.now() - t0 < 8000) await sleep(20);
      if (!ready) return reply.code(502).send({ error: 'upstream_not_ready', events, ended });
      const frame = 3200; // 100 ms, as the phone's worklet sends
      const silence = Buffer.alloc(frame);
      for (let i = 0; i < 5; i++, await sleep(100)) session.audio(silence);
      for (let i = 0; i < pcm.length && !ended; i += frame, await sleep(100)) {
        const chunk = Buffer.alloc(frame);
        pcm.copy(chunk, 0, i, Math.min(pcm.length, i + frame));
        session.audio(chunk);
      }
      // Quiet after speech, so voice-activity detection closes the utterance as in a real room.
      const stop = Date.now() + 6000;
      while (!ended && Date.now() < stop) {
        session.audio(silence);
        await sleep(100);
        if (events.some((e) => e.type === 'final') && Date.now() > stop - 3500) break;
      }
      return { ready, finals: events.filter((e) => e.type === 'final'), errors: events.filter((e) => e.type === 'error'), ended };
    } finally {
      session.close();
      release();
    }
  });

  // ---------- rescue network ----------

  /** The family phone's downlink: network events only, as server-sent events over an authorised fetch. */
  app.get<{ Params: { id: string } }>('/api/incidents/:id/net', (req, reply) => {
    const inc = incidentFor(req);
    if (!inc) {
      void reply.code(404).send({ error: 'not_found' });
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
    const netOnly = (evs: IncidentEvent[]) => evs.flatMap((e) => (e.kind === 'net' ? [{ n: e.n, at: e.at, ev: e.ev }] : []));
    write('snapshot', { events: netOnly(inc.events) });
    const off = store.onChange((i, ev) => {
      if (i.id === inc.id && ev?.kind === 'net') write('net', { n: ev.n, at: ev.at, ev: ev.ev });
    });
    const beat = setInterval(() => res.write(': keepalive\n\n'), 20000);
    req.raw.on('close', () => {
      off();
      clearInterval(beat);
    });
  });

  const ActZ = z.object({
    action: z.enum(['dispatch_ambulance', 'alert_responders', 'prealert_hospital', 'ambulance_arrived', 'hospital_ready', 'responder_accept', 'responder_decline', 'responder_arrived']),
    responderId: z.string().max(10).optional(),
  });

  /** 108, ambulance crew, hospital and responder actions. All simulated; staff sign in with the console PIN. */
  app.post<{ Params: { id: string } }>('/api/staff/incidents/:id/act', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    // Everyone has the public PIN, so with it the console only watches: anyone could otherwise
    // dispatch or land an ambulance in someone else's practice run. The demo page drives its own run.
    if (publicPin) return reply.code(403).send({ error: 'view_only' });
    if (limited(limits.events, req, reply, 'act')) return;
    const inc = store.get(req.params.id);
    if (!inc || !consoleCanSee(inc)) return reply.code(404).send({ error: 'not_found' });
    // Responders, the ambulance and the hospital are simulated, so they only ever answer practice sessions.
    if (inc.mode !== 'practice') return reply.code(403).send({ error: 'practice_only' });
    const body = ActZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const done = sim.act(inc, body.data.action as StaffAction, body.data.responderId);
    return reply.code(done ? 200 : 409).send({ ok: done });
  });

  /**
   * The live demo page drives its own practice session with that session's token, so it
   * needs no console PIN and can only ever touch the run it started.
   */
  app.post<{ Params: { id: string } }>('/api/incidents/:id/demo-act', async (req, reply) => {
    if (limited(limits.events, req, reply, 'act')) return;
    const inc = incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice' || inc.ended) return reply.code(403).send({ error: 'practice_only' });
    const body = ActZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const done = sim.act(inc, body.data.action as StaffAction, body.data.responderId);
    return reply.code(done ? 200 : 409).send({ ok: done });
  });

  /** The demo page's view of its own practice session: the summary, every event, live. */
  app.get<{ Params: { id: string } }>('/api/incidents/:id/watch', (req, reply) => {
    const inc = incidentFor(req);
    if (!inc || inc.mode !== 'practice') {
      void reply.code(404).send({ error: 'not_found' });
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
    write('detail', { summary: summarize(inc), detail: consoleView(inc) });
    const off = store.onChange((i, ev) => {
      if (i.id !== inc.id) return;
      write('incident', summarize(i));
      if (ev) write('event', { id: i.id, event: ev });
    });
    const beat = setInterval(() => res.write(': keepalive\n\n'), 20000);
    req.raw.on('close', () => {
      off();
      clearInterval(beat);
    });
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

  app.get('/api/console/me', async (req) => ({ ok: isConsole(req), viewOnly: publicPin }));

  app.get('/api/console/incidents', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    return { incidents: store.list().filter(consoleCanSee).map(summarize) };
  });

  app.get<{ Params: { id: string } }>('/api/console/incidents/:id', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    const inc = store.get(req.params.id);
    if (!inc || !consoleCanSee(inc)) return reply.code(404).send({ error: 'not_found' });
    return consoleView(inc);
  });

  // Speak a language's fixed lines ahead of a demo, from the console, instead of on every deploy.
  let warming: Promise<number> | null = null;
  app.post('/api/console/voices/warm', async (req, reply) => {
    if (!isConsole(req)) return reply.code(401).send({ error: 'login_required' });
    if (!voices) return reply.code(503).send({ error: 'voice_unavailable' });
    const body = z.object({ langs: z.array(LangZ).min(1).max(8) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    if (warming) return reply.code(409).send({ error: 'already_warming' });
    warming = voices.warm(body.data.langs, warmStop.signal).finally(() => (warming = null));
    return reply.code(202).send({ warming: body.data.langs });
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
    write('snapshot', { incidents: store.list().filter(consoleCanSee).map(summarize) });
    const off = store.onChange((inc, ev) => {
      if (!consoleCanSee(inc)) return;
      write('incident', summarize(inc));
      if (ev) write('event', { id: inc.id, event: ev });
    });
    const beat = setInterval(() => res.write(': keepalive\n\n'), 20000);
    req.raw.on('close', () => {
      off();
      clearInterval(beat);
    });
  });

  // ---------- live coach (agent) ----------

  const agentRoutes = registerAgentRoutes({
    app,
    config,
    store,
    deps: deps.agent ?? {},
    incidentFor,
    limitedCreate: (req, reply) => limited(limits.create, req, reply, 'create'),
    limitedEvents: (req, reply) => limited(limits.events, req, reply, 'events'),
    address: who,
  });
  app.addHook('onClose', async () => agentRoutes.closeAll());

  // ---------- phone line ----------

  registerCallRoutes({
    // The demonstration dispatch on the phone line: the same simulated event the console's dispatch button writes, practice incidents only.
    dispatchSimulated: (id) => {
      const inc = store.get(id);
      if (inc && inc.mode === 'practice' && !inc.ended) sim.act(inc, 'dispatch_ambulance');
    },
    app,
    config,
    store,
    deps: deps.call ?? {},
    agent: agentRoutes.hub,
    now: deps.agent?.now ?? Date.now,
    timers: deps.agent?.timers ?? {
      set: (fn, ms) => {
        const h = setTimeout(fn, ms);
        h.unref?.();
        return h;
      },
      clear: (h) => clearTimeout(h as NodeJS.Timeout),
    },
    address: who,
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
  app.addHook('onClose', async () => {
    clearInterval(purgeTimer);
    sim.stopAll();
    warmStop.abort();
  });
  if (voices && deps.warmVoices) {
    // Each deploy starts with an empty voice cache, and every line spoken costs credits. So with
    // ElevenLabs nothing is spoken ahead unless VOICE_WARM names languages (or the console asks).
    const raw = process.env.VOICE_WARM ?? (config.elevenKey ? '' : 'hi,en,ta,te');
    const langs = raw.split(',').map((l) => l.trim()).filter(isLang);
    if (langs.length)
      app.addHook('onReady', async () => {
        void voices.warm(langs, warmStop.signal).then((failed) => app.log.info({ failed, langs }, 'voices ready'));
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
    case 'SCARED':
      return 'scared' as const;
    case 'AMBULANCE':
      return 'ambulance' as const;
    default:
      return 'repeat' as const;
  }
}
