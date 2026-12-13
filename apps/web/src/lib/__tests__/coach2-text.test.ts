import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPEECH_AGO_MS, MIN_SPEECH_AGO_MS, TextConnectError, connectTextAgent, sttListener, type ListenerHandlers } from '../coach2-text';
import type { ClientEvent, OpenStream } from '../agent-client';

/** The browser side of the text transport. Nothing here touches a real network or microphone. */

function setup(over: { status?: number; sessionFails?: boolean } = {}) {
  const calls: Array<{ url: string; body: any }> = [];
  const events: ClientEvent[] = [];
  let handlers: ListenerHandlers | null = null;
  const listener = { stop: vi.fn(), reconnect: vi.fn() };
  let streamOn: ((event: string, data: string) => void) | null = null;
  let streamHooks: Parameters<OpenStream>[3];
  const streamHandle = { close: vi.fn() };
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (over.sessionFails && url.endsWith('/text-session')) throw new Error('offline');
    const status = url.endsWith('/text-session') ? (over.status ?? 201) : 204;
    return { ok: status >= 200 && status < 300, status } as Response;
  });
  const deps = {
    incidentId: 'inc 1', token: 'tok', lang: 'ta' as const,
    onEvent: (e: ClientEvent) => void events.push(e),
    fetch: fetchFn as unknown as typeof fetch,
    EventSource: ((_url, _init, on, hooks) => { streamOn = on; streamHooks = hooks; return streamHandle; }) as OpenStream,
    listen: (h: ListenerHandlers) => { handlers = h; return listener; },
    onButtonFailed: vi.fn(),
  };
  return { calls, events, deps, listener, streamHandle, handlers: () => handlers!, stream: () => ({ on: streamOn!, hooks: streamHooks }) };
}

describe('connectTextAgent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts the text session in the chosen language, then opens the stream and starts listening', async () => {
    const t = setup();
    await connectTextAgent(t.deps);
    expect(t.calls[0]).toEqual({ url: '/api/agent/inc%201/text-session', body: { lang: 'ta' } });
    expect(t.handlers()).toBeTruthy();
  });

  it('turns a refusal into a typed failure: 503 unavailable, 409 live, anything else a failed connect, and no listening', async () => {
    for (const [status, reason] of [[503, 'agent_unavailable'], [409, 'session_live'], [500, 'connect_failed'], [400, 'connect_failed']] as const) {
      const t = setup({ status });
      await expect(connectTextAgent(t.deps)).rejects.toMatchObject({ reason });
      expect(t.deps.listen).toBeDefined();
      expect(() => t.handlers()).not.toThrow();
      expect(t.handlers()).toBeNull();
    }
    const off = setup({ sessionFails: true });
    await expect(connectTextAgent(off.deps)).rejects.toBeInstanceOf(TextConnectError);
  });

  it('tells the server the Start tap already began the count (cprRunning), only when it did', async () => {
    const a = setup();
    await connectTextAgent({ ...a.deps, cprRunning: true });
    expect(a.calls[0]!.body).toEqual({ lang: 'ta', cprRunning: true });
    const b = setup();
    await connectTextAgent(b.deps);
    expect(b.calls[0]!.body).toEqual({ lang: 'ta' });
  });

  it('asks the server to end the session it created if setting up listening fails (POST /end)', async () => {
    const t = setup();
    const deps = { ...t.deps, listen: () => { throw new Error('mic'); } };
    await expect(connectTextAgent(deps)).rejects.toMatchObject({ reason: 'connect_failed' });
    expect(t.calls.some((c) => c.url.endsWith('/end'))).toBe(true);
    expect(t.streamHandle.close).toHaveBeenCalled();
  });

  it('does not ask for /end when the session was never created', async () => {
    const t = setup({ status: 503 });
    await expect(connectTextAgent(t.deps)).rejects.toBeInstanceOf(TextConnectError);
    expect(t.calls.some((c) => c.url.endsWith('/end'))).toBe(false);
  });

  it('posts each finished transcript as an utterance with how long ago the caller began', async () => {
    const t = setup();
    await connectTextAgent(t.deps);
    t.handlers().onFinal('  அவர் மூச்சு விடுகிறார்  ', 2100);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.at(-1)).toEqual({ url: '/api/agent/inc%201/utterance', body: { text: 'அவர் மூச்சு விடுகிறார்', agoMs: 2100 } });
  });

  it('never posts a blank transcript, and cuts a long one to what the server takes', async () => {
    const t = setup();
    await connectTextAgent(t.deps);
    t.handlers().onFinal('   ', 1000);
    t.handlers().onFinal('அ'.repeat(900), 1000);
    await vi.advanceTimersByTimeAsync(0);
    const utter = t.calls.filter((c) => c.url.endsWith('/utterance'));
    expect(utter).toHaveLength(1);
    expect(utter[0]!.body.text.length).toBe(500);
  });

  it('reports listening status on the same event channel the screen already reads', async () => {
    const t = setup();
    await connectTextAgent(t.deps);
    t.handlers().onStatus('on');
    t.handlers().onStatus('off');
    expect(t.events).toEqual([{ event: 'listening', data: { status: 'on' } }, { event: 'listening', data: { status: 'off' } }]);
  });

  it('passes the server\'s events on, ignores unknown ones, and says when the stream opens or is refused', async () => {
    const t = setup();
    await connectTextAgent(t.deps);
    const { on, hooks } = t.stream();
    on('state', JSON.stringify({ phase: 'CPR', step: 'push', counting: true, version: 3, cprMs: 0 }));
    on('play', JSON.stringify({ line: 'CONFIRM_BREATHING', lang: 'ta', confirmationId: 4 }));
    on('nonsense', '{}');
    on('state', 'not json');
    hooks?.onOpen?.();
    hooks?.onFatal?.(404);
    expect(t.events.map((e) => e.event)).toEqual(['state', 'play', 'stream_open', 'ended']);
  });

  it('reports a played question and an ended clip to the server', async () => {
    const t = setup();
    const c = await connectTextAgent(t.deps);
    c.played(4);
    c.clipEnded('POSITION');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.slice(-2)).toEqual([
      { url: '/api/agent/inc%201/played', body: { confirmationId: 4 } },
      { url: '/api/agent/inc%201/clip-ended', body: { line: 'POSITION' } },
    ]);
  });

  it('delivers a button press, and tells the screen to act locally if it cannot be delivered', async () => {
    const t = setup();
    const c = await connectTextAgent(t.deps);
    c.button('breathing');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.at(-1)).toEqual({ url: '/api/agent/inc%201/button', body: { action: 'breathing' } });
    expect(t.deps.onButtonFailed).not.toHaveBeenCalled();
    (t.deps.fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => { throw new Error('offline'); });
    c.button('crew');
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.deps.onButtonFailed).toHaveBeenCalledWith('crew');
  });

  it('closing stops listening and the stream, and there is no Live voice to mute', async () => {
    const t = setup();
    const c = await connectTextAgent(t.deps);
    expect(() => c.muteVoice(1000)).not.toThrow();
    c.close();
    expect(t.listener.stop).toHaveBeenCalled();
    expect(t.streamHandle.close).toHaveBeenCalled();
  });
});

