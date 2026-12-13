import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Lang } from '@naadi/core';
import type { Incident } from '../store.js';
import type { AgentRouteCtx } from './routes.js';
import type { OpenAIClient } from './openai.js';
import type { AgentSession } from './session.js';
import { TEXT_LANGS, reasoningBrain } from './text-transport.js';

/**
 * The two routes of the text transport (see text-transport.ts): start a text session, and post each finished transcript. The
 * stream, played, clip-ended and button routes are the ones every session has.
 */

export interface TextHub {
  session: AgentSession | null;
  addr: string;
  reviving: boolean;
}

export interface TextRouteDeps {
  app: FastifyInstance;
  ctx: AgentRouteCtx;
  openai: OpenAIClient | null;
  hubFor: (incidentId: string) => TextHub;
  /** Takes one of the incident's session slots if the global, per-address and per-incident caps allow; returns how to give it back. */
  claim: (inc: Incident, addr: string) => (() => void) | null;
  build: (inc: Incident, lang: Lang) => AgentSession;
}

const TextSessionZ = z.object({ lang: z.enum(TEXT_LANGS), cprRunning: z.boolean().optional() });
/** `agoMs`: how long ago the caller began speaking, as the browser measured it. */
const UtteranceZ = z.object({ text: z.string().min(1).max(500), agoMs: z.number().min(0).max(30_000).optional() });

export function registerTextRoutes(d: TextRouteDeps): void {
  const { app, ctx } = d;

  app.post<{ Params: { id: string } }>('/api/agent/:id/text-session', async (req, reply) => {
    if (ctx.limitedCreate(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    if (inc.mode !== 'practice') return reply.code(403).send({ error: 'practice_only' });
    const body = TextSessionZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    // Listening goes through the speech proxy: without it these languages have no way in.
    if (!d.openai || !ctx.config.sttProvider) return reply.code(503).send({ reason: 'agent_unavailable' });
    const hub = d.hubFor(inc.id);
    if (hub.session?.live || hub.reviving) return reply.code(409).send({ error: 'session_live' });
    if (hub.session && !hub.session.isClosed && hub.session.isStarted) return reply.code(503).send({ reason: 'agent_unavailable' });
    const undo = d.claim(inc, ctx.address(req));
    if (!undo) return reply.code(503).send({ reason: 'agent_unavailable' });
    const session = d.build(inc, body.data.lang);
    hub.session = session;
    hub.addr = ctx.address(req);
    try {
      session.startText(reasoningBrain(d.openai, ctx.config.agentBrainModel), { cprRunning: body.data.cprRunning === true });
      return reply.code(201).send({ ok: true });
    } catch {
      session.close('start_failed');
      hub.session = null;
      undo();
      return reply.code(503).send({ reason: 'agent_unavailable' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/agent/:id/utterance', async (req, reply) => {
    if (ctx.limitedEvents(req, reply)) return;
    const inc = ctx.incidentFor(req);
    if (!inc) return reply.code(404).send({ error: 'not_found' });
    const body = UtteranceZ.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request' });
    const session = d.hubFor(inc.id).session;
    if (!session) return reply.code(404).send({ error: 'no_session' });
    if (!session.isText) return reply.code(409).send({ error: 'not_a_text_session' });
    if (!session.textUtterance(body.data.text, body.data.agoMs ?? 0)) return reply.code(410).send({ error: 'no_live_session' });
    return reply.code(204).send();
  });
}
