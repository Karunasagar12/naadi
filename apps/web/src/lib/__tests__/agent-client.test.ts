import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectAgent, fetchSseStream, type AgentStreamEvent } from '../agent-client';

const calls: string[] = [];
const log = (s: string) => calls.push(s);

class FakeChannel {
  closed = false;
  constructor(readonly label: string) {}
  close() {
    this.closed = true;
    log('channel.close');
  }
}

class FakePC {
  static last: FakePC;
  static neverIce = false;
  ontrack: ((e: { track: unknown; streams?: unknown[] }) => void) | null = null;
  iceGatheringState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remote: { type: string; sdp: string } | null = null;
  channels: FakeChannel[] = [];
  closed = false;
  added: unknown[] = [];
  listeners = new Map<string, () => void>();
  constructor() {
    FakePC.last = this;
  }
  addTrack(t: unknown) {
    log('addTrack');
    this.added.push(t);
  }
  createDataChannel(label: string) {
    log('createDataChannel:' + label);
    const c = new FakeChannel(label);
    this.channels.push(c);
    return c;
  }
  async createOffer() {
    log('createOffer');
    return { type: 'offer', sdp: 'OFFER' };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    log('setLocal');
    this.localDescription = d;
    if (FakePC.neverIce) return;
    setTimeout(() => {
      this.iceGatheringState = 'complete';
      this.listeners.get('icegatheringstatechange')?.();
    }, 5);
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    log('setRemote');
    this.remote = d;
  }
  addEventListener(n: string, cb: () => void) {
    this.listeners.set(n, cb);
  }
  removeEventListener(n: string) {
    this.listeners.delete(n);
  }
  close() {
    this.closed = true;
    log('pc.close');
  }
}

function fakeMic() {
  const t = { stopped: false, stop() { this.stopped = true; } };
  return { track: t, stream: { getTracks: () => [t], getAudioTracks: () => [t] } };
}

function fakeAudio() {
  return { muted: false, srcObject: null as unknown, play: vi.fn(async () => undefined) };
}

function setup(over: { status?: number } = {}) {
  const mic = fakeMic();
  const events: AgentStreamEvent[] = [];
  const streams: { url: string; headers: Record<string, string>; emit: (n: string, d: unknown) => void; closed: boolean }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    log('fetch:' + url);
    const status = over.status ?? 201;
    return { ok: status >= 200 && status < 300, status, json: async () => (status === 201 ? { sdp: 'ANSWER' } : { reason: 'agent_unavailable' }) } as Response;
  });
  const audioEl = fakeAudio();
  const deps = {
    incidentId: 'inc1',
    token: 'tok1',
    lang: 'en' as const,
    onEvent: (e: AgentStreamEvent) => events.push(e),
    audioEl: audioEl as unknown as HTMLAudioElement,
    getUserMedia: vi.fn(async () => {
      log('getUserMedia');
      return mic.stream as unknown as MediaStream;
    }),
    RTCPeerConnection: FakePC as unknown as typeof RTCPeerConnection,
    fetch: fetchMock as unknown as typeof fetch,
    EventSource: (url: string, init: { headers: Record<string, string> }, on: (n: string, d: string) => void) => {
      log('stream:' + url);
      const s = { url, headers: init.headers, closed: false, emit: (n: string, d: unknown) => on(n, JSON.stringify(d)) };
      streams.push(s);
      return { close: () => { s.closed = true; log('stream.close'); } };
    },
  };
  return { deps, mic, events, streams, fetchMock, audioEl };
}

