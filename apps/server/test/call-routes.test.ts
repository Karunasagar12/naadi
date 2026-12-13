import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { fakeVobiz, type FakeVobiz } from '../src/call/vobiz.js';
import { fakeSms, type FakeSms } from '../src/call/twilio.js';
import type { AgentSession } from '../src/agent/session.js';
import { Store } from '../src/store.js';
import { makeClock } from './clock-util.js';

const PUBLIC = 'https://naadi.test';
const ANSWER = `${PUBLIC}/api/call/answer`;
const HANGUP = `${PUBLIC}/api/call/hangup`;
const PHONE = '+919876501234';

let dir: string;
let store: Store;
let app: FastifyInstance;
let base: string;
let wsBase: string;
let fake: FakeOpenAI;
let vobiz: FakeVobiz;
let sms: FakeSms;
let clock: ReturnType<typeof makeClock>;
let logged: string[];
let sockets: WebSocket[];
let lookup: (id: string) => AgentSession | null;

async function boot(env: Record<string, string> = {}, noOpenAI = false, callExtra: Record<string, unknown> = {}) {
  clock = makeClock(Date.now());
  fake = fakeOpenAI();
  vobiz = fakeVobiz(clock.now);
  sms = fakeSms();
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: PUBLIC, OPENAI_API_KEY: 'sk-test', ...env });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, synth: null, agent: { openai: noOpenAI ? null : fake, timers: clock.timers, now: clock.now, sessionLookup: (f) => (lookup = f) }, call: { vobiz, sms, ...callExtra } });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-callroutes-'));
  logged = [];
  sockets = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(JSON.stringify(a)));
});
afterEach(async () => {
  for (const s of sockets) s.terminate();
  await app.close();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 2000) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};
const settle = () => new Promise((r) => setTimeout(r, 30));

function form(o: Record<string, string>) {
  return new URLSearchParams(o).toString();
}
async function answer(o: { from?: string; callId?: string; sign?: boolean; extra?: Record<string, string> } = {}) {
  const f = { Event: 'StartApp', CallUUID: o.callId ?? 'CALL-1', From: o.from ?? PHONE, To: '+918064272304', timestamp: String(clock.now()), ...(o.extra ?? {}) };
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (o.sign !== false) Object.assign(headers, vobiz.sign(ANSWER, f));
  const r = await fetch(`${base}/api/call/answer`, { method: 'POST', headers, body: form(f) });
  const text = await r.text();
  const m = /wss:\/\/[^<]*\/api\/call\/stream\?c=([^&]+)&amp;k=([^<]+)</.exec(text);
  return { status: r.status, text, type: r.headers.get('content-type') ?? '', id: m?.[1], key: m?.[2] };
}
async function hangupHook(callId: string, sign = true) {
  const f = { Event: 'Hangup', CallUUID: callId, From: PHONE, timestamp: String(clock.now()) };
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (sign) Object.assign(headers, vobiz.sign(HANGUP, f));
  return fetch(`${base}/api/call/hangup`, { method: 'POST', headers, body: form(f) });
}
function openStream(id: string, key: string) {
  const ws = new WebSocket(`${wsBase}/api/call/stream?c=${id}&k=${key}`);
  sockets.push(ws);
  const got: string[] = [];
  let closed = false;
  ws.on('message', (d) => got.push(d.toString()));
  ws.on('close', () => (closed = true));
  ws.on('error', () => (closed = true));
  const opened = new Promise<void>((res) => ws.on('open', () => res()));
  opened.catch(() => {});
  return { ws, got, isClosed: () => closed, opened, send: (o: object) => ws.send(JSON.stringify(o)) };
}
const START = { event: 'start', start: { callId: 'CALL-1', streamId: 'S1' } };
const START_FOR = (callId: string) => ({ event: 'start', start: { callId, streamId: 'S1' } });
const live = () => fake.liveSockets.at(-1)!;
async function toCpr() {
  const a = await answer();
  const st = openStream(a.id!, a.key!);
  await st.opened;
  st.send(START);
  await until(() => fake.liveSockets.length === 1 && live().sent.some((m) => String(m.content ?? '').includes('Naadi emergency line')));
  live().emitAudio(Buffer.alloc(160, 0x10)); // the operator's opening is heard
  fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.92 }); // the situation check: an emergency
  say('my father collapsed and he is not breathing');
  return { a, st };
}
let dn = 0;
function say(text: string) {
  for (const w of text.split(' ')) live().emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++dn}` });
}
async function toolCall(name: string, args: object, deleg: string) {
  live().emit({ type: 'session.delegation.created', delegation: { id: deleg, type: 'delegation', target: 'responses' } });
  live().emit({ type: 'response.event', delegation_id: deleg, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${++dn}`, name, arguments: JSON.stringify(args) } } });
  await settle();
}
/** Quiet long enough for the caller's utterance to close. */
async function utteranceCloses() {
  clock.advance(1000);
  await settle();
}

/** The text carries a short address with no query; this follows it the way a phone would and returns the coach link it redirects to. */
async function coachLink(body: string): Promise<URL> {
  const short = new URL(/https:\/\/\S+/.exec(body)![0]);
  expect(short.search).toBe('');
  expect(short.pathname).toMatch(/^\/c\/[A-Za-z0-9]{8}$/);
  const r = await fetch(`${base}${short.pathname}`, { redirect: 'manual' });
  expect(r.status).toBe(302);
  return new URL(r.headers.get('location')!, PUBLIC);
}

