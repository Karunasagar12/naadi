import { convoSink } from './convo-log.js';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LINE_IDS, type Lang, type LineId } from '@naadi/core';
import type { Config } from '../config.js';
import { SECURITY_HEADERS } from '../security.js';
import { reportTokenOf, type Incident, type Store } from '../store.js';
import { realOpenAI, type OpenAIClient } from './openai.js';
import { AgentSession, type AgentStreamEvent, type AgentTimers, type LedgerView } from './session.js';
import { registerTextRoutes } from './text-routes.js';

export interface AgentDeps {
  /** A fake in tests. Without it, `OPENAI_API_KEY` turns the real client on; with neither, the agent is off. */
  openai?: OpenAIClient | null;
  now?: () => number;
  timers?: AgentTimers;
  /** Tests: receives a function that finds the live session of an incident. */
  sessionLookup?: (find: (id: string) => AgentSession | null) => void;
  /** Tests of the recorded fallback coach: false makes every web session use recorded lines even while Live is connected. */
  liveVoice?: boolean;
}

/** What the phone line needs from the agent routes. */
export interface AgentHubApi {
  openai: OpenAIClient | null;
  /** Live sessions now: web sessions that are live, plus every call from its answer until its bridge has closed. */
  liveCount(): number;
  /** The phone line reports how many calls it holds (answered and not yet fully closed). */
  setExternalLoad(fn: () => number): void;
  /** Creates the incident's session for a call, if the global caps allow. `null` means refused. */
  adoptCall(incidentId: string, addr: string, build: (emit: (ev: AgentStreamEvent) => void) => AgentSession): AgentSession | null;
  /** How many incidents have a session counter (for tests: it must stay bounded). */
  trackedIncidents(): number;
  /** What to do once the screen has taken the floor from this incident's call. */
  setHandover(incidentId: string, fn: (() => Promise<void>) | null): void;
}

export interface AgentRouteCtx {
  app: FastifyInstance;
  config: Config;
  store: Store;
  deps: AgentDeps;
  incidentFor: (req: FastifyRequest<{ Params: { id: string } }>) => Incident | null;
  limitedCreate: (req: FastifyRequest, reply: FastifyReply) => boolean;
  limitedEvents: (req: FastifyRequest, reply: FastifyReply) => boolean;
  /** The client address, as the rate limiter sees it. */
  address: (req: FastifyRequest) => string;
}

const SessionBodyZ = z.object({ sdp: z.string().min(1).max(60_000), lang: z.enum(['en', 'hi']), cprRunning: z.boolean().optional(), opened: z.boolean().optional() });
const PlayedZ = z.object({ confirmationId: z.number().int().nonnegative() });
const VoiceEndedZ = z.object({ confirmationId: z.number().int().nonnegative() });
const ClipEndedZ = z.object({ line: z.enum(LINE_IDS as [LineId, ...LineId[]]) });
const MicZ = z.object({ state: z.enum(['ok', 'muted', 'ended', 'dead', 'denied']) });
const ReadyZ = z.object({ handoverId: z.string().max(64).optional() });
const ButtonZ = z.object({ action: z.enum(['breathing', 'crew', 'not_breathing', 'ready', 'resume', 'reset', 'yes', 'no']) });

const KEEPALIVE_MS = 15_000;
/** Rehearsal trace helpers: a key-shaped string never reaches the log, and an incident id is shortened. */
const scrub = (s: string) => s.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[KEY]').replace(/ek_[A-Za-z0-9_-]{8,}/g, '[TOKEN]').replace(/Bearer\s+[A-Za-z0-9_.-]{12,}/g, 'Bearer [KEY]');
const incidentTag = (id: string) => id.slice(0, 6);
const MAX_HUBS = 500;
/** Streams one incident may hold open, and leash streams one token may; past it the oldest is closed. */
const MAX_STREAMS = 5;
/** Live sessions one client address may hold at once, so one person cannot take every slot. */
const MAX_LIVE_PER_ADDRESS = 3;
/** A session must end well before its incident is purged. */
const PURGE_MARGIN_MS = 3600_000;

