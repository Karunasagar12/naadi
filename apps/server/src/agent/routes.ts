import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LINE_IDS, type LineId } from '@naadi/core';
import type { Config } from '../config.js';
import { SECURITY_HEADERS } from '../security.js';
import { reportTokenOf, type Incident, type Store } from '../store.js';
import { realOpenAI, type OpenAIClient } from './openai.js';
import { AgentSession, type AgentStreamEvent, type AgentTimers, type LedgerView } from './session.js';

export interface AgentDeps {
  /** A fake in tests. Without it, `OPENAI_API_KEY` turns the real client on; with neither, the agent is off. */
  openai?: OpenAIClient | null;
  now?: () => number;
  timers?: AgentTimers;
}

export interface AgentRouteCtx {
  app: FastifyInstance;
  config: Config;
  store: Store;
  deps: AgentDeps;
  incidentFor: (req: FastifyRequest<{ Params: { id: string } }>) => Incident | null;
  limitedCreate: (req: FastifyRequest, reply: FastifyReply) => boolean;
  limitedEvents: (req: FastifyRequest, reply: FastifyReply) => boolean;
}

const SessionBodyZ = z.object({ sdp: z.string().min(1).max(60_000), lang: z.enum(['en', 'hi']) });
const PlayedZ = z.object({ confirmationId: z.number().int().nonnegative() });
const ClipEndedZ = z.object({ line: z.enum(LINE_IDS as [LineId, ...LineId[]]) });
const ButtonZ = z.object({ action: z.enum(['breathing', 'crew', 'not_breathing', 'ready', 'resume', 'reset']) });

const KEEPALIVE_MS = 15_000;
const MAX_HUBS = 500;
/** Streams one incident may hold open, and leash streams one token may; past it the oldest is closed. */
const MAX_STREAMS = 5;
/** A session must end well before its incident is purged. */
const PURGE_MARGIN_MS = 3600_000;

interface Hub {
  session: AgentSession | null;
  subs: Set<(ev: AgentStreamEvent) => void>;
}

export function registerAgentRoutes(ctx: AgentRouteCtx): { closeAll(): void; available(): boolean } {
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
  const liveCount = () => {
    let n = 0;
    for (const h of hubs.values()) if (h.session?.live) n++;
    return n;
  };

  const hubFor = (id: string): Hub => {
    let h = hubs.get(id);
    if (!h) {
      if (hubs.size >= MAX_HUBS) {
        for (const [k, v] of hubs) {
          if (v.subs.size === 0 && !v.session?.live) {
            hubs.delete(k);
            break;
          }
        }
      }
      h = { session: null, subs: new Set() };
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

  app.post<{ Params: { id: string } }>('/api/agent/:id/session', async (req, reply) => {
    if (ctx.limitedCreate(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice') return reply.code(403).send({ error: 'practice_only' });
    const body = SessionBodyZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    if (!openai) return reply.code(503).send({ reason: 'agent_unavailable' });
    const hub = hubFor(inc.id);
    if (hub.session?.live) return reply.code(409).send({ error: 'session_live' });
    // Too close to the purge: the incident would vanish under the session.
    if (inc.createdAt + ctx.config.retentionMs - PURGE_MARGIN_MS < now()) return reply.code(503).send({ reason: 'agent_unavailable' });
    // Costs are capped. A live session is never evicted to make room: the newcomer is refused.
    if (liveCount() >= ctx.config.agentMaxSessions || (startedPer.get(inc.id) ?? 0) >= ctx.config.agentMaxPerIncident) {
      return reply.code(503).send({ reason: 'agent_unavailable' });
    }
    const session = new AgentSession({
      incidentId: inc.id,
      lang: body.data.lang,
      openai,
      store,
      emit: (ev) => {
        for (const sub of [...hub.subs]) sub(ev);
      },
      now,
      timers,
      fixedLines: ctx.config.agentFixedLines,
      brainModel: ctx.config.agentBrainModel,
      maxMs: ctx.config.agentMaxMinutes * 60_000,
    });
    // Claim the slot before the first await so a second request gets 409.
    // A session that lost its sideband is replaced: end it (and its paid OpenAI session) now.
    hub.session?.close('replaced');
    hub.session = session;
    startedPer.set(inc.id, (startedPer.get(inc.id) ?? 0) + 1);
    if (startedPer.size > 5000) for (const k of startedPer.keys()) if (!store.get(k)) startedPer.delete(k);
    try {
      const sdp = await session.start(body.data.sdp);
      return reply.code(201).send({ sdp });
    } catch {
      session.close('start_failed');
      hub.session = null;
      startedPer.set(inc.id, (startedPer.get(inc.id) ?? 1) - 1);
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
  function action<S extends z.ZodType>(name: string, schema: S, run: (session: AgentSession, body: z.infer<S>) => void) {
    app.post<{ Params: { id: string } }>(`/api/agent/:id/${name}`, async (req, reply) => {
      if (ctx.limitedEvents(req, reply)) return;
      const inc = ctx.incidentFor(req);
      if (!inc) return reply.code(404).send({ error: 'not_found' });
      const body = schema.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request' });
      const session = hubs.get(inc.id)?.session;
      if (!session) return reply.code(404).send({ error: 'no_session' });
      run(session, body.data);
      return reply.code(204).send();
    });
  }
  action('played', PlayedZ, (s, b) => s.onPlayed(b.confirmationId));
  action('clip-ended', ClipEndedZ, (s, b) => s.onClipEnded(b.line));
  action('button', ButtonZ, (s, b) => s.onButton(b.action));

  return {
    /** Whether a new live session could start right now (what /api/config reports). */
    available: () => openai !== null && liveCount() < ctx.config.agentMaxSessions,
    closeAll() {
      for (const h of hubs.values()) {
        h.session?.close('server_closing');
      }
    },
  };
}