describe('sttListener', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function rig(mutedWhile?: () => boolean) {
    let hh: any = null;
    let audio: any = null;
    const client = { start: vi.fn(async () => undefined), stop: vi.fn(), reconnect: vi.fn() };
    let t = 10_000;
    const out: Array<[string, unknown]> = [];
    const h: ListenerHandlers = { onStatus: (s) => out.push(['status', s]), onFinal: (x, ago) => out.push(['final', [x, ago]]) };
    const handle = sttListener({
      ctx: {} as AudioContext, incident: { id: 'i', token: 't' }, lang: 'ta', mutedWhile, now: () => t,
      client: (a, x) => { audio = a; hh = x; return client; },
    })(h);
    return { handle, client, out, hh: () => hh, audio: () => audio, at: (ms: number) => { t = ms; } };
  }

  it('starts the original coach\'s listening client in that language', () => {
    const r = rig();
    expect(r.client.start).toHaveBeenCalled();
  });

  it('maps listening to on and every other status (connecting, denied, unavailable, error) to off', () => {
    const r = rig();
    for (const s of ['connecting', 'listening', 'denied', 'unavailable', 'error', 'off']) r.hh().onStatus(s);
    expect(r.out.map((o) => o[1])).toEqual(['off', 'on', 'off', 'off', 'off', 'off']);
  });

  it('measures how long ago the caller began from the first speech_start, never less than the transcript lag', () => {
    const r = rig();
    r.at(20_000);
    r.hh().onSpeech(true);
    r.hh().onSpeech(true); // a second start in the same utterance does not move it
    r.at(23_000);
    r.hh().onFinal({ text: 'x' });
    r.at(30_000);
    r.hh().onSpeech(true);
    r.at(30_100);
    r.hh().onFinal({ text: 'y' });
    expect(r.out.filter((o) => o[0] === 'final').map((o) => o[1])).toEqual([['x', 3000], ['y', MIN_SPEECH_AGO_MS]]);
  });

  it('with no earlier partial it starts the speech earlier rather than later', () => {
    const r = rig();
    r.hh().onFinal({ text: 'z' });
    expect(r.out.at(-1)).toEqual(['final', ['z', DEFAULT_SPEECH_AGO_MS]]);
  });

  it('the microphone stays open by default; mutedWhile gives the original coach\'s deaf-while-speaking behaviour', async () => {
    const open = rig();
    expect(open.audio().speaking).toBe(false);
    open.handle.stop();
    let on = false;
    const r = rig(() => on);
    const seen: boolean[] = [];
    r.audio().onSpeaking((s: boolean) => seen.push(s));
    expect(r.audio().speaking).toBe(false);
    on = true;
    await vi.advanceTimersByTimeAsync(150);
    expect(r.audio().speaking).toBe(true);
    on = false;
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toEqual([true, false]);
  });

  it('stop ends the client and the poll; reconnect is passed on', () => {
    const r = rig();
    r.handle.reconnect();
    expect(r.client.reconnect).toHaveBeenCalled();
    r.handle.stop();
    expect(r.client.stop).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