interface Hub {
  session: AgentSession | null;
  /** The address that started the current Live session. */
  addr: string;
  /** A revive is in flight. */
  reviving: boolean;
  /** A web session is being prepared, or waits to take the floor from a call: the timer that cancels it. */
  preparing: boolean;
  pending: unknown;
  /** The id returned with the prepared session: `ready` must carry it, so a stale page cannot take the floor. */
  preparedId: string | null;
  /** The floor is moving to the screen (closing line, hang-up, then the swap): `ready` is answered again with 204. */
  handingOver: boolean;
  /** The address that asked for the prepared session: it counts against the per-address cap while it waits. */
  pendingAddr: string;
  handover: (() => Promise<void>) | null;
  subs: Set<(ev: AgentStreamEvent) => void>;
}

/** The screen has this long, after it joins a call's incident, to prove it can speak and hear. */
export const HANDOVER_READY_MS = 15_000;

export function registerAgentRoutes(ctx: AgentRouteCtx): { closeAll(): void; available(): boolean; hub: AgentHubApi; textSessionOf(id: string): AgentSession | null } {
  const { app, store } = ctx;
  const openai: OpenAIClient | null = ctx.deps.openai !== undefined ? ctx.deps.openai : ctx.config.openaiKey ? realOpenAI(ctx.config.openaiKey) : null;
  const now = ctx.deps.now ?? Date.now;
  const timers: AgentTimers = ctx.deps.timers ?? {
    set: (fn, ms) => {
      const h = setTimeout(fn, ms);
      h.unref?.();
      return h;
    },
    clear: (h) => clearTimeout(h as NodeJS.Timeout),
  };
  const hubs = new Map<string, Hub>();
  /** Open streams, oldest first, each with how to end it. */
  const agentStreams = new Map<string, Array<() => void>>();
  const leashStreams = new Map<string, Array<() => void>>();
  /** Adds a stream; if there are already MAX_STREAMS, the oldest is closed. Returns how to forget this one. */
  const track = (map: Map<string, Array<() => void>>, key: string, end: () => void): (() => void) => {
    const list = map.get(key) ?? [];
    map.set(key, list);
    list.push(end);
    while (list.length > MAX_STREAMS) list.shift()!();
    return () => {
      const i = list.indexOf(end);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) map.delete(key);
    };
  };
  /** Sessions each incident has started, for its lifetime cap. */
  const startedPer = new Map<string, number>();
  /** Counters and hubs of incidents that no longer exist are dropped, on every path that adds one. */
  const pruneStarted = () => {
    if (startedPer.size > 5000) for (const k of startedPer.keys()) if (!store.get(k)) startedPer.delete(k);
    if (hubs.size > 5000) {
      for (const [k, h] of hubs) {
        if (!store.get(k) && h.subs.size === 0) {
          h.session?.close('incident_gone');
          hubs.delete(k);
        }
      }
    }
  };
  const liveFor = (addr: string) => {
    let n = 0;
    for (const h of hubs.values()) {
      if ((h.session?.live || h.reviving) && h.addr === addr) n++;
      else if ((h.preparing || h.pending != null) && h.pendingAddr === addr) n++;
    }
    return n;
  };
  // A call counts from the moment it is answered, through OpenAI starting, until its bridge has closed: the phone
  // line holds that number. A call's own session is therefore not counted again here while it holds the floor.
  let externalLoad = () => 0;
  const liveCount = () => {
    let n = externalLoad();
    // A prepared web session (waiting for a handover) is a paid Live session: it counts until it is discarded.
    for (const h of hubs.values()) if ((h.session?.live && h.session.floor !== 'call') || h.reviving || h.preparing || h.pending != null) n++;
    return n;
  };

  const hubFor = (id: string): Hub => {
    let h = hubs.get(id);
    if (!h) {
      if (hubs.size >= MAX_HUBS) {
        for (const [k, v] of hubs) {
          // A session that is closed for good, or never was, can go. One in buttons-only mode keeps its incident.
          if (v.subs.size === 0 && (!v.session || v.session.isClosed)) {
            hubs.delete(k);
            break;
          }
        }
      }
      h = { session: null, addr: '', reviving: false, preparing: false, pending: null, preparedId: null, handingOver: false, pendingAddr: '', handover: null, subs: new Set() };
      hubs.set(id, h);
    }
    return h;
  };

  const sseHead = (reply: FastifyReply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...SECURITY_HEADERS,
    });
    // A comment line flushes the headers, so a stream opened before the session exists still connects.
    res.write(': connected\n\n');
    return res;
  };
  const frame = (ev: { event: string; data: unknown }) => `event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;

  /** One session for an incident, wired to its hub's subscribers. Live (English, Hindi) and text sessions are built alike. */
  const buildSession = (inc: Incident, lang: Lang): AgentSession => {
    const hub = hubFor(inc.id);
    return new AgentSession({
      incidentId: inc.id,
      lang,
      ...(ctx.deps.liveVoice === false ? { liveVoice: false } : {}),
      openai: openai!,
      store,
      emit: (ev) => {
        for (const sub of [...hub.subs]) sub(ev);
      },
      now,
      timers,
      fixedLines: ctx.config.agentFixedLines,
      brainModel: ctx.config.agentBrainModel,
      maxMs: ctx.config.agentMaxMinutes * 60_000,
      agentTimeoutMs: ctx.config.agentTimeoutMs,
      log: (l) => app.log.info(l, 'agent'),
      // Debugging switch, off by default: records WHAT CALLERS SAY. See convo-log.ts and .env.example.
      ...(() => {
        const convo = convoSink((m) => app.log.info(m), inc.id);
        return convo ? { convo } : {};
      })(),
      ...(process.env.AGENT_TRACE === '1' ? { trace: (l: Record<string, unknown>) => console.log('AGENT_TRACE', incidentTag(inc.id), scrub(JSON.stringify(l)).slice(0, 1500)) } : {}),
    });
  };
  registerTextRoutes({
    app,
    ctx,
    openai,
    hubFor,
    build: buildSession,
    claim: (inc, addr) => {
      if (liveCount() >= ctx.config.agentMaxSessions || liveFor(addr) >= MAX_LIVE_PER_ADDRESS || (startedPer.get(inc.id) ?? 0) >= ctx.config.agentMaxPerIncident) return null;
      startedPer.set(inc.id, (startedPer.get(inc.id) ?? 0) + 1);
      pruneStarted();
      return () => startedPer.set(inc.id, (startedPer.get(inc.id) ?? 1) - 1);
    },
  });

  app.post<{ Params: { id: string } }>('/api/agent/:id/session', async (req, reply) => {
    if (ctx.limitedCreate(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice') return reply.code(403).send({ error: 'practice_only' });
    const body = SessionBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    if (!openai) return reply.code(503).send({ reason: 'agent_unavailable' });
    const hub = hubFor(inc.id);
    // Too close to the purge: the incident would vanish under the session.
    if (inc.createdAt + ctx.config.retentionMs - PURGE_MARGIN_MS <= now()) return reply.code(503).send({ reason: 'agent_unavailable' });
    // A call holds the floor: the screen joins as a prepared session and waits, listened to by no one, until it is ready.
    const call = hub.session;
    if (call && call.floor === 'call' && call.live && !hub.reviving) {
      if (hub.preparing || hub.pending != null) return reply.code(409).send({ error: 'handover_pending' });
      const waddr = ctx.address(req);
      if ((startedPer.get(inc.id) ?? 0) >= ctx.config.agentMaxPerIncident || liveCount() >= ctx.config.agentMaxSessions || liveFor(waddr) >= MAX_LIVE_PER_ADDRESS) {
        return reply.code(503).send({ reason: 'agent_unavailable' });
      }
      startedPer.set(inc.id, (startedPer.get(inc.id) ?? 0) + 1);
      hub.preparing = true;
      hub.pendingAddr = waddr;
      try {
        const answer = await call.prepareWeb(body.data.sdp);
        const handoverId = randomBytes(8).toString('hex');
        hub.preparedId = handoverId;
        hub.pending = timers.set(() => {
          hub.pending = null;
          hub.preparedId = null;
          hub.session?.discardWeb();
          if (hub.session) startedPer.set(inc.id, Math.max(0, (startedPer.get(inc.id) ?? 1) - 1));
        }, HANDOVER_READY_MS);
        return reply.code(201).send({ sdp: answer, handoverId });
      } catch {
        startedPer.set(inc.id, Math.max(0, (startedPer.get(inc.id) ?? 1) - 1));
        return reply.code(503).send({ reason: 'agent_unavailable' });
      } finally {
        hub.preparing = false;
      }
    }
    if (hub.session?.live || hub.reviving) return reply.code(409).send({ error: 'session_live' });
    // Costs are capped. A live session is never evicted to make room: the newcomer is refused.
    const addr = ctx.address(req);
    if (
      liveCount() >= ctx.config.agentMaxSessions ||
      liveFor(addr) >= MAX_LIVE_PER_ADDRESS ||
      (startedPer.get(inc.id) ?? 0) >= ctx.config.agentMaxPerIncident
    ) {
      return reply.code(503).send({ reason: 'agent_unavailable' });
    }
    startedPer.set(inc.id, (startedPer.get(inc.id) ?? 0) + 1);
    pruneStarted();
    const undo = () => startedPer.set(inc.id, (startedPer.get(inc.id) ?? 1) - 1);

    // The incident's coach outlived its Live session (limit, idle, lost sideband): bring the AI back into the
    // same session, so the machine, the count and the ledger carry on.
    const old = hub.session;
    if (old && !old.isClosed && old.isStarted) {
      hub.reviving = true;
      hub.addr = addr;
      try {
        return reply.code(201).send({ sdp: await old.revive(body.data.sdp) });
      } catch {
        undo();
        return reply.code(503).send({ reason: 'agent_unavailable' });
      } finally {
        hub.reviving = false;
      }
    }

    const session = buildSession(inc, body.data.lang);
    // Claim the slot before the first await so a second request gets 409.
    hub.session = session;
    hub.addr = addr;
    try {
      return reply.code(201).send({ sdp: await session.start(body.data.sdp, { cprRunning: body.data.cprRunning === true, opened: body.data.opened === true }) });
    } catch {
      session.close('start_failed');
      hub.session = null;
      undo();
      return reply.code(503).send({ reason: 'agent_unavailable' });
    }
  });

  app.get<{ Params: { id: string } }>('/api/agent/:id/stream', (req, reply) => {
    if (ctx.limitedEvents(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) {
      void reply.code(404).send({ error: 'not_found' });
      return;
    }
    const hub = hubFor(inc.id);
    const res = sseHead(reply);
    const send = (ev: AgentStreamEvent) => res.write(frame(ev));
    // Every connection starts with where things are now: a phone that locked its screen comes back to the truth.
    if (hub.session) for (const ev of hub.session.snapshot()) send(ev);
    // `ended` only when the incident itself is finished. A Live session that ended is not the end of the incident.
    if (inc.ended) send({ event: 'ended', data: { reason: 'incident_ended' } });
    hub.subs.add(send);
    const beat = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
    const forget = track(agentStreams, inc.id, () => res.end());
    req.raw.on('close', () => {
      hub.subs.delete(send);
      clearInterval(beat);
      forget();
    });
  });

  app.get<{ Params: { token: string } }>('/api/leash/:token', (req, reply) => {
    if (ctx.limitedEvents(req, reply)) return;
    const inc = store.byReportToken(req.params.token);
    if (!inc || reportTokenOf(inc) !== req.params.token) {
      void reply.code(404).send({ error: 'not_found' });
      return;
    }
    const hub = hubFor(inc.id);
    const res = sseHead(reply);
    const send = (ev: AgentStreamEvent) => {
      if (ev.event === 'ledger') res.write(frame(ev));
    };
    // Replayed from the start, then live. Registering before the replay loses nothing: both are synchronous.
    for (const e of hub.session?.ledgerLog ?? ([] as LedgerView[])) res.write(frame({ event: 'ledger', data: e }));
    hub.subs.add(send);
    const beat = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
    const forget = track(leashStreams, req.params.token, () => res.end());
    req.raw.on('close', () => {
      hub.subs.delete(send);
      clearInterval(beat);
      forget();
    });
  });

  /** The small POSTs from the browser: same checks, `204` on success. */
  function action<S extends z.ZodType>(name: string, schema: S, run: (session: AgentSession, body: z.infer<S>) => void, needsLive: boolean, blockedOnCall = false) {
    app.post<{ Params: { id: string } }>(`/api/agent/:id/${name}`, async (req, reply) => {
      if (ctx.limitedEvents(req, reply)) return;
      const inc = ctx.incidentFor(req);
      if (!inc) return reply.code(404).send({ error: 'not_found' });
      const body = schema.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request' });
      const session = hubs.get(inc.id)?.session;
      if (!session) return reply.code(404).send({ error: 'no_session' });
      // A question being played is reported to a Live session. Clips and buttons carry on in buttons-only mode.
      if (needsLive && !session.live) return reply.code(410).send({ error: 'no_live_session' });
      // While a call holds the floor only the call's own audio can say a line was heard: never the web.
      if (blockedOnCall && session.floor === 'call') return reply.code(409).send({ error: 'call_holds_floor' });
      run(session, body.data);
      return reply.code(204).send();
    });
  }
  action('played', PlayedZ, (s, b) => s.onPlayed(b.confirmationId), true, true);
  action('voice-ended', VoiceEndedZ, (s, b) => s.onVoiceEnded(b.confirmationId), true, true);
  action('clip-ended', ClipEndedZ, (s, b) => s.onClipEnded(b.line), false, true);
  action('mic', MicZ, (s, b) => s.onMic(b.state), false);
  action('button', ButtonZ, (s, b) => s.onButton(b.action), false);

  // A browser that created a session and then failed to connect asks for it to end, so it does not hold a slot until the
  // time limit. Never while a call holds the floor: a failing page must not end the call's session.
  app.post<{ Params: { id: string } }>('/api/agent/:id/end', async (req, reply) => {
    if (ctx.limitedEvents(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const session = hubs.get(inc.id)?.session;
    if (!session) return reply.code(404).send({ error: 'no_session' });
    if (session.floor === 'call') return reply.code(409).send({ error: 'call_holds_floor' });
    session.close('client_gone');
    return reply.code(204).send();
  });

  // The screen reports it can speak and hear. If a call holds the floor, the floor passes to the screen now.
  app.post<{ Params: { id: string } }>('/api/agent/:id/ready', async (req, reply) => {
    if (ctx.limitedEvents(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const hub = hubs.get(inc.id);
    const session = hub?.session;
    if (!hub || !session) return reply.code(404).send({ error: 'no_session' });
    // Nothing to take over (a plain web session, or the floor already passed): harmless.
    if (session.floor !== 'call') return reply.code(204).send();
    const ask = ReadyZ.safeParse(req.body ?? {});
    if (!ask.success) return reply.code(400).send({ error: 'bad_request' });
    // The same page asking again while the floor is moving: nothing more to do.
    if (hub.handingOver && ask.data.handoverId && ask.data.handoverId === hub.preparedId) return reply.code(204).send();
    if (!session.hasPendingWeb) return reply.code(409).send({ error: 'no_handover' });
    // Only the page that was prepared last may take the floor: a late ready from an expired one is refused.
    if (!ask.data.handoverId || ask.data.handoverId !== hub.preparedId) return reply.code(409).send({ error: 'stale_handover' });
    if (hub.pending != null) timers.clear(hub.pending);
    hub.pending = 'handover'; // still holds its place in the caps until the swap is done
    hub.handingOver = true;
    // In this order, and the count runs throughout: (a) the call says its closing line and the server waits for it to
    // finish playing (at most 8 s), (b) the call is hung up and its Live session closed, (c) only then the floor
    // moves and `floor: web` goes out. A call that dropped first goes straight to (c).
    const after = hub.handover;
    hub.handover = null;
    void (async () => {
      try {
        if (after) await after();
        await session.takeFloorForWeb();
      } catch {
        session.discardWeb();
      } finally {
        hub.pending = null;
        hub.preparedId = null;
        hub.handingOver = false;
      }
    })();
    return reply.code(204).send();
  });

  ctx.deps.sessionLookup?.((id) => hubs.get(id)?.session ?? null);

  const hubApi: AgentHubApi = {
    openai,
    liveCount,
    trackedIncidents: () => startedPer.size,
    setExternalLoad(fn) {
      externalLoad = fn;
    },
    adoptCall(incidentId, addr, build) {
      if ((startedPer.get(incidentId) ?? 0) >= ctx.config.agentMaxPerIncident) return null;
      const hub = hubFor(incidentId);
      if (hub.session && !hub.session.isClosed) return null;
      pruneStarted();
      startedPer.set(incidentId, (startedPer.get(incidentId) ?? 0) + 1);
      const session = build((ev) => {
        for (const sub of [...hub.subs]) sub(ev);
      });
      hub.session = session;
      hub.addr = addr;
      return session;
    },
    setHandover(incidentId, fn) {
      hubFor(incidentId).handover = fn;
    },
  };

  return {
    hub: hubApi,
    /** The live text session of an incident, if it has one (the speech proxy listens for it differently). */
    textSessionOf: (id: string): AgentSession | null => {
      const s = hubs.get(id)?.session ?? null;
      return s && s.isText && !s.isClosed ? s : null;
    },
    /** Whether a new live session could start right now (what /api/config reports). */
    available: () => openai !== null && liveCount() < ctx.config.agentMaxSessions,
    closeAll() {
      for (const h of hubs.values()) {
        h.session?.close('server_closing');
      }
    },
  };
}
