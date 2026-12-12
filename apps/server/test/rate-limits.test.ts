import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('rate limit config', () => {
  it('keeps today\'s values when nothing is set', () => {
    expect(loadConfig({}).rate).toEqual({ sessions: 10, events: 240, tts: 10, report: 120, voice: 240, stt: 30 });
  });

  it('takes per-minute overrides from the environment', () => {
    const { rate } = loadConfig({
      RATE_SESSIONS_PER_MIN: '120',
      RATE_EVENTS_PER_MIN: '600',
      RATE_TTS_PER_MIN: '60',
      RATE_REPORT_PER_MIN: '300',
      RATE_VOICE_PER_MIN: '500',
      RATE_STT_PER_MIN: '90',
    });
    expect(rate).toEqual({ sessions: 120, events: 600, tts: 60, report: 300, voice: 500, stt: 90 });
  });

  it('falls back to the default for empty, zero, negative, fractional or non-numeric values', () => {
    for (const bad of ['', '   ', '0', '-5', '2.5', 'abc', 'Infinity', 'NaN', '1e999', '10x']) {
      const { rate } = loadConfig({ RATE_SESSIONS_PER_MIN: bad, RATE_STT_PER_MIN: bad });
      expect(rate.sessions, `sessions for ${JSON.stringify(bad)}`).toBe(10);
      expect(rate.stt, `stt for ${JSON.stringify(bad)}`).toBe(30);
    }
  });

  it('trims whitespace around a valid value', () => {
    expect(loadConfig({ RATE_STT_PER_MIN: ' 45 ' }).rate.stt).toBe(45);
  });
});

describe('rate limits on the API', () => {
  let dir: string;
  let app: FastifyInstance;
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start(env: Record<string, string> = {}) {
    dir = mkdtempSync(path.join(tmpdir(), 'naadi-rate-'));
    app = await buildApp({ config: loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), ...env }), synth: null });
  }
  const create = () => app.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'practice', lang: 'en' } });

  it('allows 10 new sessions a minute per address by default, then answers 429', async () => {
    await start();
    for (let i = 0; i < 10; i++) expect((await create()).statusCode).toBe(201);
    expect((await create()).statusCode).toBe(429);
  });

  it('lets RATE_SESSIONS_PER_MIN raise the session limit', async () => {
    await start({ RATE_SESSIONS_PER_MIN: '25' });
    for (let i = 0; i < 25; i++) expect((await create()).statusCode).toBe(201);
    expect((await create()).statusCode).toBe(429);
  });

  it('lets RATE_SESSIONS_PER_MIN lower the session limit', async () => {
    await start({ RATE_SESSIONS_PER_MIN: '2' });
    expect((await create()).statusCode).toBe(201);
    expect((await create()).statusCode).toBe(201);
    expect((await create()).statusCode).toBe(429);
  });

  it('keeps the default session limit when the value is invalid', async () => {
    await start({ RATE_SESSIONS_PER_MIN: '0' });
    for (let i = 0; i < 10; i++) expect((await create()).statusCode).toBe(201);
    expect((await create()).statusCode).toBe(429);
  });

  const makeIncident = async () => (await create()).json() as { id: string; token: string };
  const postEvents = (id: string, token: string) =>
    app.inject({ method: 'POST', url: `/api/incidents/${id}/events`, headers: { 'x-incident-token': token }, payload: { events: [] } });
  const codes = async (n: number, send: () => Promise<{ statusCode: number }>) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await send()).statusCode);
    return out;
  };

  it('RATE_EVENTS_PER_MIN=1 still allows one events request', async () => {
    await start({ RATE_EVENTS_PER_MIN: '1' });
    const inc = await makeIncident();
    expect((await postEvents(inc.id, inc.token)).statusCode).toBe(200);
    expect((await postEvents(inc.id, inc.token)).statusCode).toBe(429);
  });

  it('RATE_VOICE_PER_MIN=1 still allows one voice request', async () => {
    await start({ RATE_VOICE_PER_MIN: '1' });
    const get = () => app.inject({ url: '/api/voice/en/nothing' });
    expect((await get()).statusCode).not.toBe(429);
    expect((await get()).statusCode).toBe(429);
  });

  it('RATE_REPORT_PER_MIN=1 still allows one report request', async () => {
    await start({ RATE_REPORT_PER_MIN: '1' });
    const get = () => app.inject({ url: '/api/report/nothing' });
    expect((await get()).statusCode).not.toBe(429);
    expect((await get()).statusCode).toBe(429);
  });

  it('RATE_EVENTS_PER_MIN sets the events bucket to half a minute of allowance', async () => {
    await start({ RATE_EVENTS_PER_MIN: '6' });
    const inc = await makeIncident();
    expect(await codes(4, () => postEvents(inc.id, inc.token))).toEqual([200, 200, 200, 429]);
  });

  it('keeps the default events bucket at 120', async () => {
    await start();
    const inc = await makeIncident();
    const got = await codes(121, () => postEvents(inc.id, inc.token));
    expect(got.slice(0, 120).every((c) => c === 200)).toBe(true);
    expect(got[120]).toBe(429);
  });

  it('RATE_STT_PER_MIN limits how many listening sockets one address opens', async () => {
    const upstream = new WebSocketServer({ port: 0 });
    try {
      await start({ SARVAM_API_KEY: 'test-key', SARVAM_STT_URL: `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}/ws`, RATE_STT_PER_MIN: '2' });
      await app.listen({ port: 0, host: '127.0.0.1' });
      const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
      const attempt = async () => {
        const inc = await makeIncident();
        const ws = new WebSocket(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=en`);
        return new Promise<number | 'ready'>((resolve) => {
          ws.on('message', (d) => JSON.parse(d.toString()).type === 'ready' && resolve('ready'));
          ws.on('close', (c) => resolve(c));
        }).finally(() => ws.close());
      };
      expect(await attempt()).toBe('ready');
      expect(await attempt()).toBe('ready');
      expect(await attempt()).toBe(4029);
    } finally {
      upstream.close();
    }
  });
});
