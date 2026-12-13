import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectAgent, fetchSseStream, type ClientEvent } from '../agent-client';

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
  static holdRemote: Promise<void> | null = null;
  ontrack: ((e: { track: unknown; streams?: unknown[] }) => void) | null = null;
  iceGatheringState = 'new';
  connectionState = 'new';
  onconnectionstatechange: (() => void) | null = null;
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
    if (FakePC.holdRemote) await FakePC.holdRemote;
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
  return { muted: false, srcObject: null as unknown, currentTime: 0, play: vi.fn(async () => undefined) };
}

function setup(over: { status?: number } = {}) {
  const mic = fakeMic();
  const events: ClientEvent[] = [];
  const streams: { url: string; headers: Record<string, string>; emit: (n: string, d: unknown) => void; closed: boolean; hooks?: { onOpen?: () => void; onFatal?: (s: number) => void } }[] = [];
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
    onEvent: (e: ClientEvent) => events.push(e),
    audioEl: audioEl as unknown as HTMLAudioElement,
    getUserMedia: vi.fn(async () => {
      log('getUserMedia');
      return mic.stream as unknown as MediaStream;
    }),
    RTCPeerConnection: FakePC as unknown as typeof RTCPeerConnection,
    fetch: fetchMock as unknown as typeof fetch,
    EventSource: (url: string, init: { headers: Record<string, string> }, on: (n: string, d: string) => void, hooks?: { onOpen?: () => void; onFatal?: (s: number) => void }) => {
      log('stream:' + url);
      const s = { url, headers: init.headers, hooks, closed: false, emit: (n: string, d: unknown) => on(n, JSON.stringify(d)) };
      streams.push(s);
      return { close: () => { s.closed = true; log('stream.close'); } };
    },
  };
  return { deps, mic, events, streams, fetchMock, audioEl };
}

