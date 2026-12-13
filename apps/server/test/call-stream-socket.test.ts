import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { decodeBinary, upgradeSummary, watchStreamSocket, KEEPALIVE_PING_MS, SILENT_STREAM_MS } from '../src/call/stream-socket.js';
import { makeClock } from './clock-util.js';

function rig(headers: Record<string, unknown> = { host: 'x', 'user-agent': 'vobiz-stream/1', 'sec-websocket-protocol': 'audio', 'authorization': 'secret-value' }) {
  const clock = makeClock();
  const socket = Object.assign(new EventEmitter(), { readyState: 1, pings: 0, ping() { this.pings++; } });
  const events: Array<[string, Record<string, unknown>?]> = [];
  const messages: string[] = [];
  const audio: Buffer[] = [];
  let closed = 0;
  const bridge = {
    event: (n: string, f?: Record<string, unknown>) => void events.push([n, f]),
    onVobizMessage: (r: string) => void messages.push(r),
    onVobizAudio: (b: Buffer) => void audio.push(b),
    onVobizClosed: () => void closed++,
  };
  const early = watchStreamSocket(socket as any, { headers, ip: '10.0.0.1', socket: { remoteAddress: '18.96.232.169' } }, clock.timers as any);
  early.attach(bridge as any);
  return { early, bridge, socket, events, messages, audio, clock, closed: () => closed };
}
const names = (r: ReturnType<typeof rig>) => r.events.map((e) => e[0]);

describe('the stream socket, before any parsing', () => {
  it('logs the upgrade: header names only, three non-secret values, the remote address', () => {
    const r = rig();
    const up = r.events.find((e) => e[0] === 'socket_upgrade')![1]!;
    expect(up.remote).toBe('18.96.232.169');
    expect(String(up.headers)).toContain('authorization');
    expect(JSON.stringify(up)).not.toContain('secret-value');
    expect(up.ua).toBe('vobiz-stream/1');
    expect(up.protocol).toBe('audio');
    expect(upgradeSummary({ a: 1 }).protocol).toBe('');
  });

  it('logs the first five frames of any kind: text, binary, ping, pong, close with code and reason', () => {
    const r = rig();
    r.socket.emit('message', Buffer.from('{"event":"start"}'), false);
    r.socket.emit('message', Buffer.alloc(160), true);
    r.socket.emit('ping', Buffer.alloc(0));
    r.socket.emit('pong', Buffer.alloc(2));
    r.socket.emit('close', 1006, Buffer.from('gone'));
    r.socket.emit('ping', Buffer.alloc(0)); // the sixth is not logged
    const f = r.events.filter((e) => e[0] === 'socket_frame').map((e) => e[1]!);
    expect(f.map((x) => x.kind)).toEqual(['text', 'binary', 'ping', 'pong', 'close']);
    expect(f[1]).toMatchObject({ len: 160 });
    expect(f[4]).toMatchObject({ code: 1006, reason: 'gone' });
    expect(r.closed()).toBe(1);
  });
});

describe('binary frames are accepted', () => {
  it('JSON sent as a binary frame is handled like a text message', () => {
    const r = rig();
    r.socket.emit('message', Buffer.from('{"event":"start","start":{"streamId":"S"}}'), true);
    expect(r.messages).toEqual(['{"event":"start","start":{"streamId":"S"}}']);
  });
  it('a binary frame of 160, 320 or 640 bytes that is not JSON is a media frame', () => {
    const r = rig();
    for (const n of [160, 320, 640]) r.socket.emit('message', Buffer.alloc(n, 0x7f), true);
    expect(r.audio.map((b) => b.length)).toEqual([160, 320, 640]);
    expect(r.messages).toEqual([]);
  });
  it('a binary frame that is neither is dropped without harm', () => {
    const r = rig();
    r.socket.emit('message', Buffer.alloc(33, 0x7f), true);
    expect(r.audio).toEqual([]);
    expect(r.messages).toEqual([]);
    expect(decodeBinary(Buffer.from('not json at all')).kind).toBe('other');
  });
  it('a text frame (isBinary false, or a string) goes to the parser as it is', () => {
    const r = rig();
    r.socket.emit('message', Buffer.from('{"event":"media"}'), false);
    r.socket.emit('message', '{"event":"x"}');
    expect(r.messages).toEqual(['{"event":"media"}', '{"event":"x"}']);
  });
});

describe('a silent socket', () => {
  it('is sent nothing at all before a start: no ping, no audio', () => {
    const r = rig();
    r.clock.advance(SILENT_STREAM_MS - 100);
    expect(r.socket.pings).toBe(0);
    expect(names(r)).not.toContain('probe_ping');
  });
  it('once frames have come, a keepalive ping goes out every 20 s', () => {
    const r = rig();
    r.socket.emit('message', Buffer.from('{"event":"start"}'), false);
    r.clock.advance(KEEPALIVE_PING_MS + 50);
    expect(r.socket.pings).toBe(1);
    r.clock.advance(KEEPALIVE_PING_MS);
    expect(r.socket.pings).toBe(2);
  });
  it('after 10 s of nothing it logs silent_stream with the remote address', () => {
    const r = rig();
    r.clock.advance(SILENT_STREAM_MS + 50);
    const e = r.events.find((x) => x[0] === 'silent_stream');
    expect(e![1]).toMatchObject({ remote: '18.96.232.169' });
  });
  it('a stream that spoke is not silent, and a closed socket stops its timers', () => {
    const r = rig();
    r.socket.emit('message', Buffer.from('{}'), false);
    r.clock.advance(SILENT_STREAM_MS + 50);
    expect(names(r)).not.toContain('silent_stream');
    const q = rig();
    q.socket.emit('close', 1000, Buffer.alloc(0));
    q.clock.advance(SILENT_STREAM_MS + 50);
    expect(names(q)).not.toContain('silent_stream');
    expect(q.socket.pings).toBe(0);
  });
});

describe('frames that arrive before the bridge exists', () => {
  it('are held and replayed in order, with the count logged, and the close is replayed too', () => {
    const clock = makeClock();
    const socket = Object.assign(new EventEmitter(), { readyState: 1, ping() {} });
    const early = watchStreamSocket(socket as any, { headers: {}, socket: { remoteAddress: '18.96.230.122' } }, clock.timers as any);
    const got: string[] = [];
    const events: string[] = [];
    socket.emit('message', Buffer.from('{"event":"start","n":1}'), false);
    socket.emit('message', Buffer.from('{"event":"media","n":2}'), true); // JSON as binary
    socket.emit('message', Buffer.alloc(160, 1), true);
    socket.emit('close', 1000, Buffer.alloc(0));
    expect(got).toEqual([]);
    early.attach({
      event: (n: string, f?: any) => void events.push(n + (f?.frames !== undefined ? `:${f.frames}` : '')),
      onVobizMessage: (r: string) => void got.push(r),
      onVobizAudio: (b: Buffer) => void got.push(`audio${b.length}`),
      onVobizClosed: () => void got.push('closed'),
    } as any);
    expect(got).toEqual(['{"event":"start","n":1}', '{"event":"media","n":2}', 'audio160', 'closed']);
    expect(events).toContain('socket_buffered:3');
    expect(events).toContain('socket_upgrade');
  });
});