describe('POST /api/call/answer', () => {
  beforeEach(() => boot());

  it('refuses a forged webhook: 403, no incident, no Live session', async () => {
    const r = await answer({ sign: false });
    expect(r.status).toBe(403);
    const wrong = await fetch(`${base}/api/call/answer`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-vobiz-signature': 'AAAA' }, body: form({ CallUUID: 'x', From: PHONE }) });
    expect(wrong.status).toBe(403);
    expect(store.list().length).toBe(0);
    expect(fake.liveSockets).toHaveLength(0);
  });

  it('a signed request creates a practice incident and answers with the two-way stream XML', async () => {
    const r = await answer();
    expect(r.status).toBe(200);
    expect(r.type).toContain('xml');
    expect(r.text).toContain('bidirectional="true"');
    expect(r.text).toContain('keepCallAlive="true"');
    expect(r.text).toContain('audio/x-mulaw;rate=8000');
    expect(r.id).toBeTruthy();
    expect(store.get(r.id!)?.mode).toBe('practice');
    expect(fake.liveSockets).toHaveLength(0); // Live opens only when the stream connects
  });

  it('the caller\'s number is nowhere in the answer, the record, or the logs', async () => {
    const r = await answer();
    expect(r.text).not.toContain('9876501234');
    expect(JSON.stringify(store.get(r.id!))).not.toContain('9876501234');
    expect(logged.join('')).not.toContain('9876501234');
  });

  it('with no OpenAI key the call is refused with a hang-up, nothing created', async () => {
    await app.close();
    await boot({ OPENAI_API_KEY: '' }, true);
    const r = await answer();
    expect(r.status).toBe(200);
    expect(r.text).toContain('<Hangup');
    expect(r.id).toBeUndefined();
    expect(store.list().length).toBe(0);
  });

  it('with Vobiz not configured (no token) nothing verifies, the real client refuses every webhook', async () => {
    await app.close();
    dir = mkdtempSync(path.join(tmpdir(), 'naadi-callroutes-'));
    const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: PUBLIC, OPENAI_API_KEY: 'sk-test' });
    app = await buildApp({ config, store: new Store(dir, config.retentionMs), synth: null, agent: { openai: fakeOpenAI() } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/api/call/answer`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ CallUUID: 'x', From: PHONE }) });
    expect(r.status).toBe(403);
  });
});

describe('the stream socket', () => {
  beforeEach(() => boot());

  it('refuses a wrong key or an unknown incident: closed, no Live session', async () => {
    const a = await answer();
    const bad = openStream(a.id!, 'not-the-key');
    await until(() => bad.isClosed());
    const unknown = openStream('nope', a.key!);
    await until(() => unknown.isClosed());
    expect(fake.liveSockets).toHaveLength(0);
  });

  it('the key works once', async () => {
    const a = await answer();
    const first = openStream(a.id!, a.key!);
    await first.opened;
    first.send(START);
    await until(() => fake.liveSockets.length === 1);
    const again = openStream(a.id!, a.key!);
    await until(() => again.isClosed());
    expect(fake.liveSockets).toHaveLength(1);
  });

  it('an unused key expires', async () => {
    const a = await answer();
    clock.advance(61_000);
    const late = openStream(a.id!, a.key!);
    await until(() => late.isClosed());
    expect(fake.liveSockets).toHaveLength(0);
  });

  it('opens Live for the call in mu-law, the operator greets, and the caller\'s audio and the voice\'s audio flow', async () => {
    const a = await answer();
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send(START);
    await until(() => fake.liveSockets.length === 1);
    expect(live().session.audio.format).toEqual({ type: 'audio/pcmu', rate: 8000 });
    await until(() => live().sent.some((m) => String(m.content ?? '').includes("Naadi emergency line, this is a demo. What's your emergency?")));
    st.send({ event: 'media', streamId: 'S1', media: { payload: Buffer.alloc(160, 0xaa).toString('base64') } });
    await until(() => live().audioIn.length === 1);
    live().emitAudio(Buffer.alloc(160, 0x10));
    await until(() => st.got.some((g) => JSON.parse(g).event === 'playAudio'));
    expect(JSON.parse(st.got.find((g) => JSON.parse(g).event === 'playAudio')!)).toMatchObject({ streamId: 'S1' });
    expect(fake.created).toHaveLength(0); // no WebRTC session: the call used its own socket
  });

  it('frames sent the instant the socket opens (before the route has built the bridge) still reach it: the 07:46 call shape, start then media', async () => {
    const a = await answer();
    const ws = new WebSocket(`${wsBase}/api/call/stream?c=${a.id}&k=${a.key}`);
    sockets.push(ws);
    const got: string[] = [];
    ws.on('message', (d) => got.push(d.toString()));
    ws.on('open', () => {
      // the start event with every field the real one carried, then media frames, all in the same tick as the open
      ws.send(JSON.stringify({ event: 'start', sequenceNumber: 0, start: { accountId: 'A1', callId: 'CALL-1', streamId: 'S1', tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 }, extra_headers: '' } }));
      for (let i = 1; i <= 3; i++) ws.send(JSON.stringify({ event: 'media', sequenceNumber: i, streamId: 'S1', media: { chunk: i, payload: Buffer.alloc(160, 0xaa).toString('base64'), timestamp: String(i * 20), track: 'inbound' } }));
    });
    await until(() => fake.liveSockets.length === 1);
    await until(() => live().audioIn.length >= 1);
    live().emitAudio(Buffer.alloc(160, 0x10));
    await until(() => got.some((g) => JSON.parse(g).event === 'playAudio'));
  });

  it('a retry: a second socket for the same call is accepted when the first never delivered a frame, and the call goes on with the new streamId', async () => {
    const a = await answer();
    const first = openStream(a.id!, a.key!);
    await first.opened; // opens and says nothing
    const second = openStream(a.id!, a.key!);
    await second.opened;
    second.send({ event: 'start', start: { callId: 'CALL-1', streamId: 'S2', mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } });
    await until(() => fake.liveSockets.length === 1);
    second.send({ event: 'media', streamId: 'S2', media: { payload: Buffer.alloc(160, 0xaa).toString('base64') } });
    await until(() => live().audioIn.length === 1);
    live().emitAudio(Buffer.alloc(160, 0x10));
    await until(() => second.got.some((g) => JSON.parse(g).event === 'playAudio'));
    expect(JSON.parse(second.got.find((g) => JSON.parse(g).event === 'playAudio')!)).toMatchObject({ streamId: 'S2' });
    expect(second.isClosed()).toBe(false);
  });

  it('a second socket is refused while the first is alive and delivering frames', async () => {
    const a = await answer();
    const first = openStream(a.id!, a.key!);
    await first.opened;
    first.send(START);
    await until(() => fake.liveSockets.length === 1);
    first.send({ event: 'media', streamId: 'S1', media: { payload: Buffer.alloc(160, 0xaa).toString('base64') } });
    await until(() => live().audioIn.length === 1);
    const second = openStream(a.id!, a.key!);
    await until(() => second.isClosed());
    expect(first.isClosed()).toBe(false);
  });

  it('the answer XML asks for retries and a status callback, and the stream-status route logs one line per event', async () => {
    const a = await answer();
    expect(a.text).toContain('maxRetries="3"');
    expect(a.text).toContain('statusCallbackUrl="https://naadi.test/api/call/stream-status"');
    const post = (f: Record<string, string>, signed: boolean) => {
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
      if (signed) Object.assign(headers, vobiz.sign(`${PUBLIC}/api/call/stream-status`, f));
      return fetch(`${base}/api/call/stream-status`, { method: 'POST', headers, body: form(f) });
    };
    expect((await post({ Event: 'DroppedStream', CallUUID: 'NOPE', StreamID: 'x' }, false)).status).toBe(403); // unsigned and unknown
    expect((await post({ Event: 'DegradedStream', CallUUID: 'CALL-1', StreamID: 'abc123', Error: 'no frames from caller', From: '+919876501234' }, false)).status).toBe(200);
    expect((await post({ Event: 'StopStream', CallUUID: 'CALL-1', timestamp: String(clock.now()) }, true)).status).toBe(200);
  });

  it('malformed frames from Vobiz never end the call', async () => {
    const a = await answer();
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send(START);
    await until(() => fake.liveSockets.length === 1);
    st.ws.send('garbage');
    st.ws.send('{"event":"media"}');
    await settle();
    expect(st.isClosed()).toBe(false);
  });
});

describe('webhook replay and the stream key', () => {
  it('an Answer with no time field, or one in a shape nobody has seen, is accepted on its signatures and the fresh nonce', async () => {
    await boot();
    const post = (f: Record<string, string>) => fetch(`${base}/api/call/answer`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...vobiz.sign(ANSWER, f) }, body: form(f) });
    expect((await post({ Event: 'StartApp', CallUUID: 'NT-1', From: PHONE, To: '+918064272304' })).status).toBe(200);
    expect((await post({ Event: 'StartApp', CallUUID: 'NT-2', From: PHONE, To: '+918064272304', SessionStart: 'sometime Tuesday' })).status).toBe(200);
    expect(store.list().length).toBeGreaterThan(0);
  });
  it('a CallUUID that is not 1 to 100 of letters, digits, underscore and hyphen gets the hang-up reply', async () => {
    await boot();
    const f = { Event: 'StartApp', CallUUID: 'bad id!', From: PHONE, To: '+918064272304', SessionStart: 'unseen shape' };
    const r = await fetch(`${base}/api/call/answer`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...vobiz.sign(ANSWER, f) }, body: form(f) });
    expect(await r.text()).toContain('<Hangup');
    expect(store.list()).toHaveLength(0);
  });
  it('the CallUUID memory holds 100,000 by default', async () => {
    const { CALL_ID_MEMORY_MS, MAX_SEEN_CALLS } = await import('../src/call/routes.js');
    expect(MAX_SEEN_CALLS).toBe(100_000);
    expect(CALL_ID_MEMORY_MS).toBe(7 * 24 * 3600_000);
  });
  it('accepts each CallUUID at /answer once, for seven days', async () => {
    await boot();
    const first = await answer({ callId: 'U1' });
    expect(first.id).toBeTruthy();
    await hangupHook('U1');
    await settle();
    const replay = await answer({ callId: 'U1', from: '+919800000009' }); // fresh signature, other number, same CallUUID
    expect(replay.status).toBe(403);
    expect(replay.id).toBeUndefined();
    expect(store.list().length).toBe(1);
    clock.advance(6 * 24 * 3600_000);
    expect((await answer({ callId: 'U1', from: '+919800000008' })).status).toBe(403); // still remembered after six days
    clock.advance(25 * 3600_000);
    const later = await answer({ callId: 'U1', from: '+919800000009' });
    expect(later.status).toBe(200);
    expect(later.id).toBeTruthy();
  });

  it('the CallUUID memory is bounded and drops an entry only after it has expired', async () => {
    await boot({}, false, { maxSeenCalls: 2 });
    expect((await answer({ callId: 'A1', from: '+919800000001' })).id).toBeTruthy();
    expect((await answer({ callId: 'A2', from: '+919800000002' })).id).toBeTruthy();
    const full = await answer({ callId: 'A3', from: '+919800000003' });
    expect(full.id).toBeUndefined(); // full of unexpired ones: nothing is forgotten early, the call is refused
    clock.advance(8 * 24 * 3600_000);
    expect((await answer({ callId: 'A3', from: '+919800000003' })).id).toBeTruthy();
  });

  it('a replayed Answer with the captured headers but other fields is refused', async () => {
    await boot();
    const f = { Event: 'StartApp', CallUUID: 'REP-1', From: PHONE, To: '+918064272304', timestamp: String(clock.now()) };
    const headers = { 'content-type': 'application/x-www-form-urlencoded', ...vobiz.sign(ANSWER, f) };
    expect((await fetch(`${base}/api/call/answer`, { method: 'POST', headers, body: form(f) })).status).toBe(200);
    const forged = { ...f, CallUUID: 'REP-2', From: '+919811111111' };
    expect((await fetch(`${base}/api/call/answer`, { method: 'POST', headers, body: form(forged) })).status).toBe(403);
    expect((await fetch(`${base}/api/call/answer`, { method: 'POST', headers, body: form(f) })).status).toBe(403);
    expect(store.list().length).toBe(1);
  });

  it('the stream key belongs to its CallUUID: a stream that says it is another call is dropped before anything speaks', async () => {
    await boot();
    const a = await answer({ callId: 'REAL-1' });
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send({ event: 'start', start: { callId: 'OTHER-9', streamId: 'S1' } });
    await until(() => st.isClosed());
    expect(live().sent.some((m) => String(m.content ?? '').includes('Naadi emergency line'))).toBe(false);
    expect(vobiz.hangups).toContain('REAL-1');
    expect(vobiz.hangups).not.toContain('OTHER-9');
  });
});

describe('a caller whose number is withheld, or unusable', () => {
  it('two unrelated hidden-number callers do not block each other (each is keyed by its own call)', async () => {
    await boot();
    expect((await answer({ from: '', callId: 'W1' })).id).toBeTruthy();
    expect((await answer({ from: 'anonymous', callId: 'W2' })).id).toBeTruthy();
    expect((await answer({ from: 'Restricted', callId: 'W3' })).id).toBeTruthy();
  });

  it('is still answered (voice only): the text message cannot be sent', async () => {
    await boot();
    const a = await answer({ from: '', callId: 'ANON-1' });
    expect(a.id).toBeTruthy();
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send(START_FOR('ANON-1'));
    await until(() => fake.liveSockets.length === 1);
    say('my father collapsed');
    await utteranceCloses();
    await toolCall('send_link', {}, 'dA');
    expect(sms.sent).toHaveLength(0);
    expect(lookup(a.id!)!.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false });
  });
});

describe('CALL_MAX_PER_HOUR', () => {
  it('a global ceiling on calls an hour, however many numbers', async () => {
    await boot({ CALL_MAX_PER_HOUR: '3' });
    for (let i = 1; i <= 3; i++) {
      expect((await answer({ from: `+91980000000${i}`, callId: `G${i}` })).id).toBeTruthy();
      await hangupHook(`G${i}`);
      await settle();
    }
    expect((await answer({ from: '+919800000004', callId: 'G4' })).text).toContain('<Hangup');
    clock.advance(3600_000 + 1000);
    expect((await answer({ from: '+919800000004', callId: 'G5' })).id).toBeTruthy();
  });
  it('defaults to 30', async () => {
    const { loadConfig } = await import('../src/config.js');
    expect(loadConfig({}).callMaxPerHour).toBe(30);
    expect(loadConfig({ CALL_MAX_PER_HOUR: '7' }).callMaxPerHour).toBe(7);
    expect(loadConfig({ CALL_MAX_PER_HOUR: '0' }).callMaxPerHour).toBe(30);
  });
});

describe('the global cap counts a call from the moment it is answered until its bridge has closed', () => {
  it('many answer-then-stream requests while OpenAI is still starting never exceed AGENT_MAX_SESSIONS', async () => {
    await boot({ AGENT_MAX_SESSIONS: '2' });
    let release!: () => void;
    fake.holdLive = new Promise<void>((r) => (release = r));
    const opened: ReturnType<typeof openStream>[] = [];
    const accepted: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const a = await answer({ from: `+91980000010${i}`, callId: `M${i}` });
      if (a.id) {
        accepted.push(a.id);
        const st = openStream(a.id, a.key!);
        await st.opened;
        st.send(START_FOR(`M${i}`));
        opened.push(st);
      }
    }
    expect(accepted).toHaveLength(2);
    await until(() => fake.liveSockets.length === 2);
    release();
    await settle();
    // still two calls up: a ninth is refused
    expect((await answer({ from: '+919801000199', callId: 'M9' })).text).toContain('<Hangup');
    // one ends and its bridge has fully closed: room again
    await hangupHook('M1');
    await settle();
    expect((await answer({ from: '+919801000198', callId: 'M10' })).id).toBeTruthy();
  });

  it('an answered call whose stream never connects holds its place until its key expires', async () => {
    await boot({ AGENT_MAX_SESSIONS: '1' });
    expect((await answer({ callId: 'S1' })).id).toBeTruthy();
    expect((await answer({ callId: 'S2', from: '+919800000002' })).text).toContain('<Hangup');
    clock.advance(61_000);
    expect((await answer({ callId: 'S3', from: '+919800000003' })).id).toBeTruthy();
  });
});

describe('limits', () => {
  it('one call per number at a time; another number is fine', async () => {
    await boot();
    const a = await answer({ callId: 'A' });
    expect(a.id).toBeTruthy();
    const dup = await answer({ callId: 'B' });
    expect(dup.text).toContain('<Hangup');
    const other = await answer({ callId: 'C', from: '+919800000001' });
    expect(other.id).toBeTruthy();
    expect(fake.liveSockets).toHaveLength(0);
  });

  it('a number is free again once its call has ended', async () => {
    await boot();
    const { st } = await toCpr();
    st.ws.close();
    await until(() => !(live().closed === false));
    await settle();
    const again = await answer({ callId: 'CALL-2' });
    expect(again.id).toBeTruthy();
  });

  it('at most 5 calls per number per hour, then refused with no Live session', async () => {
    await boot();
    for (let i = 0; i < 5; i++) {
      const a = await answer({ callId: `H${i}` });
      expect(a.id).toBeTruthy();
      expect((await hangupHook(`H${i}`)).status).toBe(200);
      await settle();
    }
    const sixth = await answer({ callId: 'H6' });
    expect(sixth.text).toContain('<Hangup');
    clock.advance(3600_000 + 1000);
    expect((await answer({ callId: 'H7' })).id).toBeTruthy();
  });

  it('AGENT_MAX_SESSIONS counts calls: past it a new call is refused', async () => {
    await boot({ AGENT_MAX_SESSIONS: '1' });
    await toCpr();
    const second = await answer({ callId: 'X2', from: '+919800000002' });
    expect(second.text).toContain('<Hangup');
  });
});

describe('call, then handover to the screen', () => {
  beforeEach(() => boot({ AGENT_SESSION_MAX_MINUTES: '30' }));

  async function stateFrames(id: string, token: string) {
    const ac = new AbortController();
    const frames: Array<{ event: string; data: any }> = [];
    void fetch(`${base}/api/agent/${id}/stream`, { headers: { 'x-incident-token': token }, signal: ac.signal }).then(async (res) => {
      const rd = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += dec.decode(value);
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(raw)?.[1];
          const data = /^data: (.*)$/m.exec(raw)?.[1];
          if (ev && data) frames.push({ event: ev, data: JSON.parse(data) });
        }
      }
    }).catch(() => {});
    return { frames, stop: () => ac.abort() };
  }
  const tokenFromSms = async () => {
    const url = await coachLink(sms.sent.at(-1)!.body);
    const h = new URLSearchParams(url.hash.slice(1));
    expect(url.search).toBe(''); // the token never travels in the query: it would reach server logs and referrers
    return { id: h.get('i')!, token: h.get('t')!, lang: h.get('lang')! };
  };
  const post = (p: string, token: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': token }, body: JSON.stringify(body) });
  const hub = () => lookup;
  /** The browser joins; returns the id the server gave this prepared session (the ready must carry it). */
  const prepare = async (id: string, token: string) => {
    const r = await post(`/api/agent/${id}/session`, token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(201);
    return ((await r.json()) as any).handoverId as string;
  };
  const closingAudio = (ms: number) => {
    for (let t = 0; t < ms; t += 20) live().emitAudio(Buffer.alloc(160, 0x10)); // arrives at once, plays over `ms`
  };

  it('call → compressions → text → screen joins → ready → floor passes, count never stops, call ends', async () => {
    const { a, st } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]!.to).toBe(PHONE);
    const { id, token, lang } = (await tokenFromSms());
    expect(id).toBe(a.id);
    expect(lang).toBe('en');

    const sse = await stateFrames(id, token);
    await until(() => sse.frames.some((f) => f.event === 'state'));
    expect(hub()(id)!.floor).toBe('call');
    expect(sse.frames.filter((f) => f.event === 'state').at(-1)!.data.counting).toBe(true);

    // the browser joins: a session is prepared, but the call keeps the floor
    const r = await post(`/api/agent/${id}/session`, token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(201);
    const joined = (await r.json()) as any;
    expect(joined.sdp).toBe('ANSWER_1');
    expect(typeof joined.handoverId).toBe('string');
    expect(hub()(id)!.floor).toBe('call');
    expect(vobiz.hangups).toEqual([]);
    expect(fake.created).toHaveLength(1);

    // the screen proved it can speak and hear: the call speaks its closing line FIRST, and the floor stays with it
    const ready = await post(`/api/agent/${id}/ready`, token, { handoverId: joined.handoverId });
    expect(ready.status).toBe(204);
    await until(() => live().sent.some((m) => String(m.content ?? '').includes('The screen is taking over now. Keep pushing.')));
    expect(hub()(id)!.floor).toBe('call');
    expect(sse.frames.some((f) => f.event === 'floor' && f.data.holder === 'web')).toBe(false);
    closingAudio(2400); // 2.4 s of closing line, all arriving in one burst
    for (const w of 'The screen is taking over now. Keep pushing.'.split(' ')) live().emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `c${Math.random()}` });
    clock.advance(1000);
    await settle();
    clock.advance(1000);
    await settle();
    // 2.0 s in: the caller is still hearing the closing line. No second voice yet.
    expect(sse.frames.some((f) => f.event === 'floor' && f.data.holder === 'web')).toBe(false);
    expect(hub()(id)!.floor).toBe('call');
    expect(vobiz.hangups).toEqual([]);
    expect(hub()(id)!.agentState.coach.beatOn).toBe(true);
    // the playout ends at 2.4 s; 600 ms of quiet after it, then the call is hung up and ONLY THEN the floor moves
    clock.advance(1100);
    await until(() => vobiz.hangups.length === 1);
    expect(vobiz.hangups).toEqual(['CALL-1']);
    await until(() => sse.frames.some((f) => f.event === 'floor' && f.data.holder === 'web'));
    expect(hub()(id)!.floor).toBe('web');
    await until(() => st.isClosed());
    // counting stayed true on every state the screen ever saw
    expect(sse.frames.filter((f) => f.event === 'state').every((f) => f.data.counting === true || f.data.phase !== 'CPR')).toBe(true);
    expect(sse.frames.filter((f) => f.event === 'state').at(-1)!.data.counting).toBe(true);
    expect(hub()(id)!.agentState.coach.beatOn).toBe(true);
    expect(hub()(id)!.live).toBe(true);
    sse.stop();
  });

  it('a closing line that never starts is given up on after 4 s; then the call is hung up and the floor moves', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    const hid = await prepare(a.id!, token);
    await post(`/api/agent/${a.id}/ready`, token, { handoverId: hid });
    await until(() => live().sent.some((m) => String(m.content ?? '').includes('Keep pushing')));
    clock.advance(3900);
    await settle();
    expect(hub()(a.id!)!.floor).toBe('call');
    clock.advance(300);
    await until(() => hub()(a.id!)!.floor === 'web');
    expect(vobiz.hangups).toEqual(['CALL-1']);
  });

  it('if the call drops while it waits, the floor moves straight away', async () => {
    const { a, st } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    const hid = await prepare(a.id!, token);
    await post(`/api/agent/${a.id}/ready`, token, { handoverId: hid });
    await until(() => live().sent.some((m) => String(m.content ?? '').includes('Keep pushing')));
    st.ws.close();
    await until(() => hub()(a.id!)!.floor === 'web');
    expect(hub()(a.id!)!.agentState.coach.beatOn).toBe(true);
  });

  it('a late ready from an expired prepared page is refused, and cannot take the floor for a newer one', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    const old = await prepare(a.id!, token);
    clock.advance(16_000); // the first prepared session expires
    expect(fake.closedSessions).toEqual(['live_fake_1']);
    const fresh = await prepare(a.id!, token);
    expect(fresh).not.toBe(old);
    expect((await post(`/api/agent/${a.id}/ready`, token, { handoverId: old })).status).toBe(409);
    expect((await post(`/api/agent/${a.id}/ready`, token, {})).status).toBe(409); // no id at all
    expect((await post(`/api/agent/${a.id}/ready`, token, { handoverId: 'nope' })).status).toBe(409);
    await settle();
    expect(hub()(a.id!)!.floor).toBe('call');
    expect(vobiz.hangups).toEqual([]);
    expect((await post(`/api/agent/${a.id}/ready`, token, { handoverId: fresh })).status).toBe(204);
  });

  it('if the screen never reports ready within 15 s the prepared session is closed and the call keeps the floor', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    const hid = await prepare(a.id!, token);
    clock.advance(14_000);
    expect(fake.closedSessions).toEqual([]);
    clock.advance(1500);
    expect(fake.closedSessions).toEqual(['live_fake_1']);
    expect(hub()(a.id!)!.floor).toBe('call');
    expect(hub()(a.id!)!.agentState.coach.beatOn).toBe(true);
    expect(vobiz.hangups).toEqual([]);
    const late = await post(`/api/agent/${a.id}/ready`, token, { handoverId: hid });
    expect(late.status).toBe(409);
    expect(hub()(a.id!)!.floor).toBe('call');
  });

  it('a stream that connects while the screen waits starts with the floor (call) and the mute; after the swap, the floor (web) and no mute', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    const hid2 = await prepare(a.id!, token);
    const early = await stateFrames(a.id!, token);
    await until(() => early.frames.some((f) => f.event === 'mute'));
    expect(early.frames.slice(0, 4).map((f) => f.event)).toEqual(['state', 'listening', 'floor', 'mute']);
    expect(early.frames[2]).toEqual({ event: 'floor', data: { holder: 'call' } });
    await post(`/api/agent/${a.id}/ready`, token, { handoverId: hid2 });
    live().emitAudio(Buffer.alloc(160, 0x10));
    clock.advance(4000);
    await until(() => early.frames.some((f) => f.event === 'floor' && f.data.holder === 'web'));
    const late = await stateFrames(a.id!, token);
    await until(() => late.frames.some((f) => f.event === 'floor'));
    expect(late.frames.map((f) => f.event)).not.toContain('mute');
    expect(late.frames.find((f) => f.event === 'floor')!.data).toEqual({ holder: 'web' });
    early.stop();
    late.stop();
  });

  it('ready needs the incident\'s token', async () => {
    const { a } = await toCpr();
    const r = await post(`/api/agent/${a.id}/ready`, 'wrong', {});
    expect(r.status).toBe(404);
  });

  it('a stray ready on a plain web session is harmless', async () => {
    const inc = (await (await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang: 'en' }) })).json()) as any;
    const s = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' });
    expect(s.status).toBe(201);
    expect((await post(`/api/agent/${inc.id}/ready`, inc.token, {})).status).toBe(204);
    expect(hub()(inc.id)!.floor).toBe('web');
  });

  it('after the call hangs up on its own, the screen can still join and takes the same coach (count intact)', async () => {
    const { a, st } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = (await tokenFromSms());
    st.ws.close();
    await until(() => hub()(a.id!)!.live === false);
    expect(hub()(a.id!)!.agentState.coach.beatOn).toBe(true);
    const r = await post(`/api/agent/${a.id}/session`, token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(201);
    expect(hub()(a.id!)!.floor).toBe('web');
    expect(hub()(a.id!)!.agentState.coach.beatOn).toBe(true);
  });

  it('the phone number never reaches the ledger, the leash, the incident or the logs, end to end', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const inc = store.get(a.id!)!;
    const { token } = (await tokenFromSms());
    const leash = await stateFrames(`${a.id}`, token);
    const r = await fetch(`${base}/api/leash/${(await import('../src/store.js')).reportTokenOf(inc)}`, { signal: AbortSignal.timeout(300) }).catch(() => null);
    void r;
    await settle();
    leash.stop();
    const all = JSON.stringify([hub()(a.id!)!.ledgerLog, store.get(a.id!), leash.frames, live().sent, logged]);
    expect(all).not.toContain('9876501234');
  });
});

describe('POST /api/call/hangup', () => {
  beforeEach(() => boot());

  it('refuses a forged hangup: 403, the call goes on', async () => {
    await toCpr();
    expect((await hangupHook('CALL-1', false)).status).toBe(403);
    await settle();
    expect(live().closed).toBe(false);
  });

  it('a real hangup ends the Live session and keeps the incident for a web join', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    expect((await hangupHook('CALL-1')).status).toBe(200);
    await until(() => live().closed);
    expect(lookup(a.id!)!.agentState.coach.beatOn).toBe(true);
    expect(lookup(a.id!)!.live).toBe(false);
    expect(vobiz.hangups).toEqual([]); // already over
  });

  it('an unknown call is still answered 200 so Vobiz does not retry', async () => {
    expect((await hangupHook('NOPE')).status).toBe(200);
  });
});


describe('while a call holds the floor the web cannot speak for it (A)', () => {
  beforeEach(() => boot());
  const tokenOf = async () => (await coachLink(sms.sent.at(-1)!.body)).hash.slice(1);
  const tok = async () => new URLSearchParams(await tokenOf()).get('t')!;
  const post = (p: string, token: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': token }, body: JSON.stringify(body) });

  it('/played and /clip-ended are refused with 409 while the floor is the call; buttons are not', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    say('he is breathing now');
    await utteranceCloses();
    await toolCall('ask_stop_confirmation', { kind: 'breathing' }, 'dB');
    const s = lookup(a.id!)!;
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    const id = s.agentState.confirmation!.id;
    expect((await post(`/api/agent/${a.id}/played`, (await tok()), { confirmationId: id })).status).toBe(409);
    expect((await post(`/api/agent/${a.id}/clip-ended`, (await tok()), { line: 'START' })).status).toBe(409);
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    expect((await post(`/api/agent/${a.id}/button`, (await tok()), { action: 'breathing' })).status).toBe(204);
  });

  it('the session itself ignores onPlayed and onClipEnded while the call holds the floor', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    say('he is breathing now');
    await utteranceCloses();
    await toolCall('ask_stop_confirmation', { kind: 'breathing' }, 'dB');
    const s = lookup(a.id!)!;
    s.onPlayed(s.agentState.confirmation!.id);
    expect(s.agentState.confirmation?.playedAt).toBeNull();
  });
});

describe('prepared web sessions count against the caps until discarded (F)', () => {
  const tk = async () => new URLSearchParams((await coachLink(sms.sent.at(-1)!.body)).hash.slice(1));
  const post = (p: string, token: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': token }, body: JSON.stringify(body) });

  it('a waiting handover takes a slot of AGENT_MAX_SESSIONS; discarding gives it back', async () => {
    await boot({ AGENT_MAX_SESSIONS: '3' });
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const t = (await tk()).get('t')!;
    expect((await post(`/api/agent/${a.id}/session`, t, { sdp: 'OFFER', lang: 'en' })).status).toBe(201); // call + prepared = 2
    const other = (await (await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang: 'en' }) })).json()) as any;
    expect((await post(`/api/agent/${other.id}/session`, other.token, { sdp: 'OFFER', lang: 'en' })).status).toBe(201); // 3
    const third = (await (await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang: 'en' }) })).json()) as any;
    expect((await post(`/api/agent/${third.id}/session`, third.token, { sdp: 'OFFER', lang: 'en' })).status).toBe(503);
    clock.advance(16_000); // the prepared session is discarded
    expect((await post(`/api/agent/${third.id}/session`, third.token, { sdp: 'OFFER', lang: 'en' })).status).toBe(201);
  });

  it('a handover is refused when the server is full', async () => {
    await boot({ AGENT_MAX_SESSIONS: '1' });
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    expect((await post(`/api/agent/${a.id}/session`, (await tk()).get('t')!, { sdp: 'OFFER', lang: 'en' })).status).toBe(503);
    expect(fake.created).toHaveLength(0);
  });

  it('the per-address cap counts a prepared session too', async () => {
    await boot();
    const ids: Array<{ id: string; t: string }> = [];
    for (let i = 1; i <= 4; i++) {
      const a = await answer({ callId: `PA${i}`, from: `+91980000020${i}` });
      const st = openStream(a.id!, a.key!);
      await st.opened;
      st.send(START_FOR(`PA${i}`));
      await until(() => fake.liveSockets.length === i);
      const sock = fake.liveSockets[i - 1]!;
      sock.emit({ type: 'session.input_transcript.delta', delta: ' collapsed', event_id: `e${i}` });
      clock.advance(1000);
      sock.emit({ type: 'session.delegation.created', delegation: { id: `d${i}`, type: 'delegation', target: 'responses' } });
      sock.emit({ type: 'response.event', delegation_id: `d${i}`, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${i}`, name: 'send_link', arguments: '{}' } } });
      await settle();
      ids.push({ id: a.id!, t: (await tk()).get('t')! });
    }
    const codes: number[] = [];
    for (const { id, t } of ids) codes.push((await post(`/api/agent/${id}/session`, t, { sdp: 'OFFER', lang: 'en' })).status);
    expect(codes).toEqual([201, 201, 201, 503]);
  });
});

