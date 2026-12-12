import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { fakeOpenAI, realOpenAI } from '../src/agent/openai.js';

const KEY = 'sk-test-SECRET-KEY-1234';

interface Seen { url: string; method: string; headers: IncomingMessage['headers']; body: any }
let server: Server;
let base: string;
let seen: Seen[];
let reply: { status: number; body: unknown };

beforeEach(async () => {
  seen = [];
  reply = { status: 200, body: {} };
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
});

describe('realOpenAI.createWebrtcSession', () => {
  it('posts the session and the SDP offer with a Bearer header and returns id and answer', async () => {
    reply = { status: 201, body: { session: { id: 'live_u0_abc' }, transport: { type: 'webrtc', sdp: 'ANSWER' } } };
    const out = await realOpenAI(KEY, { httpBase: base }).createWebrtcSession({ model: 'gpt-live-1.1' }, 'OFFER');
    expect(out).toEqual({ id: 'live_u0_abc', sdp: 'ANSWER' });
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe('/v1/live/sessions');
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.body).toEqual({ session: { model: 'gpt-live-1.1' }, transport: { type: 'webrtc', sdp: 'OFFER' } });
  });

  it('throws on a non-2xx without the key or the response body in the message', async () => {
    reply = { status: 401, body: { error: { message: `bad key ${KEY} and secret body text` } } };
    const err = await realOpenAI(KEY, { httpBase: base }).createWebrtcSession({}, 'OFFER').catch((e) => e as Error) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain('secret body text');
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(KEY);
  });

  it('throws when the reply has no session id or answer', async () => {
    reply = { status: 201, body: { session: {} } };
    await expect(realOpenAI(KEY, { httpBase: base }).createWebrtcSession({}, 'OFFER')).rejects.toThrow();
  });
});

describe('realOpenAI.decide', () => {
  it('maps the Decisions answers to name, choice and confidence', async () => {
    reply = {
      status: 200,
      body: {
        model: 'gpt-6-luna',
        answers: [
          { type: 'choice', name: 'reply', choice: 'clear_yes', probabilities: [], confidence: 0.97 },
          { type: 'refusal', name: 'other' },
        ],
      },
    };
    const out = await realOpenAI(KEY, { httpBase: base }).decide(
      [{ role: 'assistant', content: 'Are they breathing normally?' }, { role: 'user', content: 'yes he is breathing normally' }],
      [{ type: 'choice', name: 'reply' }],
    );
    expect(out).toEqual([{ name: 'reply', choice: 'clear_yes', confidence: 0.97 }]);
    expect(seen[0]!.url).toBe('/v1/decisions');
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.body.model).toBe('gpt-6-luna');
    expect(seen[0]!.body.input).toEqual([
      { role: 'assistant', content: [{ type: 'output_text', text: 'Are they breathing normally?' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'yes he is breathing normally' }] },
    ]);
    expect(seen[0]!.body.questions).toEqual([{ type: 'choice', name: 'reply' }]);
  });

  it('throws a key-free error on a failure', async () => {
    reply = { status: 500, body: { error: KEY } };
    const err = await realOpenAI(KEY, { httpBase: base }).decide([{ role: 'user', content: 'x' }], []).catch((e) => e as Error) as Error;
    expect(err.message).not.toContain(KEY);
  });
});

