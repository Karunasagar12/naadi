import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { fakeOpenAI, realOpenAI } from '../src/agent/openai.js';

const KEY = 'sk-test-SECRET-KEY-1234';
let wss: WebSocketServer | null = null;
afterEach(() => void wss?.close());

async function serve(onConn: (ws: import('ws').WebSocket, req: import('node:http').IncomingMessage, msgs: any[]) => void) {
  const msgs: any[] = [];
  let url = '';
  let auth: string | undefined;
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws, req) => {
    url = req.url ?? '';
    auth = req.headers.authorization;
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    onConn(ws, req, msgs);
  });
  await new Promise<void>((r) => wss!.once('listening', r));
  return { msgs, wsBase: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, seen: () => ({ url, auth }) };
}
const until = async (f: () => boolean, ms = 1500) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

describe('realOpenAI.connectLive (a call\'s Live socket)', () => {
  it('opens with the key, sends session.start first, and resolves ready with the session id', async () => {
    const s = await serve((ws) => ws.once('message', () => ws.send(JSON.stringify({ type: 'session.started', session: { id: 'live_call_9' } }))));
    const sock = realOpenAI(KEY, { wsBase: s.wsBase }).connectLive({ model: 'gpt-live-1.1', audio: { format: { type: 'audio/pcmu', rate: 8000 } } });
    expect(await sock.ready).toBe('live_call_9');
    expect(s.seen().url).toBe('/v1/live/sessions');
    expect(s.seen().auth).toBe(`Bearer ${KEY}`);
    expect(s.msgs[0]).toEqual({ type: 'session.start', session: { model: 'gpt-live-1.1', audio: { format: { type: 'audio/pcmu', rate: 8000 } } } });
    sock.close();
  });

  it('sends audio as base64 input_audio.append and hands output audio to onAudio, other events to onEvent', async () => {
    const s = await serve((ws) =>
      ws.on('message', (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === 'session.start') {
          ws.send(JSON.stringify({ type: 'session.started', session: { id: 'x' } }));
          ws.send(JSON.stringify({ type: 'session.output_audio.delta', delta: Buffer.from([1, 2, 3]).toString('base64') }));
          ws.send(JSON.stringify({ type: 'session.input_transcript.delta', delta: ' hi', event_id: 'e1' }));
        }
      }),
    );
    const sock = realOpenAI(KEY, { wsBase: s.wsBase }).connectLive({});
    const audio: Buffer[] = [];
    const events: any[] = [];
    sock.onAudio((b) => audio.push(b));
    sock.onEvent((e) => events.push(e));
    await sock.ready;
    sock.sendAudio(Buffer.from([9, 8]));
    await until(() => audio.length === 1 && events.length >= 1 && s.msgs.length >= 2);
    expect([...audio[0]!]).toEqual([1, 2, 3]);
    expect(events.map((e) => e.type)).toEqual(['session.started', 'session.input_transcript.delta']);
    expect(s.msgs[1]).toEqual({ type: 'session.input_audio.append', audio: Buffer.from([9, 8]).toString('base64') });
    sock.close();
  });

  it('ready rejects when the API errors before it started (a format it does not accept), with no key or body in the message', async () => {
    const s = await serve((ws) => ws.once('message', () => ws.send(JSON.stringify({ type: 'error', error: { code: 'bad_format', message: `no ${KEY}` } }))));
    const err = (await realOpenAI(KEY, { wsBase: s.wsBase }).connectLive({}).ready.then(() => new Error('no error'), (e: Error) => e));
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain('bad_format');
  });

  it('ready rejects when the socket closes first, and onClose fires', async () => {
    const s = await serve((ws) => ws.once('message', () => ws.close()));
    const sock = realOpenAI(KEY, { wsBase: s.wsBase }).connectLive({});
    let closed = 0;
    sock.onClose(() => closed++);
    await expect(sock.ready).rejects.toThrow();
    await until(() => closed >= 1);
  });

  it('messages sent before it opens are kept in order; send after close is a no-op', async () => {
    const s = await serve((ws) => ws.on('message', (d) => JSON.parse(d.toString()).type === 'session.start' && ws.send(JSON.stringify({ type: 'session.started', session: { id: 'x' } }))));
    const sock = realOpenAI(KEY, { wsBase: s.wsBase }).connectLive({});
    sock.send({ type: 'session.instructions.append', content: 'a' });
    sock.sendAudio(Buffer.from([1]));
    await sock.ready;
    await until(() => s.msgs.length >= 3);
    expect(s.msgs.map((m) => m.type)).toEqual(['session.start', 'session.instructions.append', 'session.input_audio.append']);
    sock.close();
    expect(() => sock.send({ type: 'x' })).not.toThrow();
    expect(() => sock.sendAudio(Buffer.from([1]))).not.toThrow();
  });

  it('the fake hands out sockets the test can speak into', async () => {
    const f = fakeOpenAI();
    const sock = f.connectLive({ a: 1 });
    expect(await sock.ready).toBe('live_call_1');
    const audio: Buffer[] = [];
    sock.onAudio((b) => audio.push(b));
    f.liveSockets[0]!.emitAudio(Buffer.from([5]));
    expect(audio).toHaveLength(1);
    sock.sendAudio(Buffer.from([7]));
    expect(f.liveSockets[0]!.audioIn).toHaveLength(1);
    expect(f.liveSockets[0]!.session).toEqual({ a: 1 });
  });
});
