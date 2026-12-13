import { watchStreamSocket } from './stream-socket.js';

/** After a stream socket closes, how long the call waits for Vobiz's retry before it ends. */
export const RECONNECT_GRACE_MS = 3000;
import { convoSink } from '../agent/convo-log.js';
import path from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { Config } from '../config.js';
import { buildOperatorConfig, type LiveFormat } from '../agent/prompts.js';
import type { AgentHubApi } from '../agent/routes.js';
import { AgentSession, type AgentTimers } from '../agent/session.js';
import { RateLimiter, safeEqual } from '../security.js';
import type { Store } from '../store.js';
import { CallBridge } from './bridge.js';
import { Operator } from './operator.js';
import { ShortLinks } from './shortlinks.js';
import { OPERATOR_LINES, operatorLines } from './operator-lines.js';
import { indianMobile } from './numbers.js';
import { realSms, type SmsClient } from './twilio.js';
import { realVobiz, type VobizClient } from './vobiz.js';

/**
 * The phone line's three routes. Vobiz asks `/api/call/answer` what to do with a call, then streams the call's
 * audio to `/api/call/stream`, and tells `/api/call/hangup` when it ended.
 *
 * The caller's number is kept in memory for the length of the call, only so the operator can text the link. It is
 * never written to the incident, the ledger, the stream, the report or a log. Limits are keyed by a keyed hash.
 */

export interface CallDeps {
  /** A fake in tests. Without it, VOBIZ_AUTH_ID and VOBIZ_AUTH_TOKEN turn the real client on; with neither, every webhook is refused. */
  vobiz?: VobizClient | null;
  /** A fake in tests. Without it, the TWILIO_* names turn the real client on; without them the operator's texts fail and it coaches by voice. */
  sms?: SmsClient | null;
  /** Tests: how many CallUUIDs are remembered (default 100,000). */
  maxSeenCalls?: number;
}

export interface CallRouteCtx {
  app: FastifyInstance;
  config: Config;
  store: Store;
  deps: CallDeps;
  agent: AgentHubApi;
  now: () => number;
  timers: AgentTimers;
  address: (req: FastifyRequest) => string;
  /** The simulated 108 network's "ambulance dispatched" for a practice incident (a demonstration: nothing real is sent). */
  dispatchSimulated?: (incidentId: string) => void;
}

/** A stream key unused after this long is dead, and its number is free again. */
export const STREAM_KEY_MS = 60_000;
export const MAX_CALLS_PER_NUMBER_PER_HOUR = 5;
/** A CallUUID is accepted at /answer once, for this long (and at most MAX_SEEN_CALLS are kept). */
export const CALL_ID_MEMORY_MS = 7 * 24 * 3600_000;
export const MAX_SEEN_CALLS = 100_000;
/** Vobiz may retry an Answer: within this long, before the stream connects, it gets the same XML again. */
export const ANSWER_RETRY_MS = 30_000;
/** A number we can text: digits, an optional leading +. Anything else (withheld, "anonymous") shares one bucket. */
/** A sane call id: 1 to 100 of letters, digits, underscore and hyphen (a UUID fits). */
const CALL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const USABLE_NUMBER = /^\+?[0-9]{6,15}$/;
/** The closing line of a handover is cut at this long if it never finishes. */
export const CLOSING_LINE_MS = 8000;

interface CallRec {
  incidentId: string;
  callId: string;
  numberKey: string;
  /** Only for the text message. Dropped the moment the call ends. */
  phone: string | null;
  key: string;
  used: boolean;
  ended: boolean;
  expireH: unknown;
  bridge: CallBridge | null;
  /** The stream socket now in charge of the call, its frame counter, and how many sockets this call has had. */
  sock?: WebSocket | undefined;
  early?: { frames(): number } | undefined;
  attempt?: number;
  answeredAt: number;
  xml: string;
}