beforeEach(() => {
  calls.length = 0;
  FakePC.neverIce = false;
  FakePC.holdRemote = null;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('connectAgent: the early floor event and the prepared-session id', () => {
  it('a floor event that arrives while setRemoteDescription is still pending is not undone by a timer created afterwards', async () => {
    const s = setup();
    const failed = vi.fn();
    Object.assign(s.deps, { fromCall: true, onFloorFailed: failed });
    let release!: () => void;
    FakePC.holdRemote = new Promise<void>((r) => (release = r));
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    expect(s.streams).toHaveLength(1); // subscribed before the answer is applied
    s.streams[0]!.emit('floor', { holder: 'web' }); // the early event
    expect(s.audioEl.muted).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(10);
    await p;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failed).not.toHaveBeenCalled();
    expect(FakePC.last.closed).toBe(false);
    expect(s.streams[0]!.closed).toBe(false);
    expect(s.audioEl.muted).toBe(false);
  });

  it('without an early floor event the give-up timer still closes a page that is never handed the floor', async () => {
    const s = setup();
    const failed = vi.fn();
    Object.assign(s.deps, { fromCall: true, onFloorFailed: failed });
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    await vi.advanceTimersByTimeAsync(21_000);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('the floor granted twice, or before and after, never arms the timer', async () => {
    const s = setup();
    const failed = vi.fn();
    Object.assign(s.deps, { fromCall: true, onFloorFailed: failed });
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    s.streams[0]!.emit('floor', { holder: 'web' });
    s.streams[0]!.emit('floor', { holder: 'web' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failed).not.toHaveBeenCalled();
  });

  it('ready carries the id the server returned with the prepared session', async () => {
    const s = setup();
    s.fetchMock.mockImplementation(async (url: string) => ({ ok: true, status: url.endsWith('/session') ? 201 : 204, json: async () => ({ sdp: 'ANSWER', handoverId: 'h-42' }) }) as unknown as Response);
    Object.assign(s.deps, { fromCall: true });
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.clipEnded('START');
    await vi.advanceTimersByTimeAsync(5);
    const ready = s.fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/ready'));
    expect(ready).toHaveLength(1);
    expect(JSON.parse((ready[0]![1] as RequestInit).body as string)).toEqual({ handoverId: 'h-42' });
  });

  it('a plain session has no id and sends an empty ready', async () => {
    const s = setup();
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.clipEnded('START');
    await vi.advanceTimersByTimeAsync(5);
    const ready = s.fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/ready'));
    expect(JSON.parse((ready[0]![1] as RequestInit).body as string)).toEqual({});
  });

  it('a 409 on ready (stale id) from a call link closes the page, silent', async () => {
    const s = setup();
    const failed = vi.fn();
    s.fetchMock.mockImplementation(async (url: string) => (url.endsWith('/ready') ? ({ ok: false, status: 409, json: async () => ({}) } as Response) : ({ ok: true, status: 201, json: async () => ({ sdp: 'A', handoverId: 'x' }) } as Response)));
    Object.assign(s.deps, { fromCall: true, onFloorFailed: failed });
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.clipEnded('START');
    await vi.advanceTimersByTimeAsync(50);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(s.audioEl.muted).toBe(true);
  });
});

describe('connectAgent: a page opened from a call link stays silent until the floor is the screen\'s', () => {
  const callDeps = (over: Partial<Record<string, unknown>> = {}) => {
    const s = setup();
    const muterEl = s.audioEl;
    const mutedAtSession: boolean[] = [];
    const orig = s.fetchMock.getMockImplementation()!;
    s.fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/session')) mutedAtSession.push(muterEl.muted);
      return orig(url, init);
    });
    const failed = vi.fn();
    Object.assign(s.deps, { fromCall: true, onFloorFailed: failed, ...over });
    return { ...s, mutedAtSession, failed };
  };
  const join = async (s: ReturnType<typeof callDeps>) => {
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    return p;
  };

  it('the Live voice is muted before the session is even requested, and the mute window ending does not lift it', async () => {
    const s = callDeps();
    await join(s);
    expect(s.mutedAtSession).toEqual([true]);
    s.streams[0]!.emit('mute', { ms: 4000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.audioEl.muted).toBe(true);
  });

  it('a floor event for the call keeps it muted; only the floor passing to the screen unmutes it', async () => {
    const s = callDeps();
    await join(s);
    s.streams[0]!.emit('floor', { holder: 'call' });
    expect(s.audioEl.muted).toBe(true);
    s.streams[0]!.emit('floor', { holder: 'web' });
    expect(s.audioEl.muted).toBe(false);
    expect(s.events.map((e) => e.event)).toContain('floor');
  });

  it('a page not opened from a link is not held, and a floor event changes nothing', async () => {
    const s = setup();
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    expect(s.audioEl.muted).toBe(false);
    s.streams[0]!.emit('floor', { holder: 'web' });
    expect(s.audioEl.muted).toBe(false);
  });

  it('a floor event that was replayed first on the stream (a late subscriber) works the same', async () => {
    const s = callDeps();
    await join(s);
    s.streams[0]!.emit('state', { phase: 'CPR', step: 'push', counting: true, version: 3, cprMs: 1000 });
    s.streams[0]!.emit('floor', { holder: 'web' });
    expect(s.audioEl.muted).toBe(false);
  });

  it('if ready is refused the browser closes its connection and stays silent; the call goes on', async () => {
    const s = callDeps();
    s.fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/ready')) return { ok: false, status: 409, json: async () => ({}) } as Response;
      return { ok: true, status: 201, json: async () => ({ sdp: 'ANSWER' }) } as Response;
    });
    await join(s);
    FakePC.last.ontrack!({ track: {}, streams: [{}] });
    await vi.advanceTimersByTimeAsync(10);
    s.audioEl.currentTime = 1;
    await vi.advanceTimersByTimeAsync(300);
    expect(s.failed).toHaveBeenCalledTimes(1);
    expect(FakePC.last.closed).toBe(true);
    expect(s.streams[0]!.closed).toBe(true);
    expect(s.audioEl.muted).toBe(true);
  });

  it('if the floor never comes within 20 s the browser closes its connection and stays silent', async () => {
    const s = callDeps();
    await join(s);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(s.failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.failed).toHaveBeenCalledTimes(1);
    expect(FakePC.last.closed).toBe(true);
    expect(s.audioEl.muted).toBe(true);
  });

  it('once the floor has passed to the screen the timeout does nothing', async () => {
    const s = callDeps();
    await join(s);
    s.streams[0]!.emit('floor', { holder: 'web' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.failed).not.toHaveBeenCalled();
    expect(FakePC.last.closed).toBe(false);
  });
});

describe('connectAgent: telling the server the screen is ready (the handover from a call)', () => {
  const readyCalls = (fetchMock: ReturnType<typeof setup>['fetchMock']) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/ready'));

  /** The media element's clock moves as the Live voice flows. */
  const flow = (audioEl: { currentTime: number }, seconds: number) => {
    audioEl.currentTime += seconds;
  };

  it('posts ready only once the Live audio has really flowed for 300 ms, not when play() merely resolves', async () => {
    const { deps, fetchMock, audioEl } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    FakePC.last.ontrack!({ track: {}, streams: [{}] });
    await vi.advanceTimersByTimeAsync(200);
    expect(audioEl.play).toHaveBeenCalled();
    expect(readyCalls(fetchMock)).toHaveLength(0); // play() resolved, but nothing has flowed
    flow(audioEl, 0.1);
    await vi.advanceTimersByTimeAsync(150);
    expect(readyCalls(fetchMock)).toHaveLength(0); // 100 ms is not enough
    flow(audioEl, 0.25);
    await vi.advanceTimersByTimeAsync(150);
    const calls = readyCalls(fetchMock);
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toBe('/api/agent/inc1/ready');
    expect((calls[0]![1] as RequestInit).method).toBe('POST');
    expect(((calls[0]![1] as RequestInit).headers as Record<string, string>)['x-incident-token']).toBe('tok1');
  });

  it('a media element that plays but never advances never says ready', async () => {
    const { deps, fetchMock } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    FakePC.last.ontrack!({ track: {}, streams: [{}] });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readyCalls(fetchMock)).toHaveLength(0);
  });

  it('or when the first clip has played; and only once', async () => {
    const { deps, fetchMock, audioEl } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.clipEnded('START');
    conn.clipEnded('KEEP_GOING');
    FakePC.last.ontrack!({ track: {}, streams: [{}] });
    await vi.advanceTimersByTimeAsync(5);
    expect(readyCalls(fetchMock)).toHaveLength(1);
    flow(audioEl, 1);
    await vi.advanceTimersByTimeAsync(500);
    expect(readyCalls(fetchMock)).toHaveLength(1);
  });

  it('a blocked Live voice (needs a tap) is not ready yet', async () => {
    const { deps, fetchMock, audioEl } = setup();
    audioEl.play = vi.fn(async () => {
      throw new Error('blocked');
    });
    const blocked = vi.fn();
    (deps as { onAudioBlocked?: () => void }).onAudioBlocked = blocked;
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    FakePC.last.ontrack!({ track: {}, streams: [{}] });
    await vi.advanceTimersByTimeAsync(5);
    expect(blocked).toHaveBeenCalled();
    expect(readyCalls(fetchMock)).toHaveLength(0);
  });
});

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
      // subscribed before the answer is applied, so nothing the server says first is missed
      'stream:/api/agent/inc1/stream',
      'setRemote',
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

  it('a failure after the server created the session tells the server to end it', async () => {
    const { deps, fetchMock } = setup();
    const orig = FakePC.prototype.setRemoteDescription;
    FakePC.prototype.setRemoteDescription = async () => {
      throw new Error('bad answer');
    };
    try {
      const p = connectAgent({ ...deps, cprRunning: true });
      const assertion = expect(p).rejects.toMatchObject({ reason: 'connect_failed' });
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      FakePC.prototype.setRemoteDescription = orig;
    }
    const ends = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/end'));
    expect(ends).toHaveLength(1);
    expect((ends[0]![1] as RequestInit).method).toBe('POST');
    expect(((ends[0]![1] as RequestInit).headers as Record<string, string>)['x-incident-token']).toBe('tok1');
  });

  it('a failure before the session exists (503, 409) sends no end', async () => {
    const { deps, fetchMock } = setup({ status: 503 });
    const p = connectAgent(deps);
    const assertion = expect(p).rejects.toMatchObject({ reason: 'agent_unavailable' });
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/end'))).toHaveLength(0);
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

  it('unmute releases the mute at once (an accepted stop), and a later mute works again', async () => {
    const { deps, streams, audioEl } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    streams[0]!.emit('mute', { ms: 9000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(audioEl.muted).toBe(true);
    streams[0]!.emit('unmute', {});
    expect(audioEl.muted).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(audioEl.muted).toBe(false);
    streams[0]!.emit('mute', { ms: 1000 });
    expect(audioEl.muted).toBe(true);
  });

  it('unmute is passed on to the screen like the other events', async () => {
    const { deps, streams, events } = setup();
    const p = connectAgent(deps);
    await vi.advanceTimersByTimeAsync(20);
    await p;
    streams[0]!.emit('unmute', {});
    expect(events).toEqual([{ event: 'unmute', data: {} }]);
  });

  it('cprRunning is sent with the offer only when asked for (the phone already started the count)', async () => {
    const a = setup();
    const pa = connectAgent({ ...a.deps, cprRunning: true });
    await vi.advanceTimersByTimeAsync(20);
    await pa;
    const [, init] = a.fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/session'))!;
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ lang: 'en', cprRunning: true });
  });

  it('opened is sent with the offer only when asked for (the phone already played the calm opening)', async () => {
    const a = setup();
    const pa = connectAgent({ ...a.deps, opened: true });
    await vi.advanceTimersByTimeAsync(20);
    await pa;
    const [, init] = a.fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/session'))!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toMatchObject({ lang: 'en', opened: true });
    expect(body.cprRunning).toBeUndefined();
    const b = setup();
    const pb = connectAgent(b.deps);
    await vi.advanceTimersByTimeAsync(20);
    await pb;
    const [, init2] = b.fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/session'))!;
    expect(JSON.parse((init2 as RequestInit).body as string).opened).toBeUndefined();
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
      // the first clip that played also tells the server the screen is ready (the handover from a call)
      ['/api/agent/inc1/ready', {}, 'tok1'],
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
    const s = fetchSseStream('/x', { headers: { 'x-incident-token': 't' } }, (e, d) => seen.push([e, d]), undefined, f as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(5);
    expect(seen).toEqual([['state', '{"n":1}']]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen).toEqual([['state', '{"n":1}'], ['state', '{"n":2}']]);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ 'x-incident-token': 't' });
    s.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('stops retrying on 401, 403 and 404 and reports the status', async () => {
    for (const status of [401, 403, 404]) {
      const f = vi.fn(async () => ({ ok: false, status }) as unknown as Response);
      const onFatal = vi.fn();
      fetchSseStream('/x', { headers: {} }, () => undefined, { onFatal }, f as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(f).toHaveBeenCalledTimes(1);
      expect(onFatal).toHaveBeenCalledWith(status);
    }
  });
  it('keeps retrying on a 500, and calls onOpen for each good connection', async () => {
    let n = 0;
    const f = vi.fn(async () => {
      n++;
      if (n === 1) return { ok: false, status: 500 } as unknown as Response;
      return { ok: true, body: sseBody([]) } as unknown as Response;
    });
    const onOpen = vi.fn();
    const s = fetchSseStream('/x', { headers: {} }, () => undefined, { onOpen }, f as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(onOpen).toHaveBeenCalledTimes(1);
    s.close();
  });
});

describe('connectAgent: resilience', () => {
  async function live(over: Parameters<typeof setup>[0] = {}) {
    const x = setup(over);
    const p = connectAgent(x.deps);
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    return { ...x, conn };
  }
  it('the first state of every new stream connection is flagged so a restarted server is accepted', async () => {
    const { events, streams } = await live();
    streams[0]!.hooks!.onOpen!();
    expect(events.at(-1)).toEqual({ event: 'stream_open' });
  });
  it('a stream that is refused (401/403/404) is reported as ended', async () => {
    const { events, streams } = await live();
    streams[0]!.hooks!.onFatal!(404);
    expect(events.at(-1)).toEqual({ event: 'ended', data: { reason: 'stream_404' } });
  });
  it('connection failed or disconnected for more than 5 s is treated as agent down; recovery clears it', async () => {
    const { events } = await live();
    const pc = FakePC.last;
    pc.connectionState = 'disconnected';
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(events.filter((e) => e.event === 'listening')).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(events.at(-1)).toEqual({ event: 'listening', data: { status: 'agent_down' } });
    pc.connectionState = 'connected';
    pc.onconnectionstatechange?.();
    expect(events.at(-1)).toEqual({ event: 'listening', data: { status: 'on' } });
  });
  it('a quick blip under 5 s says nothing', async () => {
    const { events } = await live();
    const pc = FakePC.last;
    pc.connectionState = 'disconnected';
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(3_000);
    pc.connectionState = 'connected';
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.filter((e) => e.event === 'listening')).toEqual([]);
  });
  it('a failed button POST is retried once after 500 ms', async () => {
    const { conn, fetchMock } = await live();
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('a 5xx button POST is retried once, a 4xx is not, a success is not', async () => {
    const { conn, fetchMock } = await live();
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502 } as Response);
    conn.button('crew');
    await vi.advanceTimersByTimeAsync(600);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 } as Response);
    conn.button('crew');
    await vi.advanceTimersByTimeAsync(600);
    expect(fetchMock).toHaveBeenCalledTimes(1); // a final failure is not retried
  });
  it('a button that fails twice reports it, then retries every 2 s up to 5 more times', async () => {
    const x = setup();
    const onButtonFailed = vi.fn();
    const p = connectAgent({ ...x.deps, onButtonFailed });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    x.fetchMock.mockImplementation(async () => {
      throw new Error('offline');
    });
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(600);
    expect(onButtonFailed).toHaveBeenCalledWith('breathing');
    expect(x.fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(x.fetchMock).toHaveBeenCalledTimes(60); // at most 60 attempts
    expect(onButtonFailed).toHaveBeenCalledTimes(1);
  });
  it('an undelivered press is still delivered when the network returns after a long outage', async () => {
    const x = setup();
    const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    let n = 0;
    x.fetchMock.mockImplementation(async () => {
      if (++n <= 20) throw new Error('offline'); // 40 s of outage
      return { ok: true, status: 204 } as Response;
    });
    conn.button('ready');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(x.fetchMock).toHaveBeenCalledTimes(21);
  });
  it('a newer press replaces an undelivered one (the old one stops retrying)', async () => {
    const x = setup();
    const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    x.fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
      if (JSON.parse(init.body as string).action === 'breathing') throw new Error('offline');
      return { ok: true, status: 204 } as Response;
    });
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(3000);
    const before = x.fetchMock.mock.calls.filter(([, i]) => JSON.parse((i as RequestInit).body as string).action === 'breathing').length;
    conn.button('crew');
    await vi.advanceTimersByTimeAsync(60_000);
    const after = x.fetchMock.mock.calls.filter(([, i]) => JSON.parse((i as RequestInit).body as string).action === 'breathing').length;
    expect(after).toBe(before);
  });
  it('close stops the retrying', async () => {
    const x = setup();
    const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    x.fetchMock.mockImplementation(async () => {
      throw new Error('offline');
    });
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(3000);
    const n = x.fetchMock.mock.calls.length;
    conn.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(x.fetchMock.mock.calls.length).toBe(n);
  });
  it('429 with Retry-After is retried after that time (up to 2 s) and counts as sent when it then works', async () => {
    const x = setup();
    const onButtonFailed = vi.fn();
    const p = connectAgent({ ...x.deps, onButtonFailed });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    x.fetchMock.mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => '1' } } as unknown as Response);
    x.fetchMock.mockResolvedValueOnce({ ok: true, status: 204 } as Response);
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(900);
    expect(x.fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(x.fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(x.fetchMock).toHaveBeenCalledTimes(2);
    expect(onButtonFailed).not.toHaveBeenCalled();
  });
  it('Retry-After is capped at 2 s', async () => {
    const x = setup();
    const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    x.fetchMock.mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => '120' } } as unknown as Response);
    conn.button('crew');
    await vi.advanceTimersByTimeAsync(2100);
    expect(x.fetchMock).toHaveBeenCalledTimes(2);
  });
  it('408 and 425 are retried like 5xx; any other 4xx is final: onFail at once, no retry', async () => {
    for (const status of [408, 425]) {
      const x = setup();
      const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
      await vi.advanceTimersByTimeAsync(20);
      const conn = await p;
      x.fetchMock.mockClear();
      x.fetchMock.mockResolvedValueOnce({ ok: false, status } as Response);
      conn.button('breathing');
      await vi.advanceTimersByTimeAsync(700);
      expect(x.fetchMock).toHaveBeenCalledTimes(2);
    }
    const y = setup();
    const onButtonFailed = vi.fn();
    const p = connectAgent({ ...y.deps, onButtonFailed });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    y.fetchMock.mockClear();
    y.fetchMock.mockResolvedValue({ ok: false, status: 400 } as Response);
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onButtonFailed).toHaveBeenCalledWith('breathing');
    expect(y.fetchMock).toHaveBeenCalledTimes(1);
  });
  it('a background retry that succeeds stops the retrying', async () => {
    const x = setup();
    const p = connectAgent({ ...x.deps, onButtonFailed: vi.fn() });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.fetchMock.mockClear();
    let n = 0;
    x.fetchMock.mockImplementation(async () => {
      if (++n <= 3) throw new Error('offline');
      return { ok: true, status: 204 } as Response;
    });
    conn.button('crew');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(x.fetchMock).toHaveBeenCalledTimes(4);
  });
  it('a button that works the first time never reports failure', async () => {
    const x = setup();
    const onButtonFailed = vi.fn();
    const p = connectAgent({ ...x.deps, onButtonFailed });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    conn.button('breathing');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onButtonFailed).not.toHaveBeenCalled();
  });
  it('uses a shared muter when given one, so clips and server mutes have one owner', async () => {
    const x = setup();
    const muter = { muteFor: vi.fn(), setClip: vi.fn(), release: vi.fn(), dispose: vi.fn() };
    const p = connectAgent({ ...x.deps, muter });
    await vi.advanceTimersByTimeAsync(20);
    const conn = await p;
    x.streams[0]!.emit('mute', { ms: 2500 });
    expect(muter.muteFor).toHaveBeenCalledWith(2500);
    conn.close();
    expect(muter.dispose).toHaveBeenCalled();
  });
});

