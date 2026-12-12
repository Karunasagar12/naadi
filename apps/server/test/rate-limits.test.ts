import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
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
});