const NO_SMS: SmsClient = { send: async () => ({ ok: false }) };

function formOf(body: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (body && typeof body === 'object') for (const [k, v] of Object.entries(body)) if (typeof v === 'string') out[k] = v;
  return out;
}

export function registerCallRoutes(ctx: CallRouteCtx): void {
  const { app, config, store, agent, now, timers } = ctx;
  const vobiz: VobizClient | null =
    ctx.deps.vobiz !== undefined ? ctx.deps.vobiz : config.vobizAuthId && config.vobizAuthToken ? realVobiz({ authId: config.vobizAuthId, authToken: config.vobizAuthToken, callMaxMs: config.callMaxMinutes * 60_000 }) : null;
  const baseSms: SmsClient =
    ctx.deps.sms ??
    (config.twilioAccountSid && config.twilioApiKeySid && config.twilioApiKeySecret && config.twilioFrom
      ? realSms({ accountSid: config.twilioAccountSid, apiKeySid: config.twilioApiKeySid, apiKeySecret: config.twilioApiKeySecret, from: config.twilioFrom })
      : NO_SMS);
  // At most SMS_MAX_PER_HOUR texts an hour across all calls: a loop of calls cannot run up a bill.
  const smsTimes: number[] = [];
  const sms: SmsClient = {
    async send(to, body) {
      const t = now();
      while (smsTimes.length && t - smsTimes[0]! >= 3600_000) smsTimes.shift();
      if (smsTimes.length >= config.smsMaxPerHour) return { ok: false };
      smsTimes.push(t);
      return baseSms.send(to, body);
    },
  };
  const shortLinks = new ShortLinks(20_000, path.join(config.dataDir, 'shortlinks.json'), (id) => !!store.get(id));
  const publicUrl = config.publicUrl ? config.publicUrl.replace(/\/+$/, '') : null;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    } catch (err) {
      done(err as Error);
    }
  });

  const byIncident = new Map<string, CallRec>();
  const byCallId = new Map<string, CallRec>();
  /** Numbers (as keyed hashes) with a call in progress, and when each number's recent calls began. */
  const active = new Set<string>();
  const recent = new Map<string, number[]>();
  const recentAll: number[] = [];
  /** CallUUIDs already answered, with when each may be forgotten. */
  const seenCalls = new Map<string, number>();
  const maxSeen = ctx.deps.maxSeenCalls ?? MAX_SEEN_CALLS;
  agent.setExternalLoad(() => byIncident.size);
  const numberKey = (n: string) => createHmac('sha256', config.cookieSecret).update(n).digest('hex');

  /** Only used when a webhook is refused: one secret-free line says why (see diagnoseWebhook). */
  const verifyCtx = (req: FastifyRequest) => {
    const host = req.headers.host;
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
    return { log: (line: string) => req.log.warn(line), info: (line: string) => req.log.info(line), ...(host ? { host } : {}), ...(q ? { query: q } : {}) };
  };

  const finish = (c: CallRec) => {
    if (c.ended) return;
    c.ended = true;
    c.phone = null;
    if (c.expireH != null) timers.clear(c.expireH);
    active.delete(c.numberKey);
    agent.setHandover(c.incidentId, null);
    byIncident.delete(c.incidentId);
    byCallId.delete(c.callId);
  };

  const hourCount = (k: string): number => {
    const t = now();
    const list = (recent.get(k) ?? []).filter((x) => t - x < 3600_000);
    if (list.length) recent.set(k, list);
    else recent.delete(k);
    return list.length;
  };

  app.post('/api/call/answer', async (req, reply) => {
    const form = formOf(req.body);
    if (!vobiz || !publicUrl || !vobiz.verifyWebhook(req.headers, form, `${publicUrl}/api/call/answer`, verifyCtx(req))) return reply.code(403).send({ error: 'forbidden' });
    const refuse = () => reply.type('text/xml; charset=utf-8').send(vobiz.hangupXml());
    // A withheld number is still answered: an emergency line does not hang up on hidden caller id. Such a call has
    // no number to text and is not lumped with other withheld ones in the per-number limits.
    const raw = (form.From ?? '').trim();
    const callId = form.CallUUID;
    if (!agent.openai || !callId || raw.length > 40 || !CALL_ID.test(callId)) return refuse();
    const t = now();
    // A retry of the same Answer (Vobiz does that when it does not hear back) gets the same XML: same incident, same key.
    const dup = byCallId.get(callId);
    if (dup && !dup.used && !dup.ended && t - dup.answeredAt <= ANSWER_RETRY_MS) return reply.type('text/xml; charset=utf-8').send(dup.xml);
    // Each CallUUID is accepted once for seven days: a replayed request cannot buy a second stream key.
    for (const [k, until] of seenCalls) if (until <= t) seenCalls.delete(k);
    if (seenCalls.has(callId)) return reply.code(403).send({ error: 'replayed' });
    if (seenCalls.size >= maxSeen) return refuse(); // full of unexpired ones: nothing is forgotten early
    seenCalls.set(callId, t + CALL_ID_MEMORY_MS);
    const from = USABLE_NUMBER.test(raw) ? raw : '';
    // A withheld number has nothing to share a bucket with: it is keyed by its call, so two hidden callers never block each other.
    const nk = from ? numberKey(indianMobile(from) ?? from) : `withheld:${callId}`;
    const hourAll = recentAll.filter((x) => t - x < 3600_000);
    recentAll.splice(0, recentAll.length, ...hourAll);
    // Every call counts against the cap from the moment it is answered until its bridge has closed.
    if (active.has(nk) || hourCount(nk) >= MAX_CALLS_PER_NUMBER_PER_HOUR || hourAll.length >= config.callMaxPerHour || agent.liveCount() >= config.agentMaxSessions) return refuse();
    recentAll.push(t);

    const inc = store.create('practice', 'en', 'call');
    const key = randomBytes(24).toString('base64url');
    const c: CallRec = { incidentId: inc.id, callId, numberKey: nk, phone: from || null, key, used: false, ended: false, expireH: null, bridge: null, answeredAt: t, xml: '' };
    byIncident.set(inc.id, c);
    byCallId.set(callId, c);
    active.add(nk);
    recent.set(nk, [...(recent.get(nk) ?? []), t]);
    if (recent.size > 5000) for (const k of recent.keys()) if (hourCount(k) === 0) recent.delete(k);
    c.expireH = timers.set(() => {
      if (!c.used) finish(c);
    }, STREAM_KEY_MS);
    const streamUrl = `${publicUrl.replace(/^http/, 'ws')}/api/call/stream?c=${encodeURIComponent(inc.id)}&k=${encodeURIComponent(key)}`;
    c.xml = vobiz.answerXml(streamUrl, `${publicUrl}/api/call/stream-status`);
    return reply.type('text/xml; charset=utf-8').send(c.xml);
  });

  app.get<{ Querystring: { c?: string; k?: string } }>('/api/call/stream', { websocket: true }, (socket: WebSocket, req) => {
    // First statement: frames that arrive while the rest of this handler builds the session and the bridge are held, then replayed.
    let cur: CallRec | undefined;
    // A socket that closes without ever delivering a frame may be replaced by a retry (maxRetries): the call ends only if no new
    // socket takes over within RECONNECT_GRACE_MS. A socket that was already replaced never ends it.
    const early = watchStreamSocket(socket, req, timers, (b) => {
      if (!cur || cur.sock !== socket) return;
      // A stream that delivered frames and closed is a finished call. One that never delivered anything may be retried by Vobiz.
      if ((cur.early?.frames() ?? 0) > 0) {
        b.onVobizClosed();
        return;
      }
      timers.set(() => {
        if (cur!.sock === socket) b.onVobizClosed();
      }, RECONNECT_GRACE_MS);
    });
    const c = typeof req.query.c === 'string' ? byIncident.get(req.query.c) : undefined;
    const k = typeof req.query.k === 'string' ? req.query.k : '';
    cur = c;
    // The handshake is not signed by Vobiz: the one-time key in the URL is the check. Nothing opens before it passes.
    if (!c || c.ended || !k || !safeEqual(k, c.key)) {
      socket.close(1008, 'refused');
      return;
    }
    if (c.used) {
      // A retry of the stream: accepted while the call is active and the previous socket has closed or never delivered a frame.
      const prev = c.sock;
      const alive = !!prev && prev.readyState === 1 && (c.early?.frames() ?? 0) > 0;
      if (!c.bridge || alive || (c.attempt ?? 1) >= 11) {
        socket.close(1008, 'refused');
        return;
      }
      c.attempt = (c.attempt ?? 1) + 1;
      c.sock = socket;
      c.early = early;
      try {
        if (prev && prev.readyState === 1) prev.close(1000, 'replaced');
      } catch {
        /* already gone */
      }
      const b = c.bridge;
      const ok = b.adoptSocket(
        (t) => {
          if (socket.readyState === 1) socket.send(t);
        },
        () => {
          try {
            socket.close(1000, 'done');
          } catch {
            /* already closed */
          }
        },
        c.attempt,
      );
      if (!ok) {
        socket.close(1008, 'ended');
        return;
      }
      early.attach(b);
      return;
    }
    c.used = true;
    c.sock = socket;
    c.early = early;
    c.attempt = 1;
    if (c.expireH != null) timers.clear(c.expireH);
    const inc = store.get(c.incidentId);
    if (!inc || !vobiz || !publicUrl) {
      socket.close(1011, 'unavailable');
      finish(c);
      return;
    }
    const session = agent.adoptCall(inc.id, `call:${c.numberKey.slice(0, 16)}`, (emit) =>
      new AgentSession({
        incidentId: inc.id,
        lang: 'en',
        openai: agent.openai!,
        store,
        emit,
        now,
        timers,
        fixedLines: config.agentFixedLines,
        brainModel: config.agentBrainModel,
        maxMs: config.callMaxMinutes * 60_000,
        ...(() => {
          const convo = convoSink((m) => app.log.info(m), inc.id);
          return convo ? { convo } : {};
        })(),
      }),
    );
    if (!session) {
      socket.close(1013, 'busy');
      finish(c);
      return;
    }
    let bridgeRef: CallBridge | null = null;
    const operator = new Operator({
      publicUrl,
      sms,
      phone: () => c.phone,
      incidentId: inc.id,
      incidentToken: inc.token,
      linkTimeoutMs: config.callLinkTimeoutMs,
      dispatch: () => ctx.dispatchSimulated?.(inc.id),
      shortCode: (lang) => shortLinks.make({ incidentId: inc.id, token: inc.token, lang }),
      event: (name, fields) => bridgeRef?.event(name, fields),
    });
    const bridge = new CallBridge({
      vobiz,
      openai: agent.openai!,
      agent: session,
      operator,
      callId: c.callId,
      liveConfig: (format: LiveFormat) => buildOperatorConfig('en', config.agentBrainModel, format),
      opening: OPERATOR_LINES.en.opening,
      sendToVobiz: (t) => {
        if (socket.readyState === 1) socket.send(t);
      },
      endVobiz: () => {
        try {
          socket.close(1000, 'done');
          // A clean hangup: if the peer does not answer the close, drop the socket.
          timers.set(() => {
            try {
              if (socket.readyState !== 3) (socket as unknown as { terminate(): void }).terminate();
            } catch {
              /* gone */
            }
          }, 3000);
        } catch {
          /* already closed */
        }
      },
      now,
      timers,
      maxMs: config.callMaxMinutes * 60_000,
      onEnded: () => finish(c),
      log: (line) => app.log.info(line),
      socketState: () => `ready:${socket.readyState}.frames:${early.frames()}.bytes:${(socket as unknown as { _socket?: { bytesRead?: number } })._socket?.bytesRead ?? -1}`,
      tag: createHash('sha256').update(c.callId).digest('hex').slice(0, 8),
    });
    bridgeRef = bridge;
    c.bridge = bridge;
    agent.setHandover(inc.id, () => bridge.closeWithLine(operatorLines(session.language).handoverClose, CLOSING_LINE_MS));
    early.attach(bridge);
    void bridge.start().then((ok) => {
      if (!ok) bridge.end('live_unavailable');
    });
  });

  // The short link in the text message. A code from this call maps to its incident for the incident's life; anything
  // else (unknown, expired, a gone incident) lands on the normal Start page. Neither the code nor the target is logged.
  const shortRate = new RateLimiter(20, 20 / 60);
  app.get<{ Params: { code: string } }>('/c/:code', async (req, reply) => {
    if (!shortRate.take(ctx.address(req), now())) return reply.code(429).send({ error: 'slow_down' });
    const t = shortLinks.get(req.params.code);
    const inc = t ? store.get(t.incidentId) : undefined;
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    if (!t || !inc) return reply.redirect('/', 302);
    const q = new URLSearchParams({ i: t.incidentId, t: t.token, lang: t.lang === 'hi' ? 'hi' : 'en' });
    return reply.redirect(`/coach2#${q.toString()}`, 302);
  });

  /**
   * Vobiz's stream status callback (statusCallbackUrl on <Stream>): StartStream, PlayedStream, ClearedAudio, StopStream,
   * DegradedStream, DroppedStream. Signed like the other callbacks when the signature headers are present; unsigned ones are
   * accepted only for a call that is active here, and rate limited. One INFO line per event; never a number.
   */
  const statusRate = new RateLimiter(60, 2);
  app.post('/api/call/stream-status', async (req, reply) => {
    if (!vobiz || !publicUrl) return reply.code(404).send({ error: 'not_found' });
    if (!statusRate.take(ctx.address(req), now())) return reply.code(429).send({ error: 'slow_down' });
    const form = formOf(req.body);
    const h = req.headers;
    const signed = Object.keys(h).some((x) => x.toLowerCase().startsWith('x-vobiz-signature'));
    const known = form.CallUUID ? byCallId.get(form.CallUUID) : undefined;
    if (signed ? !vobiz.verifyWebhook(h, form, `${publicUrl}/api/call/stream-status`, verifyCtx(req)) : !known) return reply.code(403).send({ error: 'forbidden' });
    const word = (v: string | undefined, n: number) => (v ?? '').replace(/[^A-Za-z0-9 _.:,;()'\/-]/g, '_').slice(0, n);
    const tag = known ? createHash('sha256').update(known.callId).digest('hex').slice(0, 8) : '-';
    const sid = form.StreamID ?? form.StreamId ?? '';
    app.log.info(`call ${tag} stream_status event=${word(form.Event, 24) || 'none'} stream=${sid ? `len${sid.length}` : 'none'} signed=${signed ? 1 : 0} error=${word(form.Error, 120) || 'none'}`);
    return reply.code(200).send('ok');
  });

  app.post('/api/call/hangup', async (req, reply) => {
    const form = formOf(req.body);
    if (!vobiz || !publicUrl || !vobiz.verifyWebhook(req.headers, form, `${publicUrl}/api/call/hangup`, verifyCtx(req))) return reply.code(403).send({ error: 'forbidden' });
    // Always 200 for a signed request: Vobiz retries anything else.
    const c = form.CallUUID ? byCallId.get(form.CallUUID) : undefined;
    if (c?.bridge) c.bridge.onVobizClosed();
    else if (c) finish(c);
    return reply.code(200).send('ok');
  });
}
