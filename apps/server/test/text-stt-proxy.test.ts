import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeOpenAI } from '../src/agent/openai.js';
import type { AgentSession } from '../src/agent/session.js';
import { Store } from '../src/store.js';

/**
 * The speech proxy for a text session, end to end against a stand-in for Scribe: the microphone is not forwarded while a
 * confirming question plays, segments end on both sides of that period, and a transcript is tied to the audio it came from.
 */

type Chunk = { audio: Buffer; commit: boolean };
let fake: WebSocketServer;
let app: FastifyInstance;
let store: Store;
let dir: string;
let base: string;
let httpBase: string;
let conns: Array<{ chunks: Chunk[]; send: (m: object) => void }> = [];
let lookup: (id: string) => AgentSession | null = () => null;
const oai = fakeOpenAI();

beforeAll(async () => {
  fake = new WebSocketServer({ port: 0 });
  fake.on('connection', (ws) => {
    const c = { chunks: [] as Chunk[], send: (m: object) => ws.send(JSON.stringify(m)) };
    conns.push(c);
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's1', config: {} }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      c.chunks.push({ audio: Buffer.from(String(m.audio_base_64), 'base64'), commit: m.commit === true });
    });
  });
  const port = (fake.address() as AddressInfo).port;
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-text-stt-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), OPENAI_API_KEY: 'sk-test-not-real', ELEVENLABS_API_KEY: 'el-key', ELEVENLABS_STT_URL: `ws://127.0.0.1:${port}/rt` });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, synth: null, agent: { openai: oai, sessionLookup: (f) => (lookup = f) } });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const p = (app.server.address() as AddressInfo).port;
  base = `ws://127.0.0.1:${p}`;
  httpBase = `http://127.0.0.1:${p}`;
});
afterAll(async () => {
  await app.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 4000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await sleep(10);
  }
};
const post = (url: string, token: string, body: unknown) =>
  fetch(`${httpBase}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': token }, body: JSON.stringify(body) });
const silent = (c: Chunk) => c.audio.every((b) => b === 0);
const secs = (cs: Chunk[]) => cs.reduce((t, c) => t + c.audio.length / 32000, 0);

/** A text session in Tamil with the count already running, and the phone's microphone socket open. */
async function setup() {
  conns = [];
  const inc = store.create('practice', 'ta');
  const r = await post(`/api/agent/${inc.id}/text-session`, inc.token, { lang: 'ta', cprRunning: true });
  expect(r.status).toBe(201);
  const ws = new WebSocket(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=ta`);
  const msgs: Record<string, unknown>[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  await until(() => msgs.some((m) => m.type === 'ready'));
  const session = lookup(inc.id)!;
  const frames = async (n: number, byte = 7) => {
    for (let i = 0; i < n; i++) {
      ws.send(Buffer.alloc(3200, byte));
      await sleep(15);
    }
  };
  return { inc, ws, msgs, session, frames, scribe: () => conns[0]! };
}