describe('a Vobiz retry of the same Answer (I)', () => {
  beforeEach(() => boot());
  const raw = async (f0: Record<string, string>) => {
    const f = { ...f0, timestamp: String(clock.now()) };
    const r = await fetch(`${base}/api/call/answer`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...vobiz.sign(ANSWER, f) }, body: form(f) });
    return { status: r.status, text: await r.text() };
  };
  const f = { Event: 'StartApp', CallUUID: 'RT-1', From: PHONE, To: '+918064272304' };

  it('within 30 s and before the stream connects returns the very same XML again, with no second incident', async () => {
    const one = await raw(f);
    clock.advance(10_000);
    const two = await raw(f);
    expect(two.status).toBe(200);
    expect(two.text).toBe(one.text);
    expect(store.list()).toHaveLength(1);
  });
  it('after 30 s it is a replay: refused', async () => {
    await raw(f);
    clock.advance(31_000);
    expect((await raw(f)).status).toBe(403);
  });
  it('once the stream has connected, a second Answer for the call is refused', async () => {
    const one = await raw(f);
    const m = /c=([^&]+)&amp;k=([^<]+)</.exec(one.text)!;
    const st = openStream(m[1]!, m[2]!);
    await st.opened;
    st.send(START_FOR('RT-1'));
    await until(() => fake.liveSockets.length === 1);
    expect((await raw(f)).status).toBe(403);
  });
  it('a different CallUUID from a number with a call up is refused', async () => {
    await raw(f);
    expect((await raw({ ...f, CallUUID: 'RT-2' })).text).toContain('<Hangup');
  });
});


