import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { LINE_IDS } from '@naadi/core';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { VoiceCache, type Synth } from '../src/voices.js';

let dir: string;
let calls: string[];
const fake: Synth = async (lang, text) => {
  calls.push(`${lang}:${text}`);
  return { bytes: Buffer.from(`audio ${lang}`), type: 'audio/wav' };
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-voice-'));
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('VoiceCache', () => {
  it('speaks a line once, then serves it from memory and from disk', async () => {
    const id = LINE_IDS[0]!;
    const a = new VoiceCache(dir, fake);
    const [x, y] = await Promise.all([a.get('hi', id), a.get('hi', id)]);
    expect(x.bytes.toString()).toBe('audio hi');
    expect(y).toBe(x);
    expect(calls).toHaveLength(1);
    const b = new VoiceCache(dir, fake);
    expect((await b.get('hi', id)).bytes.toString()).toBe('audio hi');
    expect(calls).toHaveLength(1);
    expect(b.stats()).toEqual({ hi: { mp3: 0, wav: 1 } });
  });

  it('warms every line of a language and counts failures', async () => {
    let n = 0;
    const flaky: Synth = async (l, t) => (++n % 5 === 0 ? Promise.reject(new Error('busy')) : fake(l, t));
    const failed = await new VoiceCache(dir, flaky).warm(['ta']);
    expect(failed).toBe(Math.floor(LINE_IDS.length / 5));
  });
});

describe('voice route', () => {
  let app: FastifyInstance;
  const build = (synth: Synth | null) =>
    buildApp({ config: loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32) }), synth });
  afterEach(async () => app?.close());

  it('serves a known line and refuses anything else', async () => {
    app = await build(fake);
    const ok = await app.inject({ url: `/api/voice/ta/${LINE_IDS[0]}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('audio/wav');
    expect(ok.headers['cache-control']).toContain('max-age');
    expect((await app.inject({ url: `/api/voice/xx/${LINE_IDS[0]}` })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/voice/ta/NOT_A_LINE' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/config' })).json().voices).toBe(true);
  });

  it('is off without voices', async () => {
    app = await build(null);
    expect((await app.inject({ url: `/api/voice/ta/${LINE_IDS[0]}` })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/config' })).json().voices).toBe(false);
  });

  it('answers 503 when the voice service fails', async () => {
    app = await build(async () => Promise.reject(new Error('down')));
    expect((await app.inject({ url: `/api/voice/hi/${LINE_IDS[1]}` })).statusCode).toBe(503);
  });
});