describe('the speech proxy for a text session', () => {
  it('forwards the microphone normally, then sends silence while a confirming question plays, with a commit each side', async () => {
    const t = await setup();
    await t.frames(5);
    await until(() => t.scribe().chunks.length >= 5);
    expect(t.scribe().chunks.filter((c) => !silent(c)).length).toBe(5);
    // A stop button press raises the confirming question: its clip is sent now.
    await post(`/api/agent/${t.inc.id}/button`, t.inc.token, { action: 'breathing' });
    await until(() => t.session.micGate!.dropping);
    const nBefore = t.scribe().chunks.length;
    await t.frames(6); // the caller (and the speaker's own sound) is heard by the phone: none of it may reach Scribe
    await until(() => t.scribe().chunks.length >= nBefore + 6);
    const during = t.scribe().chunks.slice(nBefore - 1);
    expect(during.some((c) => !silent(c))).toBe(false);
    expect(t.scribe().chunks.slice(0, nBefore + 6).filter((c) => !silent(c)).length).toBe(5);
    expect(t.scribe().chunks.filter((c) => c.commit).length).toBe(1);
    // The clip ends; 700 ms later the microphone is forwarded again, after a second commit.
    await post(`/api/agent/${t.inc.id}/clip-ended`, t.inc.token, { line: 'ASK_STOP_BREATHING' });
    await until(() => !t.session.micGate!.dropping, 3000);
    expect(t.scribe().chunks.filter((c) => c.commit).length).toBe(2);
    const resumeAt = t.scribe().chunks.length;
    await t.frames(4);
    await until(() => t.scribe().chunks.length >= resumeAt + 4);
    expect(t.scribe().chunks.slice(resumeAt).every((c) => !silent(c))).toBe(true);
    expect(t.session.ledgerLog.some((l) => l.tool === 'mic_gate')).toBe(true);
    t.ws.close();
  });

  it('ties a transcript to the audio it came from: words inside the dropped period are earliest possible; words after it are bound', async () => {
    const t = await setup();
    await t.frames(3);
    await post(`/api/agent/${t.inc.id}/button`, t.inc.token, { action: 'breathing' });
    await until(() => t.session.micGate!.dropping);
    const droppedStart = secs(t.scribe().chunks); // the audio clock when the dropped period began
    await t.frames(6);
    await until(() => t.scribe().chunks.length >= 3 + 1 + 6);
    await post(`/api/agent/${t.inc.id}/clip-ended`, t.inc.token, { line: 'ASK_STOP_BREATHING' });
    await until(() => !t.session.micGate!.dropping, 3000);
    const afterReset = secs(t.scribe().chunks);
    await t.frames(10);
    await until(() => secs(t.scribe().chunks) >= afterReset + 1);
    const seq0 = t.session.agentState.callerSeq;
    // Scribe returns what it heard in the dropped period (the question's own sound, or the caller talking over it).
    t.scribe().send({ message_type: 'committed_transcript_with_timestamps', text: 'மூச்சு விடுறாங்க', language_code: 'tam', words: [{ text: 'மூச்சு', start: droppedStart + 0.2, end: droppedStart + 0.6, type: 'word' }] });
    await until(() => t.session.agentState.callerSeq > seq0);
    const earliest = t.session.agentState.callerAt!;
    // ...and, later, what it heard after the reset.
    t.scribe().send({ message_type: 'committed_transcript_with_timestamps', text: 'அவர் மூச்சு விடுறாங்க', language_code: 'tam', words: [{ text: 'அவர்', start: afterReset + 0.25, end: afterReset + 0.6, type: 'word' }] });
    await until(() => t.session.agentState.callerSeq > seq0 + 1);
    expect(t.session.agentState.callerAt!).toBeGreaterThan(earliest + 500);
    t.ws.close();
  });

  it('does not tell the browser what was heard: no final transcript is sent back to the phone', async () => {
    const t = await setup();
    await t.frames(3);
    t.scribe().send({ message_type: 'committed_transcript', text: 'ஐயோ' });
    t.scribe().send({ message_type: 'committed_transcript_with_timestamps', text: 'ஐயோ', language_code: 'tam', words: [{ text: 'ஐயோ', start: 0, end: 0.3, type: 'word' }] });
    await sleep(300);
    expect(t.msgs.some((m) => m.type === 'final')).toBe(false);
    t.ws.close();
  });

  it('an incident with no text session is untouched: audio is forwarded as it comes, no commits, and the final goes back to the phone', async () => {
    conns = [];
    const inc = store.create('practice', 'en');
    const ws = new WebSocket(`${base}/api/stt?id=${inc.id}&token=${inc.token}&lang=en`);
    const msgs: Record<string, unknown>[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    await until(() => msgs.some((m) => m.type === 'ready'));
    for (let i = 0; i < 4; i++) ws.send(Buffer.alloc(3200, 7));
    await until(() => conns[0]!.chunks.length >= 4);
    expect(conns[0]!.chunks.every((c) => !silent(c) && !c.commit)).toBe(true);
    conns[0]!.send({ message_type: 'committed_transcript', text: 'he is breathing' });
    conns[0]!.send({ message_type: 'committed_transcript_with_timestamps', text: 'he is breathing', language_code: 'eng', words: [] });
    await until(() => msgs.some((m) => m.type === 'final'));
    ws.close();
  });
});
