import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { LIVE_VOICE, openaiSpeak } from '../src/voices.js';

let dir: string;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'naadi-vl-'))));
afterEach(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function boot() {
  const eleven = { calls: 0 };
  const live = { calls: [] as string[] };
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32) });
  app = await buildApp({
    config,
    store: new Store(dir, config.retentionMs),
    synth: async () => (eleven.calls++, { bytes: Buffer.from('ELEVEN'), type: 'audio/mpeg' as const }),
    liveSynth: async (lang, text) => (live.calls.push(`${lang}:${text.slice(0, 12)}`), { bytes: Buffer.from('LIVE'), type: 'audio/mpeg' as const }),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return { base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, eleven, live };
}

describe('the web coach\'s recorded lines in the Live voice', () => {
  it('?voice=live for English and Hindi comes from the Live-voice synth, cached on disk apart from the ElevenLabs cache', async () => {
    const { base, eleven, live } = await boot();
    for (const lang of ['en', 'hi']) {
      const r = await fetch(`${base}/api/voice/${lang}/POSITION?voice=live`);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe('LIVE');
    }
    await fetch(`${base}/api/voice/en/POSITION?voice=live`);
    expect(live.calls).toHaveLength(2); // generated on first use only
    expect(eleven.calls).toBe(0);
    expect(readdirSync(path.join(dir, 'voice-live', 'en')).length).toBe(1);
    expect(() => readdirSync(path.join(dir, 'voice'))).toThrow(); // the ElevenLabs cache is untouched
  });
  it('the original coach and every other language keep ElevenLabs', async () => {
    const { base, eleven, live } = await boot();
    expect(await (await fetch(`${base}/api/voice/en/POSITION`)).text()).toBe('ELEVEN');
    expect(await (await fetch(`${base}/api/voice/ta/POSITION?voice=live`)).text()).toBe('ELEVEN'); // not a Live language
    expect(live.calls).toHaveLength(0);
    expect(eleven.calls).toBe(2);
  });
  it('if the Live-voice synth fails the original voice still plays (never silence, never the phone)', async () => {
    const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32) });
    app = await buildApp({ config, store: new Store(dir, config.retentionMs), synth: async () => ({ bytes: Buffer.from('ELEVEN'), type: 'audio/mpeg' as const }), liveSynth: async () => { throw new Error('down'); } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    expect(await (await fetch(`${base}/api/voice/en/POSITION?voice=live`)).text()).toBe('ELEVEN');
  });
  it('speaks with the Live session\'s own voice name, and the key never reaches an error', async () => {
    expect(LIVE_VOICE).toBe('marin');
    const real = globalThis.fetch;
    let body: any = null;
    globalThis.fetch = (async (_u: any, init: any) => {
      body = JSON.parse(init.body);
      return new Response('nope', { status: 401 });
    }) as any;
    try {
      const err = await openaiSpeak('sk-SECRET-KEY-123', 'en', 'hello').catch((e: Error) => e);
      expect(body.voice).toBe('marin');
      expect((err as Error).message).not.toContain('sk-SECRET');
    } finally {
      globalThis.fetch = real;
    }
  });
});
