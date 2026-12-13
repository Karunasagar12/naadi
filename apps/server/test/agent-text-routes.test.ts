import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { Store } from '../src/store.js';

/** The text transport's routes: POST /api/agent/:id/text-session and /utterance. */

let dir: string;
let app: FastifyInstance;
let fake: FakeOpenAI;
let base: string;
const KEY = 'sk-live-SUPERSECRET-9999';

async function boot(env: Record<string, string> = {}) {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-text-routes-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), OPENAI_API_KEY: KEY, ELEVENLABS_API_KEY: 'xi-test-key', ...env });
  fake = fakeOpenAI();
  app = await buildApp({ config, store: new Store(dir, config.retentionMs), agent: { openai: fake }, synth: null });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function incident(mode: 'practice' | 'live' = 'practice', lang = 'ta') {
  const r = await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, lang }) });
  return (await r.json()) as { id: string; token: string };
}
const post = (url: string, token: string | null, body: unknown) =>
  fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-incident-token': token } : {}) }, body: JSON.stringify(body) });

describe('text session routes', () => {
  it('starts a text session for each of the six languages, with no Live session opened', async () => {
    // One client address may hold three sessions at once: two servers, three languages each.
    for (const langs of [['ta', 'te', 'kn'], ['ml', 'bn', 'mr']]) {
      await boot();
      for (const lang of langs) {
        const inc = await incident('practice', lang);
        const r = await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang });
        expect(r.status, lang).toBe(201);
      }
      expect(fake.created).toEqual([]);
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
    await boot(); // so the shared afterEach has something to close
  });

  it('English and Hindi stay on Live: the text route refuses them, and any other language', async () => {
    await boot();
    const inc = await incident();
    for (const lang of ['en', 'hi', 'fr', '']) expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang })).status, lang).toBe(400);
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, {})).status).toBe(400);
  });

  it('is practice only, and needs the incident token', async () => {
    await boot();
    const live = await incident('live');
    expect((await post(`/api/agent/${live.id}/text-session`, live.token, { lang: 'ta' })).status).toBe(403);
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/text-session`, null, { lang: 'ta' })).status).toBe(404);
    expect((await post(`/api/agent/${inc.id}/text-session`, 'wrong-token', { lang: 'ta' })).status).toBe(404);
  });

  it('needs the speech proxy: without a listening key the six languages have no way in (503)', async () => {
    await boot({ ELEVENLABS_API_KEY: '', SARVAM_API_KEY: '' });
    const inc = await incident();
    const r = await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
  });

  it('a second session for an incident that has a live one is refused (409)', async () => {
    await boot();
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' })).status).toBe(201);
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' })).status).toBe(409);
  });

  it('takes a finished transcript as a caller utterance (204) and the server starts the count from it', async () => {
    await boot();
    const inc = await incident();
    fake.decisions = [{ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.95 }];
    await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' });
    const r = await post(`/api/agent/${inc.id}/utterance`, inc.token, { text: 'அவர் மயங்கி விழுந்துட்டார், மூச்சு இல்ல', agoMs: 800 });
    expect(r.status).toBe(204);
    await new Promise((x) => setTimeout(x, 50));
    expect(fake.decideCalls.length).toBeGreaterThan(0);
    expect(fake.decideCalls[0]!.input[0]).toEqual({ role: 'user', content: 'அவர் மயங்கி விழுந்துட்டார், மூச்சு இல்ல' });
  });

  it('refuses a malformed utterance, an unknown incident and a missing session', async () => {
    await boot();
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/utterance`, inc.token, { text: 'ஐயோ' })).status).toBe(404); // no session yet
    await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' });
    for (const body of [{}, { text: '' }, { text: 5 }, { text: 'x'.repeat(501) }, { text: 'ஐயோ', agoMs: -1 }, { text: 'ஐயோ', agoMs: 31_000 }, { text: 'ஐயோ', agoMs: 'soon' }]) {
      expect((await post(`/api/agent/${inc.id}/utterance`, inc.token, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await post(`/api/agent/${inc.id}/utterance`, null, { text: 'ஐயோ' })).status).toBe(404);
  });

  it('a Live (English) session takes no text utterances', async () => {
    await boot();
    const inc = await incident('practice', 'en');
    const live = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' });
    expect(live.status).toBe(201);
    expect((await post(`/api/agent/${inc.id}/utterance`, inc.token, { text: 'he collapsed' })).status).toBe(409);
  });

  it('accepts cprRunning (the Start tap began the count): the session starts with compressions running', async () => {
    await boot();
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta', cprRunning: true })).status).toBe(201);
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta', cprRunning: 'yes' })).status).toBe(400);
  });

  it('/end closes a text session like a Live one, so a failed page does not hold a slot, and a new one may then start', async () => {
    await boot();
    const inc = await incident();
    await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' });
    expect((await post(`/api/agent/${inc.id}/end`, inc.token, {})).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/utterance`, inc.token, { text: 'ஐயோ' })).status).toBe(410);
    expect((await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' })).status).toBe(201);
    expect((await post(`/api/agent/${inc.id}/end`, null, {})).status).toBe(404);
  });

  it('shares nothing of the key in what it answers', async () => {
    await boot();
    const inc = await incident();
    const r = await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta' });
    expect(await r.text()).not.toContain(KEY);
  });
});
