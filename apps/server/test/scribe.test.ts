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
import { langFromScribe, scribeUrl } from '../src/scribe.js';

/** A stand-in for ElevenLabs Scribe realtime, speaking its documented message types. */
let fake: WebSocketServer;
let app: FastifyInstance;
let base: string;
let store: Store;
let dir: string;
const conns: { key?: string; url?: string; chunks: Record<string, unknown>[] }[] = [];
let mode: 'tamil' | 'auth' = 'tamil';

beforeAll(async () => {
  fake = new WebSocketServer({ port: 0 });
  fake.on('connection', (ws, req) => {
    const c = { key: req.headers['xi-api-key'] as string, url: req.url, chunks: [] as Record<string, unknown>[] };
    conns.push(c);
    if (mode === 'auth') {
      ws.send(JSON.stringify({ message_type: 'auth_error', error: 'bad key' }));
      return;
    }
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's1', config: {} }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      c.chunks.push(m);
      if (c.chunks.length === 2) {
        ws.send(JSON.stringify({ message_type: 'partial_transcript', text: '' }));
        ws.send(JSON.stringify({ message_type: 'partial_transcript', text: 'அப்பா மூச்சு' }));
      }
      if (c.chunks.length === 3) {
        ws.send(JSON.stringify({ message_type: 'committed_transcript', text: 'அப்பா மூச்சு விடல' }));
        ws.send(JSON.stringify({ message_type: 'committed_transcript_with_timestamps', text: 'அப்பா மூச்சு விடல', language_code: 'tam', words: [] }));
      }
    });
  });
  const port = (fake.address() as AddressInfo).port;
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-scribe-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', ELEVENLABS_API_KEY: 'el-key', ELEVENLABS_STT_URL: `ws://127.0.0.1:${port}/rt` });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, synth: null });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (fn: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};
function open(url: string) {
  const ws = new WebSocket(url);
  const msgs: Record<string, unknown>[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  return { ws, msgs };
}

describe('Scribe realtime listening', () => {
  it('maps language codes and builds the session URL', () => {
    expect(langFromScribe('tam')).toBe('ta');
    expect(langFromScribe('hi')).toBe('hi');
    expect(langFromScribe('ta-IN')).toBe('ta');
    expect(langFromScribe('fra')).toBeNull();
    const u = new URL(scribeUrl('wss://x/rt', 'ta', {}));
    expect(u.searchParams.get('model_id')).toBe('scribe_v3_live');
    expect(u.searchParams.get('commit_strategy')).toBe('vad');
    expect(u.searchParams.get('language_code')).toBe('ta');
    expect(u.searchParams.getAll('keyterms')).toEqual([]);
    expect(new URL(scribeUrl('wss://x/rt', null, {})).searchParams.has('language_code')).toBe(false);
  });

  it('streams base64 audio with the key server-side and turns a Tamil commit into a final with intent', async () => {
    mode = 'tamil';
    conns.length = 0;
    const inc = store.create('live', null);
    const { ws, msgs } = open(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=auto`);
    await until(() => msgs.some((m) => m.type === 'ready'));
    for (let i = 0; i < 3; i++) ws.send(Buffer.alloc(3200, 1));
    await until(() => msgs.some((m) => m.type === 'final'));
    expect(conns[0]!.key).toBe('el-key');
    expect(conns[0]!.chunks[0]).toMatchObject({ message_type: 'input_audio_chunk', commit: false, sample_rate: 16000 });
    expect(Buffer.from(String(conns[0]!.chunks[0]!.audio_base_64), 'base64').length).toBe(3200);
    const kinds = msgs.map((m) => m.type);
    expect(kinds.indexOf('speech_start')).toBeLessThan(kinds.indexOf('speech_end'));
    expect(msgs.filter((m) => m.type === 'partial')).toEqual([{ type: 'partial', text: 'அப்பா மூச்சு' }]);
    expect(msgs.filter((m) => m.type === 'final')).toHaveLength(1);
    expect(msgs.find((m) => m.type === 'final')).toMatchObject({ lang: 'ta', intent: 'NOT_BREATHING' });
    // No translator configured: staff still get the meaning.
    await until(() => store.get(inc.id)!.events.some((e) => e.kind === 'translation'));
    expect(store.get(inc.id)!.events.find((e) => e.kind === 'translation')).toMatchObject({ en: '[meaning] Not breathing' });
    // Locking the language opens a fresh session that expects it.
    ws.send(JSON.stringify({ type: 'lang', lang: 'ta' }));
    await until(() => conns.length === 2);
    expect(conns[1]!.url).toContain('language_code=ta');
    ws.close();
  });

  it('closes with 4003 on a key problem so the phone drops to buttons without retrying', async () => {
    mode = 'auth';
    const inc = store.create('live', 'hi');
    const ws = new WebSocket(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=hi`);
    const code = await new Promise<number>((r) => ws.on('close', (c) => r(c)));
    expect(code).toBe(4003);
  });
});
