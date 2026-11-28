import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';

/** A stand-in for Sarvam's socket: checks the key and params, answers audio with a transcript. */
let fake: WebSocketServer;
let app: FastifyInstance;
let base: string;
let store: Store;
let dir: string;
const seen: { key?: string; url?: string; audio: number; updates: unknown[] } = { audio: 0, updates: [] };

beforeAll(async () => {
  fake = new WebSocketServer({ port: 0 });
  fake.on('connection', (ws, req) => {
    seen.key = req.headers['api-subscription-key'] as string;
    seen.url = req.url;
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.event === 'audio_input') {
        seen.audio++;
        if (seen.audio === 3) ws.send(JSON.stringify({ event: 'transcript.final', text: 'அப்பா மூச்சு விடல', language: 'ta-IN', language_confidence: 0.9 }));
      }
      if (m.event === 'config.update') seen.updates.push(m);
    });
  });
  const port = (fake.address() as AddressInfo).port;
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-stt-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', SARVAM_API_KEY: 'test-key', SARVAM_STT_URL: `ws://127.0.0.1:${port}/ws` });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, translate: async (t) => `EN:${t}` });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(url: string) {
  const ws = new WebSocket(url);
  const msgs: Record<string, unknown>[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  return { ws, msgs };
}
const until = async (fn: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('speech-to-text proxy', () => {
  it('refuses a socket without a valid incident token', async () => {
    const ws = new WebSocket(`${base}/api/stt?id=nope&token=nope`);
    const code = await new Promise<number>((r) => ws.on('close', (c) => r(c)));
    expect(code).toBe(4004);
  });

  it('forwards audio with the key on the server side, hears Tamil, finds the intent and logs it', async () => {
    const inc = store.create('live', 'ta');
    const { ws, msgs } = open(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=ta`);
    await new Promise((r) => ws.on('open', r));
    await until(() => msgs.some((m) => m.type === 'ready'));
    for (let i = 0; i < 3; i++) ws.send(Buffer.alloc(3200));
    await until(() => msgs.some((m) => m.type === 'final'));
    expect(seen.key).toBe('test-key');
    expect(seen.url).toContain('language_code=ta-IN');
    expect(seen.url).toContain('model=saaras%3Av4');
    expect(msgs.find((m) => m.type === 'final')).toMatchObject({ lang: 'ta', intent: 'NOT_BREATHING' });
    await until(() => store.get(inc.id)!.events.some((e) => e.kind === 'translation'));
    const evs = store.get(inc.id)!.events;
    expect(evs[0]).toMatchObject({ kind: 'utterance', source: 'voice', lang: 'ta', intent: 'NOT_BREATHING' });
    expect(evs[1]).toMatchObject({ kind: 'translation', ref: 1, en: 'EN:அப்பா மூச்சு விடல' });

    ws.send(JSON.stringify({ type: 'lang', lang: 'hi' }));
    await until(() => seen.updates.length > 0);
    expect(seen.updates[0]).toMatchObject({ event: 'config.update', language_code: 'hi-IN' });
    ws.close();
  });

  it('lets one incident hold two sockets at most, and frees a slot when one closes', async () => {
    const inc = store.create('live', 'hi');
    const url = `${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=hi`;
    const a = open(url);
    const b = open(url);
    await until(() => a.msgs.some((m) => m.type === 'ready') && b.msgs.some((m) => m.type === 'ready'));
    const c = new WebSocket(url);
    expect(await new Promise<number>((r) => c.on('close', (code) => r(code)))).toBe(4029);
    a.ws.close();
    await new Promise((r) => a.ws.on('close', r));
    await new Promise((r) => setTimeout(r, 50));
    const d = open(url);
    await until(() => d.msgs.some((m) => m.type === 'ready'));
    b.ws.close();
    d.ws.close();
  });

  it('listen check: practice sessions only, real-time PCM through the same session, intent out', async () => {
    const http = base.replace('ws://', 'http://');
    const live = store.create('live', 'ta');
    const refused = await fetch(`${http}/api/incidents/${live.id}/listen-check?lang=ta`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-incident-token': live.token },
      body: Buffer.alloc(6400),
    });
    expect(refused.status).toBe(403);
    seen.audio = 0;
    const inc = store.create('practice', null);
    const res = await fetch(`${http}/api/incidents/${inc.id}/listen-check?lang=ta`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-incident-token': inc.token },
      body: Buffer.alloc(6400),
    });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { ready: boolean; finals: { intent: string; lang: string }[] };
    expect(out.ready).toBe(true);
    expect(out.finals[0]).toMatchObject({ lang: 'ta', intent: 'NOT_BREATHING' });
    expect(store.get(inc.id)!.events.some((e) => e.kind === 'utterance' && e.source === 'voice')).toBe(true);
  }, 15000);
});