beforeEach(() => {
  calls.length = 0;
  FakePC.neverIce = false;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('connectAgent', () => {
  it('follows the spike order: mic, tracks, data channel, offer, ICE, POST, answer, then the stream', async () => {
    const { deps, fetchMock, streams } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    expect(calls).toEqual([
      'getUserMedia',
      'addTrack',
      'createDataChannel:oai-events',
      'createOffer',
      'setLocal',
      'fetch:/api/agent/inc1/session',
      'setRemote',
      'stream:/api/agent/inc1/stream',
    ]);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-incident-token']).toBe('tok1');
    expect(JSON.parse(init.body as string)).toEqual({ sdp: 'OFFER', lang: 'en' });
    expect(FakePC.last.remote).toEqual({ type: 'answer', sdp: 'ANSWER' });
    expect(streams[0]!.headers['x-incident-token']).toBe('tok1');
  });

  it('does not wait forever for ICE: posts after 10 s', async () => {
    const { deps } = setup();
    FakePC.neverIce = true; // gathering never completes
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(9_900);
    expect(calls).not.toContain('fetch:/api/agent/inc1/session');
    await vi.advanceTimersByTimeAsync(200);
    await p;
    expect(calls).toContain('fetch:/api/agent/inc1/session');
  });

  it('a 503 rejects with reason agent_unavailable and releases the mic and the connection', async () => {
    const { deps, mic } = setup({ status: 503 });
    const p = connectAgent(deps);
    const assertion = expect(p).rejects.toMatchObject({ reason: 'agent_unavailable' });
    await vi.advanceTimersByTimeAsync(20);
    await assertion;
    expect(mic.track.stopped).toBe(true);
    expect(FakePC.last.closed).toBe(true);
  });

  it('a 409 rejects too (a session is already live)', async () => {
    const { deps } = setup({ status: 409 });
    const p = connectAgent(deps);
    const assertion = expect(p).rejects.toMatchObject({ reason: 'session_live' });
    await vi.advanceTimersByTimeAsync(20);
    await assertion;
  });

  it('a denied microphone rejects without a request to the server', async () => {
    const { deps, fetchMock } = setup();
    deps.getUserMedia = vi.fn(async () => {
      throw new Error('denied');
    });
    await expect(connectAgent(deps)).rejects.toMatchObject({ reason: 'mic_denied' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes stream events to onEvent', async () => {
    const { deps, events, streams } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    streams[0]!.emit('listening', { status: 'on' });
    streams[0]!.emit('garbage', 'x');
    expect(events).toEqual([{ event: 'listening', data: { status: 'on' } }]);
  });

  it('mute event mutes at once and unmutes after the time; a longer mute wins', async () => {
    const { deps, streams, audioEl } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    streams[0]!.emit('mute', { ms: 2500 });
    expect(audioEl.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(2400);
    expect(audioEl.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(audioEl.muted).toBe(false);
    conn.muteVoice(1000);
    conn.muteVoice(500);
    await vi.advanceTimersByTimeAsync(600);
    expect(audioEl.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(audioEl.muted).toBe(false);
  });

  it('played, clipEnded and button post to the contract endpoints with the token', async () => {
    const { deps, fetchMock } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    fetchMock.mockClear();
    conn.played(7);
    conn.clipEnded('KEEP_GOING');
    conn.button('breathing');
    const got = fetchMock.mock.calls.map(([u, i]) => [u, JSON.parse((i as RequestInit).body as string), ((i as RequestInit).headers as Record<string, string>)['x-incident-token']]);
    expect(got).toEqual([
      ['/api/agent/inc1/played', { confirmationId: 7 }, 'tok1'],
      ['/api/agent/inc1/clip-ended', { line: 'KEEP_GOING' }, 'tok1'],
      ['/api/agent/inc1/button', { action: 'breathing' }, 'tok1'],
    ]);
  });

  it('close stops tracks and closes the stream, the data channel and the connection', async () => {
    const { deps, mic, streams } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.close();
    expect(mic.track.stopped).toBe(true);
    expect(streams[0]!.closed).toBe(true);
    expect(FakePC.last.channels[0]!.closed).toBe(true);
    expect(FakePC.last.closed).toBe(true);
  });

  it('a rejected audio play() reports the block so the screen can ask for a tap', async () => {
    const { deps, audioEl } = setup();
    const blocked = vi.fn();
    audioEl.play = vi.fn(async () => {
      throw new Error('NotAllowedError');
    });
    const p = connectAgent({ ...deps, onAudioBlocked: blocked });
    await vi.advanceTimersByTimeAsync(20);
    await p;
    FakePC.last.ontrack?.({ track: {}, streams: [{}] } as never);
    await vi.advanceTimersByTimeAsync(1);
    expect(blocked).toHaveBeenCalled();
  });
});

describe('fetchSseStream (header auth, reconnects)', () => {
  function sseBody(chunks: string[]) {
    return new ReadableStream<Uint8Array>({
      start(c) {
        for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
        c.close();
      },
    });
  }

  it('sends the header, parses events, and reconnects after the stream drops', async () => {
    const seen: [string, string][] = [];
    let n = 0;
    const f = vi.fn(async () => {
      n++;
      return { ok: true, body: sseBody([`event: state\ndata: {"n":${n}}\n\n`]) } as unknown as Response;
    });
    const s = fetchSseStream('/x', { headers: { 'x-incident-token': 't' } }, (e, d) => seen.push([e, d]), f as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(5);
    expect(seen).toEqual([['state', '{"n":1}']]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen).toEqual([['state', '{"n":1}'], ['state', '{"n":2}']]);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ 'x-incident-token': 't' });
    s.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
