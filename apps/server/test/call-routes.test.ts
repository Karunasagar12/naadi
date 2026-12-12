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

async function boot(env: Record<string, string> = {}, noOpenAI = false) {
  clock = makeClock(Date.now());
  fake = fakeOpenAI();
  vobiz = fakeVobiz();
  sms = fakeSms();
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: PUBLIC, OPENAI_API_KEY: 'sk-test', ...env });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, synth: null, agent: { openai: noOpenAI ? null : fake, timers: clock.timers, now: clock.now, sessionLookup: (f) => (lookup = f) }, call: { vobiz, sms } });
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
  const f = { Event: 'StartApp', CallUUID: o.callId ?? 'CALL-1', From: o.from ?? PHONE, To: '+918064272304', ...(o.extra ?? {}) };
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (o.sign !== false) headers['x-vobiz-signature'] = vobiz.sign(ANSWER, f);
  const r = await fetch(`${base}/api/call/answer`, { method: 'POST', headers, body: form(f) });
  const text = await r.text();
  const m = /wss:\/\/[^<]*\/api\/call\/stream\?c=([^&]+)&amp;k=([^<]+)</.exec(text);
  return { status: r.status, text, type: r.headers.get('content-type') ?? '', id: m?.[1], key: m?.[2] };
}
async function hangupHook(callId: string, sign = true) {
  const f = { Event: 'Hangup', CallUUID: callId, From: PHONE };
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (sign) headers['x-vobiz-signature'] = vobiz.sign(HANGUP, f);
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
const live = () => fake.liveSockets.at(-1)!;
async function toCpr() {
  const a = await answer();
  const st = openStream(a.id!, a.key!);
  await st.opened;
  st.send(START);
  await until(() => fake.liveSockets.length === 1 && live().sent.some((m) => String(m.content ?? '').includes('Emergency line')));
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
    await until(() => live().sent.some((m) => String(m.content ?? '').includes('Emergency line. Tell me what happened.')));
    st.send({ event: 'media', streamId: 'S1', media: { payload: Buffer.alloc(160, 0xaa).toString('base64') } });
    await until(() => live().audioIn.length === 1);
    live().emitAudio(Buffer.alloc(160, 0x10));
    await until(() => st.got.length === 1);
    expect(JSON.parse(st.got[0]!)).toMatchObject({ event: 'playAudio', streamId: 'S1' });
    expect(fake.created).toHaveLength(0); // no WebRTC session: the call used its own socket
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

describe('a caller whose number is withheld', () => {
  it('is still answered (an emergency line does not hang up on hidden caller id); the text message simply cannot be sent', async () => {
    await boot();
    const a = await answer({ from: '', callId: 'ANON-1' });
    expect(a.id).toBeTruthy();
    const b = await answer({ from: '', callId: 'ANON-2' });
    expect(b.id).toBeTruthy(); // withheld numbers are not one "number": the per-number limits do not lump them together
    const st = openStream(a.id!, a.key!);
    await st.opened;
    st.send(START);
    await until(() => fake.liveSockets.length === 1);
    say('my father collapsed');
    await utteranceCloses();
    await toolCall('send_link', {}, 'dA');
    expect(sms.sent).toHaveLength(0);
    expect(lookup(a.id!)!.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false });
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
  const tokenFromSms = () => {
    const url = new URL(/https:\/\/\S+/.exec(sms.sent.at(-1)!.body)![0]);
    return { id: url.searchParams.get('i')!, token: url.searchParams.get('t')!, lang: url.searchParams.get('lang')! };
  };
  const post = (p: string, token: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': token }, body: JSON.stringify(body) });
  const hub = () => lookup;

  it('call → compressions → text → screen joins → ready → floor passes, count never stops, call ends', async () => {
    const { a, st } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]!.to).toBe(PHONE);
    const { id, token, lang } = tokenFromSms();
    expect(id).toBe(a.id);
    expect(lang).toBe('en');

    const sse = await stateFrames(id, token);
    await until(() => sse.frames.some((f) => f.event === 'state'));
    expect(hub()(id)!.floor).toBe('call');
    expect(sse.frames.filter((f) => f.event === 'state').at(-1)!.data.counting).toBe(true);

    // the browser joins: a session is prepared, but the call keeps the floor
    const r = await post(`/api/agent/${id}/session`, token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(201);
    expect(((await r.json()) as any).sdp).toBe('ANSWER_1');
    expect(hub()(id)!.floor).toBe('call');
    expect(vobiz.hangups).toEqual([]);
    expect(fake.created).toHaveLength(1);

    // the screen proved it can speak and hear
    const ready = await post(`/api/agent/${id}/ready`, token, {});
    expect(ready.status).toBe(204);
    expect(hub()(id)!.floor).toBe('web');
    expect(hub()(id)!.agentState.coach.beatOn).toBe(true);
    // the call says one closing line, then it is hung up
    await until(() => live().sent.some((m) => String(m.content ?? '').includes('The screen is taking over now. Keep pushing.')));
    for (let i = 0; i < 30; i++) {
      live().emitAudio(Buffer.alloc(160, 0x10)); // loud-ish speech
      clock.advance(20);
    }
    clock.advance(800);
    await until(() => vobiz.hangups.length === 1);
    expect(vobiz.hangups).toEqual(['CALL-1']);
    await until(() => st.isClosed());
    // counting stayed true on every state the screen ever saw
    expect(sse.frames.filter((f) => f.event === 'state').every((f) => f.data.counting === true || f.data.phase !== 'CPR')).toBe(true);
    expect(sse.frames.filter((f) => f.event === 'state').at(-1)!.data.counting).toBe(true);
    expect(hub()(id)!.agentState.coach.beatOn).toBe(true);
    expect(hub()(id)!.live).toBe(true);
    sse.stop();
  });

  it('if the screen never reports ready within 15 s the prepared session is closed and the call keeps the floor', async () => {
    const { a } = await toCpr();
    await utteranceCloses();
    await toolCall('start_compressions', {}, 'dA');
    await toolCall('send_link', {}, 'dA');
    const { token } = tokenFromSms();
    await post(`/api/agent/${a.id}/session`, token, { sdp: 'OFFER', lang: 'en' });
    clock.advance(14_000);
    expect(fake.closedSessions).toEqual([]);
    clock.advance(1500);
    expect(fake.closedSessions).toEqual(['live_fake_1']);
    expect(hub()(a.id!)!.floor).toBe('call');
    expect(hub()(a.id!)!.agentState.coach.beatOn).toBe(true);
    expect(vobiz.hangups).toEqual([]);
    const late = await post(`/api/agent/${a.id}/ready`, token, {});
    expect(late.status).toBe(409);
    expect(hub()(a.id!)!.floor).toBe('call');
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
    const { token } = tokenFromSms();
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
    const { token } = tokenFromSms();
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
