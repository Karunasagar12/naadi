import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { fakeOpenAI } from '../src/agent/openai.js';
import { registerAgentRoutes } from '../src/agent/routes.js';
import { AgentSession } from '../src/agent/session.js';
import { Store } from '../src/store.js';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'naadi-hub-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('per-incident counters do not grow without bound on call-only traffic', () => {
  it('adopting calls for incidents that are gone prunes their counters', async () => {
    const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), AGENT_MAX_SESSIONS: '100000' });
    const store = new Store(dir, config.retentionMs);
    const app = Fastify();
    const openai = fakeOpenAI();
    const api = registerAgentRoutes({
      app, config, store, deps: { openai }, incidentFor: () => null, limitedCreate: () => false, limitedEvents: () => false, address: () => 'x',
    }).hub;
    const mk = (id: string) => new AgentSession({ incidentId: id, lang: 'en', openai, store, emit: () => {}, now: Date.now, timers: { set: () => 0, clear: () => {} }, fixedLines: 'clip' });
    for (let i = 0; i < 6000; i++) api.adoptCall(`gone-${i}`, 'call:x', () => mk(`gone-${i}`));
    expect(api.trackedIncidents()).toBeLessThan(5100);
    // incidents that still exist are kept
    const live = store.create('practice', 'en', 'call');
    api.adoptCall(live.id, 'call:x', () => mk(live.id));
    for (let i = 0; i < 6000; i++) api.adoptCall(`gone2-${i}`, 'call:x', () => mk(`gone2-${i}`));
    expect(api.trackedIncidents()).toBeLessThan(5100);
    await app.close();
  });
});