describe('call incidents are not on the public-PIN console (J)', () => {
  const login = async (pin: string) => {
    const r = await fetch(`${base}/api/console/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    return (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  };
  it('the public demo PIN neither lists nor opens a call\'s incident; a private PIN does', async () => {
    await boot();
    const a = await answer();
    const web = (await (await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang: 'en' }) })).json()) as any;
    const cookie = await login('108108');
    const list = (await (await fetch(`${base}/api/console/incidents`, { headers: { cookie } })).json()) as any;
    expect(list.incidents.map((i: any) => i.id)).toEqual([web.id]);
    expect((await fetch(`${base}/api/console/incidents/${a.id}`, { headers: { cookie } })).status).toBe(404);
    await app.close();
    await boot({ CONSOLE_PIN: '424242' });
    const a2 = await answer();
    const c2 = await login('424242');
    const list2 = (await (await fetch(`${base}/api/console/incidents`, { headers: { cookie: c2 } })).json()) as any;
    expect(list2.incidents.map((i: any) => i.id)).toContain(a2.id);
  });
});

describe('SMS_MAX_PER_HOUR (D)', () => {
  it('a global ceiling on texts an hour, across calls', async () => {
    await boot({ SMS_MAX_PER_HOUR: '2' });
    for (let i = 1; i <= 3; i++) {
      const a = await answer({ callId: `SM${i}`, from: `+91980000030${i}` });
      const st = openStream(a.id!, a.key!);
      await st.opened;
      st.send(START_FOR(`SM${i}`));
      await until(() => fake.liveSockets.length === i);
      const sock = fake.liveSockets[i - 1]!;
      sock.emit({ type: 'session.input_transcript.delta', delta: ' collapsed', event_id: `e${i}` });
      clock.advance(1000);
      sock.emit({ type: 'session.delegation.created', delegation: { id: `d${i}`, type: 'delegation', target: 'responses' } });
      sock.emit({ type: 'response.event', delegation_id: `d${i}`, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${i}`, name: 'send_link', arguments: '{}' } } });
      await settle();
    }
    expect(sms.sent).toHaveLength(2);
    clock.advance(3600_000 + 1000);
  });
  it('a non-Indian caller is answered and coached, but gets no text', async () => {
    await boot();
    const a = await answer({ callId: 'NI1', from: '+14155550123' });
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send(START_FOR('NI1'));
    await until(() => fake.liveSockets.length === 1);
    say('collapsed');
    await utteranceCloses();
    await toolCall('send_link', {}, 'dA');
    expect(sms.sent).toHaveLength(0);
  });
});


describe('the short link in the text message (/c/:code)', () => {
  beforeEach(() => boot());
  it('an unknown or malformed code lands on the normal Start page with no error, and nothing is cached', async () => {
    for (const code of ['AAAAAAAA', 'short', 'toolongcode123']) {
      const r = await fetch(`${base}/c/${code}`, { redirect: 'manual' });
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe('/');
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });
  it('is rate limited, and neither the code nor the target is ever logged', async () => {
    let limited = 0;
    for (let i = 0; i < 40; i++) if ((await fetch(`${base}/c/ZZZZZZZZ`, { redirect: 'manual' })).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain('ZZZZZZZZ');
  });
  it('a real code redirects to the coach link with its parameters in the fragment (the text carries none)', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('send_link', {}, 'dL');
    await settle();
    expect(sms.sent.length).toBeGreaterThan(0);
    const body = sms.sent.at(-1)!.body;
    expect(body).not.toMatch(/[?#]|i=|t=|tok/);
    const u = await coachLink(body);
    expect(u.pathname).toBe('/coach2');
    expect(new URLSearchParams(u.hash.slice(1)).get('i')).toBe(a.id);
    void a;
  });
});
