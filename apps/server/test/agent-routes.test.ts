import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { Store, reportTokenOf } from '../src/store.js';

const KEY = 'sk-live-SUPERSECRET-9999';
let dir: string;
let app: FastifyInstance;
let fake: FakeOpenAI;
let base: string;

let manual: ReturnType<typeof clockOf> | null = null;
function clockOf() {
  let t = 0;
  let id = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: { set: (fn: () => void, ms: number) => { q.set(++id, { at: t + ms, fn }); return id; }, clear: (h: unknown) => void q.delete(h as number) },
    advance(ms: number) {
      t += ms;
      for (const [h, e] of [...q]) if (e.at <= t) { q.delete(h); e.fn(); }
    },
  };
}

async function boot(env: Record<string, string> = {}, withFake = true) {
  manual = clockOf();
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-routes-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), ...env });
  fake = fakeOpenAI();
  app = await buildApp({ config, store: new Store(dir, config.retentionMs), agent: withFake ? { openai: fake, timers: manual!.timers, liveVoice: false } : {}, synth: null });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function incident(mode: 'practice' | 'live' = 'practice') {
  const r = await fetch(`${base}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, lang: 'en' }) });
  const j = (await r.json()) as { id: string; token: string; reportUrl: string };
  return { ...j, report: j.reportUrl.split('/r/')[1]! };
}
const post = (url: string, token: string | null, body: unknown) =>
  fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-incident-token': token } : {}) }, body: JSON.stringify(body) });

/** Read SSE frames as they arrive. */
function sse(url: string, token: string | null) {
  const ac = new AbortController();
  const frames: Array<{ event: string; data: any }> = [];
  let status = 0;
  const done = fetch(`${base}${url}`, { headers: token ? { 'x-incident-token': token } : {}, signal: ac.signal }).then(async (res) => {
    status = res.status;
    if (!res.body) return;
    const rd = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done: d } = await rd.read();
      if (d) break;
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
  return { frames, status: () => status, closed: done, stop: () => { ac.abort(); return done; } };
}
const until = async (f: () => boolean, ms = 1500) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

describe('agent routes', () => {
  beforeEach(() => boot({ OPENAI_API_KEY: KEY }));

  it('/api/config says agent: true when the agent is available and shows nothing else about the key', async () => {
    const body = await (await fetch(`${base}/api/config`)).text();
    expect(JSON.parse(body).agent).toBe(true);
    expect(body).not.toContain(KEY);
  });

  it('happy path: session, state on the stream, a caller utterance, start_compressions, push and counting, ledger on the leash page', async () => {
    const inc = await incident();
    const stream = sse(`/api/agent/${inc.id}/stream`, inc.token);
    const leash = sse(`/api/leash/${inc.report}`, null);
    await until(() => stream.status() === 200 && leash.status() === 200);

    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'v=0 OFFER', lang: 'en' });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ sdp: 'ANSWER_1' });
    await until(() => stream.frames.some((f) => f.event === 'state'));
    expect(stream.frames.find((f) => f.event === 'state')!.data).toMatchObject({ phase: 'ASK_RESPONSIVE', step: 'shout', counting: false });

    // the caller speaks on the sideband, then the model calls start_compressions
    for (const w of 'he collapsed and he is not breathing'.split(' ')) fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `e_${w}` });
    await new Promise((r) => setTimeout(r, 50));
    fake.sideband.emit({ type: 'session.delegation.created', delegation: { id: 'd' } });
    fake.sideband.emit({ type: 'response.event', delegation_id: 'd', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'start_compressions', arguments: '{}' } } });
    await until(() => stream.frames.some((f) => f.event === 'state' && f.data.step === 'push'));
    const push = stream.frames.filter((f) => f.event === 'state').at(-1)!;
    expect(push.data).toMatchObject({ phase: 'CPR', step: 'push', counting: true });
    await until(() => leash.frames.some((f) => f.event === 'ledger' && f.data.tool === 'start_compressions'));
    const entry = leash.frames.find((f) => f.event === 'ledger' && f.data.tool === 'start_compressions')!;
    expect(entry.data).toMatchObject({ accepted: true });
    expect(entry.data.summary).toBeTruthy();
    // the leash carries ledger events only
    expect(new Set(leash.frames.map((f) => f.event))).toEqual(new Set(['ledger']));

    // a clip plays and ends; buttons work
    await until(() => stream.frames.some((f) => f.event === 'play'));
    const play = stream.frames.find((f) => f.event === 'play')!.data;
    expect((await post(`/api/agent/${inc.id}/clip-ended`, inc.token, { line: play.line })).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/played`, inc.token, { confirmationId: 1 })).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' })).status).toBe(204);
    await until(() => stream.frames.some((f) => f.event === 'state' && f.data.phase === 'CONFIRM_BREATHING'));

    await stream.stop();
    await leash.stop();
  });

  it('cprRunning on the offer starts the session with compressions already running (Start tapped before Live connected); anything else is refused', async () => {
    const inc = await incident();
    const bad = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en', cprRunning: 'yes' });
    expect(bad.status).toBe(400);
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en', cprRunning: true });
    expect(r.status).toBe(201);
    const stream = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => stream.frames.some((f) => f.event === 'state'));
    expect(stream.frames.find((f) => f.event === 'state')!.data).toMatchObject({ phase: 'CPR', step: 'push', counting: true });
    await stream.stop();
  });

  it('opened on the offer is accepted (the phone played the calm opening); anything else is refused', async () => {
    const inc = await incident();
    const bad = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en', opened: 'yes' });
    expect(bad.status).toBe(400);
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en', opened: true });
    expect(r.status).toBe(201);
    const stream = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => stream.frames.some((f) => f.event === 'state'));
    expect(stream.frames.find((f) => f.event === 'state')!.data).toMatchObject({ phase: 'ASK_RESPONSIVE', counting: false });
    await stream.stop();
  });

  it('POST /end ends the session a failed browser leaves behind, and frees its slot (token required)', async () => {
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/end`, inc.token, {})).status).toBe(404); // no session yet
    await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en', cprRunning: true });
    expect((await post(`/api/agent/${inc.id}/end`, 'wrong-token', {})).status).toBeGreaterThanOrEqual(400);
    const closes = () => (fake.sideband.sent as any[]).filter((m) => m.type === 'session.close').length;
    expect(closes()).toBe(0);
    expect((await post(`/api/agent/${inc.id}/end`, inc.token, {})).status).toBe(204);
    expect(closes()).toBe(1);
    // a second end is harmless, and the incident can start a new session
    expect((await post(`/api/agent/${inc.id}/end`, inc.token, {})).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER2', lang: 'en' })).status).toBe(201);
  });

  it('every new stream connection starts with the current state, and a late leash replays the ledger from the start', async () => {
    const inc = await incident();
    await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'hi' });
    await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'not_breathing' });
    const a = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => a.frames.length >= 2);
    expect(a.frames[0]!.event).toBe('state');
    expect(a.frames[0]!.data.phase).toBe('POSITION');
    expect(a.frames[1]).toMatchObject({ event: 'listening', data: { status: 'on' } });
    await a.stop();
    const leash = sse(`/api/leash/${inc.report}`, null);
    await until(() => leash.frames.some((f) => f.data.tool === 'button:not_breathing'));
    await leash.stop();
  });

  it('409 when a session is already live for the incident', async () => {
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' })).status).toBe(201);
    const second = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' });
    expect(second.status).toBe(409);
    expect(fake.created).toHaveLength(1);
  });

  it('503 agent_unavailable when OpenAI refuses', async () => {
    const inc = await incident();
    fake.failCreate = true;
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
    // and the incident can try again afterwards
    fake.failCreate = false;
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' })).status).toBe(201);
  });

  it('auth: wrong or missing token is 404 on every route, the leash needs only its path token', async () => {
    const inc = await incident();
    const other = await incident();
    for (const [m, u, b] of [
      ['POST', `/api/agent/${inc.id}/session`, { sdp: 'x', lang: 'en' }],
      ['POST', `/api/agent/${inc.id}/played`, { confirmationId: 1 }],
      ['POST', `/api/agent/${inc.id}/clip-ended`, { line: 'START' }],
      ['POST', `/api/agent/${inc.id}/button`, { action: 'ready' }],
    ] as const) {
      expect((await post(u, null, b)).status, `${u} none`).toBe(404);
      expect((await post(u, other.token, b)).status, `${u} wrong`).toBe(404);
      void m;
    }
    const noTok = await fetch(`${base}/api/agent/${inc.id}/stream`);
    expect(noTok.status).toBe(404);
    const wrong = await fetch(`${base}/api/agent/${inc.id}/stream`, { headers: { 'x-incident-token': other.token } });
    expect(wrong.status).toBe(404);
    expect((await fetch(`${base}/api/leash/not-a-token`)).status).toBe(404);
    expect(fake.created).toHaveLength(0);
  });

  it('rejects bad bodies and live-mode incidents', async () => {
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: '', lang: 'en' })).status).toBe(400);
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'ta' })).status).toBe(400);
    const live = await incident('live');
    expect((await post(`/api/agent/${live.id}/session`, live.token, { sdp: 'x', lang: 'en' })).status).toBe(403);
    await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' });
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'explode' })).status).toBe(400);
    expect((await post(`/api/agent/${inc.id}/clip-ended`, inc.token, { line: 'NOPE' })).status).toBe(400);
    expect((await post(`/api/agent/${inc.id}/played`, inc.token, { confirmationId: 'a' })).status).toBe(400);
  });

  it('actions before a session exists are 404 no_session', async () => {
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'ready' })).status).toBe(404);
  });

  it('the key never appears in any response body or header', async () => {
    const inc = await incident();
    const seen: string[] = [];
    const grab = async (r: Response) => {
      seen.push(JSON.stringify([...r.headers.entries()]), await r.text());
    };
    await grab(await fetch(`${base}/api/config`));
    await grab(await fetch(`${base}/api/health`));
    await grab(await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' }));
    await grab(await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' }));
    await grab(await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'ready' }));
    fake.failCreate = true;
    const inc2 = await incident();
    await grab(await post(`/api/agent/${inc2.id}/session`, inc2.token, { sdp: 'OFFER', lang: 'en' }));
    expect(seen.join('\n')).not.toContain(KEY);
  });
});

describe('caps', () => {
  it('503 agent_unavailable beyond AGENT_MAX_SESSIONS, and the live session is not evicted', async () => {
    await boot({ AGENT_MAX_SESSIONS: '1' });
    const a = await incident();
    const b = await incident();
    expect((await post(`/api/agent/${a.id}/session`, a.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
    const r = await post(`/api/agent/${b.id}/session`, b.token, { sdp: 'x', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
    expect((await post(`/api/agent/${a.id}/button`, a.token, { action: 'not_breathing' })).status).toBe(204);
    // a slot frees when the first session ends
    manual!.advance(3 * 60_000);
    expect((await post(`/api/agent/${b.id}/session`, b.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
  });

  it('at most 3 sessions per incident over its lifetime', async () => {
    await boot({});
    const a = await incident();
    for (let i = 0; i < 3; i++) {
      expect((await post(`/api/agent/${a.id}/session`, a.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
      manual!.advance(3 * 60_000); // idle close
    }
    const r = await post(`/api/agent/${a.id}/session`, a.token, { sdp: 'x', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
  });
});

describe('streams and recovery', () => {
  it('rate-limits the streams with the events limiter', async () => {
    await boot({ RATE_EVENTS_PER_MIN: '2' }); // a bucket of 1
    const inc = await incident();
    const a = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => a.status() === 200);
    const b = await fetch(`${base}/api/agent/${inc.id}/stream`, { headers: { 'x-incident-token': inc.token } });
    expect(b.status).toBe(429);
    const l = await fetch(`${base}/api/leash/${inc.report}`);
    expect(l.status).toBe(429);
    await a.stop();
  });

  it('at most 5 streams per incident (oldest closed) and 5 leash streams per token', async () => {
    await boot({});
    const inc = await incident();
    const streams = Array.from({ length: 6 }, () => sse(`/api/agent/${inc.id}/stream`, inc.token));
    await until(() => streams.every((x) => x.status() === 200));
    await new Promise((r) => setTimeout(r, 100));
    const open = await Promise.all(streams.map((x) => Promise.race([x.closed.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 150))])));
    expect(open.filter((o) => !o)).toHaveLength(1);
    expect(open[0]).toBe(false); // the oldest
    const leashes = Array.from({ length: 6 }, () => sse(`/api/leash/${inc.report}`, null));
    await until(() => leashes.every((x) => x.status() === 200));
    const lopen = await Promise.all(leashes.map((x) => Promise.race([x.closed.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 150))])));
    expect(lopen.filter((o) => !o)).toHaveLength(1);
    expect(lopen[0]).toBe(false);
    await Promise.all([...streams, ...leashes].map((x) => x.stop()));
  });

  it('a lost sideband frees the slot: a new session is allowed, not 409', async () => {
    await boot({});
    const inc = await incident();
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
    fake.dropSideband();
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
    expect(fake.created).toHaveLength(2);
  });

  it('refuses a session on an incident older than the retention minus an hour', async () => {
    await boot({ RETENTION_HOURS: '1' });
    const inc = await incident();
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
    expect(fake.created).toHaveLength(0);
  });

  it('/api/config agent is false when the agent cannot take a new session', async () => {
    await boot({ AGENT_MAX_SESSIONS: '1' });
    const a = await incident();
    expect(((await (await fetch(`${base}/api/config`)).json()) as any).agent).toBe(true);
    await post(`/api/agent/${a.id}/session`, a.token, { sdp: 'x', lang: 'en' });
    expect(((await (await fetch(`${base}/api/config`)).json()) as any).agent).toBe(false);
  });

  it('shutdown closes the OpenAI session', async () => {
    await boot({});
    const a = await incident();
    await post(`/api/agent/${a.id}/session`, a.token, { sdp: 'x', lang: 'en' });
    await app.close();
    expect((fake.sideband.sent as any[]).some((m) => m.type === 'session.close')).toBe(true);
    await boot({}); // so afterEach has something to close
  });
});

describe('buttons only after the Live session ends', () => {
  async function toCprOverHttp(watch = false) {
    const inc = await incident();
    const watcher = watch ? sse(`/api/agent/${inc.id}/stream`, inc.token) : null;
    if (watcher) await until(() => watcher.status() === 200);
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' });
    expect(r.status).toBe(201);
    for (const w of 'he collapsed and he is not breathing'.split(' ')) fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `e_${w}` });
    await new Promise((r) => setTimeout(r, 30));
    fake.sideband.emit({ type: 'session.delegation.created', delegation: { id: 'dR6' } });
    fake.sideband.emit({ type: 'response.event', delegation_id: 'dR6', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'r6', name: 'start_compressions', arguments: '{}' } } });
    await new Promise((r) => setTimeout(r, 30));
    return Object.assign(inc, { watcher });
  }

  it('R6: CPR, the time limit fires, the stream reconnects, the button press works', async () => {
    await boot({});
    const inc = await toCprOverHttp();
    manual!.advance(30 * 60_000 + 1);
    const again = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => again.frames.length >= 2);
    expect(again.frames[0]).toMatchObject({ event: 'state', data: { phase: 'CPR', counting: true } });
    expect(again.frames[1]).toEqual({ event: 'listening', data: { status: 'agent_down' } });
    expect(again.frames.some((f) => f.event === 'ended')).toBe(false);
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' })).status).toBe(204);
    await until(() => again.frames.some((f) => f.event === 'state' && f.data.phase === 'CONFIRM_BREATHING' && f.data.counting === true));
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' })).status).toBe(204);
    await until(() => again.frames.some((f) => f.event === 'state' && f.data.phase === 'RECOVERY' && f.data.counting === false));
    await again.stop();
  });

  it('/played answers 410 with no live session; /clip-ended and /button never do', async () => {
    await boot({});
    const inc = await toCprOverHttp();
    manual!.advance(30 * 60_000 + 1);
    expect((await post(`/api/agent/${inc.id}/played`, inc.token, { confirmationId: 1 })).status).toBe(410);
    expect((await post(`/api/agent/${inc.id}/clip-ended`, inc.token, { line: 'START' })).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'ready' })).status).toBe(204);
  });

  it('clips still advance at once in buttons-only mode: the RECOVERY clip is reported and the queue moves on', async () => {
    await boot({});
    const inc = await toCprOverHttp(true);
    const stream = inc.watcher!;
    manual!.advance(30 * 60_000 + 1); // the time limit fires during CPR
    await until(() => stream.frames.some((f) => f.event === 'listening' && f.data.status === 'agent_down'));
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' })).status).toBe(204);
    expect((await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' })).status).toBe(204);
    await until(() => stream.frames.some((f) => f.event === 'state' && f.data.phase === 'RECOVERY'));
    const plays = () => stream.frames.filter((f) => f.event === 'play').map((f) => f.data.line as string);
    // each report answers 204 and the next clip is played straight away, with no 15 s wait
    for (let i = 0; i < 8 && !plays().includes('RECOVERY'); i++) {
      const n = plays().length;
      const playing = plays().at(-1)!;
      expect((await post(`/api/agent/${inc.id}/clip-ended`, inc.token, { line: playing })).status).toBe(204);
      await until(() => plays().length > n || plays().includes('RECOVERY'));
    }
    expect(plays()).toContain('RECOVERY');
    const last = plays().at(-1)!;
    expect(last).toBe('RECOVERY');
    expect((await post(`/api/agent/${inc.id}/clip-ended`, inc.token, { line: 'RECOVERY' })).status).toBe(204);
    await stream.stop();
  });

  it('a new session on that incident continues it, and the leash replays the whole incident', async () => {
    await boot({});
    const inc = await toCprOverHttp();
    await post(`/api/agent/${inc.id}/button`, inc.token, { action: 'breathing' });
    manual!.advance(30 * 60_000 + 1);
    expect((await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
    const leash = sse(`/api/leash/${inc.report}`, null);
    await until(() => leash.frames.some((f) => f.data.tool === 'button:breathing') && leash.frames.some((f) => f.data.tool === 'start_compressions'));
    const stream = sse(`/api/agent/${inc.id}/stream`, inc.token);
    await until(() => stream.frames.length >= 2);
    expect(stream.frames[0]).toMatchObject({ data: { phase: 'CONFIRM_BREATHING', counting: true } });
    expect(stream.frames[1]).toEqual({ event: 'listening', data: { status: 'on' } });
    await leash.stop();
    await stream.stop();
  });

  it('at most 3 live sessions per client address', async () => {
    await boot({});
    const incs = [await incident(), await incident(), await incident(), await incident()];
    for (const i of incs.slice(0, 3)) expect((await post(`/api/agent/${i.id}/session`, i.token, { sdp: 'x', lang: 'en' })).status).toBe(201);
    const r = await post(`/api/agent/${incs[3]!.id}/session`, incs[3]!.token, { sdp: 'x', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
  });
});

describe('without a key', () => {
  beforeEach(() => boot({}, false));

  it('503 agent_unavailable and /api/config agent: false', async () => {
    expect((await (await fetch(`${base}/api/config`)).json() as any).agent).toBe(false);
    const inc = await incident();
    const r = await post(`/api/agent/${inc.id}/session`, inc.token, { sdp: 'OFFER', lang: 'en' });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: 'agent_unavailable' });
  });
});

describe('config', () => {
  it('reads the key and the agent settings, with safe defaults', () => {
    const c = loadConfig({ OPENAI_API_KEY: ' k ', AGENT_BRAIN_MODEL: 'm1', AGENT_FIXED_LINES: 'live' });
    expect(c.openaiKey).toBe('k');
    expect(c.agentBrainModel).toBe('m1');
    expect(c.agentFixedLines).toBe('live');
    const d = loadConfig({});
    expect(d.openaiKey).toBeNull();
    expect(d.agentBrainModel).toBe('gpt-6.3-astra');
    expect(d.agentFixedLines).toBe('clip');
    expect(loadConfig({ AGENT_FIXED_LINES: 'nonsense' }).agentFixedLines).toBe('clip');
    expect([d.agentMaxSessions, d.agentMaxPerIncident, d.agentMaxMinutes]).toEqual([20, 3, 30]);
    const e = loadConfig({ AGENT_MAX_SESSIONS: '5', AGENT_MAX_SESSIONS_PER_INCIDENT: '2', AGENT_SESSION_MAX_MINUTES: '10' });
    expect([e.agentMaxSessions, e.agentMaxPerIncident, e.agentMaxMinutes]).toEqual([5, 2, 10]);
    expect(loadConfig({ AGENT_MAX_SESSIONS: '0' }).agentMaxSessions).toBe(20);
    expect(d.agentTimeoutMs).toBe(5000);
    expect(loadConfig({ AGENT_TIMEOUT_MS: '2500' }).agentTimeoutMs).toBe(2500);
    expect(loadConfig({ AGENT_TIMEOUT_MS: 'x' }).agentTimeoutMs).toBe(5000);
  });
});
void reportTokenOf;