describe('connectAgent: "connected" means the media path is up AND the server says the session is ready (requireConnected)', () => {
  it('does not resolve after the answer is applied; resolves only when the peer connection is connected and a listening:on event arrived', async () => {
    const s = setup();
    let done = false;
    const p = connectAgent({ ...s.deps, requireConnected: true }).then((c) => {
      done = true;
      return c;
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(s.streams).toHaveLength(1);
    expect(done).toBe(false); // answer applied, nothing connected yet
    s.streams[0]!.emit('listening', { status: 'on' });
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(false); // the server is ready, the media path is not
    FakePC.last.connectionState = 'connected';
    FakePC.last.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(true);
    await p;
  });

  it('a peer connection that is connected but a server that never says ready does not resolve either', async () => {
    const s = setup();
    let done = false;
    void connectAgent({ ...s.deps, requireConnected: true }).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(50);
    FakePC.last.connectionState = 'connected';
    FakePC.last.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toBe(false);
  });

  it('gives up after connectedTimeoutMs: throws, ends the server session, releases the microphone', async () => {
    const s = setup();
    const p = connectAgent({ ...s.deps, requireConnected: true, connectedTimeoutMs: 6000 });
    const out = p.then(() => 'ok', (e) => (e as Error).message);
    await vi.advanceTimersByTimeAsync(7000);
    expect(await out).toMatch(/connect_failed/);
    expect(s.fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/end'))).toBe(true);
    expect(s.mic.track.stopped).toBe(true);
  });

  it('without requireConnected (a call link, or main) it resolves as soon as the answer is applied', async () => {
    const s = setup();
    const p = connectAgent(s.deps);
    await vi.advanceTimersByTimeAsync(50);
    await p;
  });

  it('downAfterMs sets how long a dropped media path is tolerated (3 s for the start flow)', async () => {
    const s = setup();
    const p = connectAgent({ ...s.deps, downAfterMs: 3000 });
    await vi.advanceTimersByTimeAsync(50);
    await p;
    FakePC.last.connectionState = 'failed';
    FakePC.last.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(2900);
    expect(s.events.filter((e) => e.event === 'listening')).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.events.at(-1)).toEqual({ event: 'listening', data: { status: 'agent_down' } });
  });
});
