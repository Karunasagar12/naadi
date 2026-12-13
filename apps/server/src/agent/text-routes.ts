import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Lang } from '@naadi/core';
import type { Incident } from '../store.js';
import type { AgentRouteCtx } from './routes.js';
import type { OpenAIClient } from './openai.js';
import type { AgentSession } from './session.js';
import { TEXT_LANGS, reasoningBrain } from './text-transport.js';

/**
 * The route of the text transport (see text-transport.ts): start a text session. There is no route to post what the caller said:
 * the server's own speech proxy hears the microphone and hands each transcript to the session. The stream, played, clip-ended,
 * button and end routes are the ones every session has.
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
    if (!d.openai || ctx.config.sttProvider !== 'elevenlabs') return reply.code(503).send({ reason: 'agent_unavailable' });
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
}