describe('realOpenAI.attach (sideband)', () => {
  it('sends the key as a header, queues sends until open, and deduplicates replayed events by event_id', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.on('listening', r));
    const port = (wss.address() as AddressInfo).port;
    const got: string[] = [];
    let auth: string | undefined;
    let path = '';
    wss.on('connection', (ws, req) => {
      auth = req.headers.authorization;
      path = req.url ?? '';
      ws.on('message', (m) => got.push(m.toString()));
      ws.send(JSON.stringify({ type: 'session.started', event_id: 'e1' }));
      ws.send(JSON.stringify({ type: 'session.started', event_id: 'e1' }));
      ws.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'e2', delta: ' Help' }));
      ws.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'e2', delta: ' Help' }));
      ws.send(JSON.stringify({ type: 'session.usage.updated' }));
      ws.send(JSON.stringify({ type: 'session.usage.updated' }));
    });
    const sb = realOpenAI(KEY, { wsBase: `ws://127.0.0.1:${port}` }).attach('live_u0_abc');
    const events: any[] = [];
    sb.onEvent((e) => events.push(e));
    sb.send({ type: 'session.instructions.append', content: 'hi' }); // before the socket is open
    await new Promise((r) => setTimeout(r, 200));
    expect(auth).toBe(`Bearer ${KEY}`);
    expect(path).toBe('/v1/live/sessions/live_u0_abc/attach');
    expect(events.map((e) => e.type)).toEqual(['session.started', 'session.input_transcript.delta', 'session.usage.updated', 'session.usage.updated']);
    expect(got.map((g) => JSON.parse(g).type)).toEqual(['session.instructions.append']);
    let closed = false;
    sb.onClose(() => (closed = true));
    sb.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toBe(true);
    await new Promise((r) => wss.close(r));
  });
});

describe('realOpenAI sideband memory and closing', () => {
  async function serve(onConn: (ws: import('ws').WebSocket) => void) {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.on('listening', r));
    wss.on('connection', onConn);
    return { wss, wsBase: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}` };
  }

  it('remembers only the last 2,000 event ids', async () => {
    const { wss, wsBase } = await serve((ws) => {
      for (let i = 0; i < 2500; i++) ws.send(JSON.stringify({ type: 'x', event_id: `e${i}` }));
      ws.send(JSON.stringify({ type: 'x', event_id: 'e2400' })); // recent: still a duplicate
      ws.send(JSON.stringify({ type: 'x', event_id: 'e0' })); // long gone: delivered again
    });
    const sb = realOpenAI(KEY, { wsBase }).attach('s');
    let n = 0;
    sb.onEvent(() => n++);
    await new Promise((r) => setTimeout(r, 400));
    expect(n).toBe(2501);
    sb.close();
    await new Promise((r) => wss.close(r));
  });

  it('a close requested while still connecting sends the queued session.close first', async () => {
    const got: string[] = [];
    const { wss, wsBase } = await serve((ws) => ws.on('message', (m) => got.push(m.toString())));
    const sb = realOpenAI(KEY, { wsBase }).attach('s');
    sb.send({ type: 'session.close' });
    sb.close(); // before the socket opened
    await new Promise((r) => setTimeout(r, 300));
    expect(got.map((g) => JSON.parse(g).type)).toEqual(['session.close']);
    await new Promise((r) => wss.close(r));
  });
});

describe('realOpenAI.closeSession', () => {
  it('attaches and sends session.close', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.on('listening', r));
    const port = (wss.address() as AddressInfo).port;
    const got: string[] = [];
    wss.on('connection', (ws) => ws.on('message', (m) => got.push(m.toString())));
    realOpenAI(KEY, { wsBase: `ws://127.0.0.1:${port}` }).closeSession('live_u0_abc');
    await new Promise((r) => setTimeout(r, 200));
    expect(got.map((g) => JSON.parse(g).type)).toEqual(['session.close']);
    await new Promise((r) => wss.close(r));
  });
});

describe('fakeOpenAI', () => {
  it('records sends, replays emitted events and returns configured decisions', async () => {
    const f = fakeOpenAI();
    const s = await f.createWebrtcSession({ a: 1 }, 'OFFER');
    expect(s.id).toBeTruthy();
    const sb = f.attach(s.id);
    const events: any[] = [];
    sb.onEvent((e) => events.push(e));
    sb.send({ type: 'x' });
    f.sideband.emit({ type: 'y' });
    expect(f.sideband.sent).toEqual([{ type: 'x' }]);
    expect(events).toEqual([{ type: 'y' }]);
    f.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
    expect(await f.decide([], [])).toEqual([{ name: 'reply', choice: 'clear_yes', confidence: 0.9 }]);
  });
});
