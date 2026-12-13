import { describe, expect, it, vi } from 'vitest';
import { actionsFor, createPracticeIncident, degradedButton, endedAction, fallbackPath, incidentForStart, initialView, joinFromParams, takeJoinFromAddress, leashTokenOf, liveRoute, isTextLang, Outbox, reduceView, playInOrder, whenIdle, runStart, startPolicy, countClock, carryOnStartsCount, dropFallsBack, SingleSource, screenFor, startedView, pressPlan, withTimeout } from '../coach2-live';
import type { AgentConnection, AgentStreamEvent } from '../agent-client';

const st = (step: string, counting = false, version = 1, cprMs = 0): AgentStreamEvent =>
  ({ event: 'state', data: { phase: 'IDLE', step, counting, version, cprMs } }) as AgentStreamEvent;

describe('state events drive the screen', () => {
  it('maps a sequence of states to the right screen ids', () => {
    let v = initialView;
    const seen: string[] = [];
    for (const [i, step] of (['start', 'shout', 'breathing', 'hands', 'push', 'recovery', 'handover'] as const).entries()) {
      v = reduceView(v, st(step, step === 'push', i + 1), 0);
      seen.push(screenFor(v));
    }
    expect(seen).toEqual(['start', 'shout', 'breathing', 'hands', 'push', 'recovery', 'handover']);
  });
  it('counting follows the event, and cprMs is kept with the time it arrived', () => {
    const v = reduceView(initialView, st('push', true, 3, 4200), 1000);
    expect(v).toMatchObject({ counting: true, cprMs: 4200, cprAt: 1000 });
  });
  it('ignores a state older than the one already shown, accepts an equal one (reconnect replay)', () => {
    let v = reduceView(initialView, st('push', true, 5), 0);
    v = reduceView(v, st('hands', false, 4), 1);
    expect(screenFor(v)).toBe('push');
    v = reduceView(v, st('push', true, 5, 9000), 2);
    expect(v.cprMs).toBe(9000);
  });
  it('listening events set the status; ended is remembered', () => {
    let v = reduceView(initialView, { event: 'listening', data: { status: 'off' } }, 0);
    expect(v.listening).toBe('off');
    v = reduceView(v, { event: 'listening', data: { status: 'agent_down' } }, 0);
    expect(v.listening).toBe('agent_down');
    v = reduceView(v, { event: 'ended', data: { reason: 'x' } }, 0);
    expect(v.ended).toBe(true);
  });
});

describe('buttons per step', () => {
  it('stop buttons while CPR can be running or being checked; none at start, recovery, handover', () => {
    expect(actionsFor('start').stops).toBe(false);
    for (const s of ['shout', 'breathing', 'hands', 'push'] as const) expect(actionsFor(s).stops).toBe(true);
    expect(actionsFor('recovery').stops).toBe(false);
    expect(actionsFor('handover').stops).toBe(false);
  });
  it('one primary action where the plan asks for one', () => {
    expect(actionsFor('hands').primary).toEqual({ label: 'handsReady', action: 'ready' });
    expect(actionsFor('recovery').primary).toEqual({ label: 'notBreathing', action: 'not_breathing' });
    expect(actionsFor('handover').primary).toEqual({ label: 'resume', action: 'resume' });
    expect(actionsFor('push').primary).toBeNull();
  });
});

describe('where /coach2 goes', () => {
  it('English and Hindi are live whenever the server has an agent', () => {
    expect(liveRoute({ agent: true }, 'en', false)).toBe('live');
    expect(liveRoute({ agent: true }, 'hi', false)).toBe('live');
    expect(liveRoute({ agent: false }, 'en', false)).toBe('fallback');
    expect(liveRoute({}, 'en', false)).toBe('fallback');
  });
  it('the six other languages are live only with an agent, a listening service (the speech proxy) and the recorded voices; otherwise today\'s coach', () => {
    for (const l of ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const) {
      expect(liveRoute({ agent: true, stt: true, voices: true }, l, false), l).toBe('live');
      expect(liveRoute({ agent: true, stt: false, voices: true }, l, false), l).toBe('fallback');
      expect(liveRoute({ agent: true, stt: true, voices: false }, l, false), l).toBe('fallback');
      expect(liveRoute({ agent: true, stt: true }, l, false), l).toBe('fallback');
      expect(liveRoute({ agent: true }, l, false), l).toBe('fallback');
      expect(liveRoute({ agent: false, stt: true, voices: true }, l, false), l).toBe('fallback');
    }
  });
  it('which languages use the text transport', () => {
    for (const l of ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const) expect(isTextLang(l)).toBe(true);
    for (const l of ['en', 'hi'] as const) expect(isTextLang(l)).toBe(false);
  });
  it('?preview=1 keeps the scripted preview whatever the server says', () => {
    expect(liveRoute({ agent: true }, 'en', true)).toBe('preview');
    expect(liveRoute({ agent: false }, 'ta', true)).toBe('preview');
  });
  it('the fallback is today\'s coach in practice mode', () => {
    expect(fallbackPath('hi')).toBe('/coach?mode=practice&lang=hi');
  });
});

describe('practice incident', () => {
  it('creates a practice incident and returns id, token and the leash token', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'i1', token: 't1', reportUrl: 'https://x.test/r/abcDEF123_-456789012345' }) }) as Response);
    const h = await createPracticeIncident(f as unknown as typeof fetch, 'en');
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ mode: 'practice', lang: 'en' });
    expect(h).toEqual({ id: 'i1', token: 't1', leashToken: 'abcDEF123_-456789012345' });
  });
  it('a failed create rejects', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 500 }) as Response);
    await expect(createPracticeIncident(f as unknown as typeof fetch, 'en')).rejects.toThrow();
  });
  it('leashTokenOf takes the last path segment', () => {
    expect(leashTokenOf('https://a.b/r/tok123')).toBe('tok123');
  });
});

describe('state versions across stream connections', () => {
  it('a LOWER version is accepted as the first event of a new stream connection (server restart)', () => {
    let v = reduceView(initialView, st('push', true, 50), 0);
    v = reduceView(v, { event: 'stream_open' }, 1);
    v = reduceView(v, st('hands', false, 2), 2);
    expect(screenFor(v)).toBe('hands');
    // ...but only the first one: after it, older states are ignored again
    v = reduceView(v, st('push', true, 1), 3);
    expect(screenFor(v)).toBe('hands');
  });
});

describe('an undelivered press has a local effect for every action', () => {
  const at = (step: LiveStep, counting = false) => ({ ...initialView, step, counting });
  type LiveStep = Parameters<typeof actionsFor>[0];
  it('ready starts the local count and shows the push screen', () => {
    expect(degradedButton(at('hands'), 'ready')).toMatchObject({ step: 'push', counting: true });
  });
  it('not_breathing shows the hands screen (not counting)', () => {
    expect(degradedButton(at('recovery'), 'not_breathing')).toMatchObject({ step: 'hands', counting: false });
  });
  it('resume shows the push screen with the count', () => {
    expect(degradedButton(at('handover'), 'resume')).toMatchObject({ step: 'push', counting: true });
  });
  it('reset returns to Start', () => {
    expect(degradedButton(at('push', true), 'reset')).toMatchObject({ step: 'start', counting: false });
  });
  it('breathing and crew still stop the count', () => {
    expect(degradedButton(at('push', true), 'breathing')).toMatchObject({ step: 'recovery', counting: false });
    expect(degradedButton(at('push', true), 'crew')).toMatchObject({ step: 'handover', counting: false });
  });
  it('when a later state event arrives from the server, the server wins', () => {
    const local = degradedButton(at('hands'), 'ready');
    const after = reduceView(local, st('hands', false, 1), 5);
    expect(after).toMatchObject({ step: 'hands', counting: false });
  });
});

describe('ended', () => {
  it('before compressions started: fall back to today\'s coach', () => {
    expect(endedAction({ ...initialView, step: 'shout' })).toBe('fallback');
    expect(endedAction({ ...initialView, step: 'hands' })).toBe('fallback');
  });
  it('while compressions run or after they have: stay, with the local count and the buttons', () => {
    expect(endedAction({ ...initialView, step: 'push', counting: true })).toBe('stay');
    expect(endedAction({ ...initialView, step: 'push' })).toBe('stay');
    expect(endedAction({ ...initialView, step: 'recovery' })).toBe('stay');
  });
  it('at the handover nothing changes', () => {
    expect(endedAction({ ...initialView, step: 'handover' })).toBe('stay');
  });
  it('with the session gone, the stop buttons stop the local count (a button always can)', () => {
    const running = { ...initialView, step: 'push' as const, counting: true, ended: true };
    expect(degradedButton(running, 'breathing')).toMatchObject({ counting: false, step: 'recovery' });
    expect(degradedButton(running, 'crew')).toMatchObject({ counting: false, step: 'handover' });
    expect(degradedButton(running, 'ready')).toMatchObject({ counting: true, step: 'push' });
  });
});

function fakeConn(): AgentConnection & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    played: (...a) => calls.push(['played', ...a]),
    clipEnded: (...a) => calls.push(['clipEnded', ...a]),
    button: (...a) => calls.push(['button', ...a]),
    muteVoice: () => undefined,
    close: () => calls.push(['close']),
  };
}

describe('Outbox (calls made before the connection exists)', () => {
  it('queues played and clipEnded, then sends them in order once connected', () => {
    const o = new Outbox();
    o.clipEnded('POSITION');
    o.played(3);
    const c = fakeConn();
    o.attach(c);
    expect(c.calls).toEqual([['clipEnded', 'POSITION'], ['played', 3]]);
    o.button('breathing');
    expect(c.calls.at(-1)).toEqual(['button', 'breathing']);
  });
});

describe('runStart (the live coach start and its fallback)', () => {
  const inc = { id: 'i', token: 't', leashToken: 'l' };
  const stream = () => ({ getTracks: () => [track] }) as unknown as MediaStream;
  const track = { stopped: false, stop() { this.stopped = true; } };
  const base = () => ({
    mic: Promise.resolve(stream()),
    createIncident: vi.fn(async () => inc),
    connect: vi.fn(async () => fakeConn()),
    isDisposed: () => false,
    onConnected: vi.fn(),
    onFallback: vi.fn(),
  });
  it('connects and reports the connection', async () => {
    const d = base();
    await runStart(d);
    expect(d.onConnected).toHaveBeenCalledTimes(1);
    expect(d.onFallback).not.toHaveBeenCalled();
  });
  it('a rejected connection falls back and releases the mic', async () => {
    track.stopped = false;
    const d = { ...base(), connect: vi.fn(async () => { throw new Error('agent_unavailable'); }) };
    await runStart(d);
    expect(d.onFallback).toHaveBeenCalledTimes(1);
    expect(track.stopped).toBe(true);
  });
  it('a failed incident create falls back too', async () => {
    const d = { ...base(), createIncident: vi.fn(async () => { throw new Error('500'); }) };
    await runStart(d);
    expect(d.onFallback).toHaveBeenCalledTimes(1);
  });
  it('unmounted before connect resolves: the connection is closed, nothing else happens', async () => {
    const conn = fakeConn();
    let release!: (c: AgentConnection) => void;
    const d = { ...base(), connect: () => new Promise<AgentConnection>((r) => { release = r; }), isDisposed: () => true };
    const p = runStart(d);
    await Promise.resolve();
    await Promise.resolve();
    release(conn);
    await p;
    expect(conn.calls).toEqual([['close']]);
    expect(d.onConnected).not.toHaveBeenCalled();
    expect(d.onFallback).not.toHaveBeenCalled();
  });
});

describe('withTimeout', () => {
  it('resolves with the value, or with the fallback after the time', async () => {
    vi.useFakeTimers();
    expect(await withTimeout(Promise.resolve(1), 4000, 0)).toBe(1);
    const p = withTimeout(new Promise<number>(() => undefined), 4000, 0);
    await vi.advanceTimersByTimeAsync(4001);
    expect(await p).toBe(0);
    vi.useRealTimers();
  });
});

describe('the local fallback view (Live did not connect): the count and the recorded first instruction', () => {
  it('startedView: the push screen with the count running from the tap, marked as local', () => {
    const v = startedView(initialView, 5000);
    expect(v).toMatchObject({ step: 'push', counting: true, cprMs: 0, cprAt: 5000, localStart: true });
  });
  it('the server\'s first states while it is still at the opening do not take the count away', () => {
    let v = startedView(initialView, 0);
    v = reduceView(v, st('start', false, 1), 10);
    expect(v).toMatchObject({ step: 'push', counting: true });
    v = reduceView(v, st('shout', false, 2), 20);
    expect(v).toMatchObject({ step: 'push', counting: true });
  });
  it('the first state that counts replaces the local one: the server\'s clock from then on', () => {
    let v = startedView(initialView, 0);
    v = reduceView(v, st('push', true, 3, 1200), 2000);
    expect(v).toMatchObject({ step: 'push', counting: true, cprMs: 1200, cprAt: 2000, localStart: false });
    // and from then on a state that stops the count is believed
    v = reduceView(v, st('recovery', false, 4), 3000);
    expect(v).toMatchObject({ step: 'recovery', counting: false });
  });
  it('a stop shown by the server (recovery, handover) is never ignored, even before a counting state', () => {
    let v = startedView(initialView, 0);
    v = reduceView(v, st('recovery', false, 7), 100);
    expect(v).toMatchObject({ step: 'recovery', counting: false, localStart: false });
  });
  it('the local count has the same stay-on-screen rule as a server count if the session ends', () => {
    const v = reduceView(startedView(initialView, 0), { event: 'ended', data: { reason: 'x' } }, 1);
    expect(endedAction(v)).toBe('stay');
  });
  it('a button before the server is there acts on the local count', () => {
    const v = degradedButton(startedView(initialView, 0), 'breathing');
    expect(v).toMatchObject({ counting: false, step: 'recovery' });
  });
  it('without a local start nothing changes', () => {
    expect(initialView.localStart).toBe(false);
    const v = reduceView(initialView, st('shout', false, 1), 0);
    expect(v).toMatchObject({ step: 'shout', counting: false });
  });
});

describe('runStart: a connection that fails leaves the caller on /coach2 with the local coach', () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  const mk = () => ({
    mic: Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream),
    createIncident: vi.fn(async () => ({ id: 'i', token: 't', leashToken: 'l' })),
    connect: vi.fn(async (): Promise<AgentConnection> => { throw new Error('agent_unavailable'); }),
    isDisposed: () => false,
    onConnected: vi.fn(),
    onFallback: vi.fn(),
    onCarryOn: vi.fn(),
  });
  it('if the agent never connects the screen carries on locally: no navigation away, the mic is released', async () => {
    track.stopped = false;
    const d = { ...mk(), carryOn: () => true };
    await runStart(d);
    expect(d.onCarryOn).toHaveBeenCalledTimes(1);
    expect(d.onFallback).not.toHaveBeenCalled();
    expect(track.stopped).toBe(true);
  });
  it('a failed incident does the same', async () => {
    const d = { ...mk(), createIncident: vi.fn(async () => { throw new Error('net'); }), carryOn: () => true };
    await runStart(d);
    expect(d.onCarryOn).toHaveBeenCalledTimes(1);
    expect(d.onFallback).not.toHaveBeenCalled();
  });
  it('from a call link (no carry-on) the old fallback is used', async () => {
    const d = { ...mk(), carryOn: () => false };
    await runStart(d);
    expect(d.onFallback).toHaveBeenCalledTimes(1);
    expect(d.onCarryOn).not.toHaveBeenCalled();
  });
});


describe('the address the link opens: /coach2#i=<id>&t=<token>&lang=<lang> (E)', () => {
  const take = (hash: string, state: unknown = null) => {
    const replaced: Array<{ state: unknown; url: string }> = [];
    const r = takeJoinFromAddress({ hash, pathname: '/coach2', search: '', state, replace: (s, url) => void replaced.push({ state: s, url }) });
    return { r, replaced };
  };
  it('reads the incident and the language from the fragment, and removes the fragment from the address bar', () => {
    const { r, replaced } = take('#i=abc123&t=tok_en-1&lang=hi');
    expect(r).toEqual({ join: { id: 'abc123', token: 'tok_en-1' }, lang: 'hi' });
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.url).toBe('/coach2');
    expect(JSON.stringify(replaced[0]!.url)).not.toContain('tok_en-1');
  });
  it('keeps the join in this history entry, so a reload does not start a second coach', () => {
    const { replaced } = take('#i=abc123&t=tok&lang=en');
    const again = take('', replaced[0]!.state);
    expect(again.r.join).toEqual({ id: 'abc123', token: 'tok' });
    expect(again.r.lang).toBe('en');
  });
  it('a plain /coach2, or a fragment that is not ours, is no join and changes nothing', () => {
    for (const h of ['', '#', '#section', '#i=../x&t=y', '#i=abc']) {
      const { r, replaced } = take(h);
      expect(r.join).toBeNull();
      expect(replaced).toHaveLength(0);
    }
  });
  it('the query string is not a place for the token any more', () => {
    expect(joinFromParams(new URLSearchParams('i=abc123&t=tok'))).toEqual({ id: 'abc123', token: 'tok' }); // parser is shared; the page only reads the fragment
    const { r } = take('');
    expect(r.join).toBeNull();
  });
});

describe('the link from the phone line: the parts of its address', () => {
  const q = (s: string) => new URLSearchParams(s);

  it('reads an incident id and token from the link', () => {
    expect(joinFromParams(q('i=abc123&t=tok_en-1&lang=hi'))).toEqual({ id: 'abc123', token: 'tok_en-1' });
  });
  it('a plain /coach2, or half a link, or odd characters, is not a join', () => {
    expect(joinFromParams(q(''))).toBeNull();
    expect(joinFromParams(q('lang=hi'))).toBeNull();
    expect(joinFromParams(q('i=abc123'))).toBeNull();
    expect(joinFromParams(q('t=abc123'))).toBeNull();
    expect(joinFromParams(q('i=../../etc&t=x'))).toBeNull();
    expect(joinFromParams(q('i=a b&t=ok'))).toBeNull();
    expect(joinFromParams(q(`i=${'a'.repeat(200)}&t=ok`))).toBeNull();
  });

  const res = (status: number, body?: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body, body: { cancel: async () => undefined } }) as unknown as Response;

  it('joins the incident the link names: no new incident is created', async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => res(200));
    const inc = await incidentForStart(f as unknown as typeof fetch, 'en', { id: 'abc123', token: 'tok1' });
    expect(inc).toMatchObject({ id: 'abc123', token: 'tok1' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe('/api/agent/abc123/stream');
    expect((f.mock.calls[0]![1] as RequestInit).headers).toEqual({ 'x-incident-token': 'tok1' });
    expect(f.mock.calls.some((c) => String(c[0]).includes('/api/incidents'))).toBe(false);
  });
  it('an incident that is gone (404 or 410) behaves as a fresh /coach2: a new practice incident', async () => {
    for (const status of [404, 410]) {
      const f = vi.fn(async (u: string) => (u.startsWith('/api/agent/') ? res(status) : res(201, { id: 'new1', token: 'tN', reportUrl: 'https://x/r/rep9' })));
      const inc = await incidentForStart(f as unknown as typeof fetch, 'hi', { id: 'abc123', token: 'tok1' });
      expect(inc).toEqual({ id: 'new1', token: 'tN', leashToken: 'rep9' });
    }
  });

  it('any other failure never starts a second coach: it retries every 2 s, saying so once, until the server answers', async () => {
    const answers: Array<number | 'offline'> = [500, 'offline', 429, 401, 503, 200];
    const f = vi.fn(async (u: string, _i?: RequestInit) => {
      if (u.startsWith('/api/incidents')) throw new Error('an incident must not be created');
      const a = answers.shift()!;
      if (a === 'offline') throw new Error('offline');
      return res(a);
    });
    const sleeps: number[] = [];
    const waiting = vi.fn();
    const inc = await incidentForStart(f as unknown as typeof fetch, 'en', { id: 'abc123', token: 'tok1' }, { sleep: async (ms) => void sleeps.push(ms), onWaiting: waiting });
    expect(inc).toMatchObject({ id: 'abc123', token: 'tok1' });
    expect(sleeps).toEqual([2000, 2000, 2000, 2000, 2000]);
    expect(waiting).toHaveBeenCalledTimes(1);
    expect(f.mock.calls.some((c) => String(c[0]).startsWith('/api/incidents'))).toBe(false);
  });

  it('the incident turning out gone while retrying (404 after a failure) behaves as a fresh /coach2', async () => {
    const answers = [500, 404];
    const f = vi.fn(async (u: string) => (u.startsWith('/api/agent/') ? res(answers.shift()!) : res(201, { id: 'n9', token: 't', reportUrl: 'https://x/r/r9' })));
    const inc = await incidentForStart(f as unknown as typeof fetch, 'en', { id: 'abc123', token: 'tok1' }, { sleep: async () => undefined });
    expect(inc.id).toBe('n9');
  });

  it('stops retrying, creating nothing, when the screen goes away', async () => {
    let gone = false;
    const f = vi.fn(async (u: string) => {
      if (u.startsWith('/api/incidents')) throw new Error('must not create');
      return res(500);
    });
    const p = incidentForStart(f as unknown as typeof fetch, 'en', { id: 'abc123', token: 'tok1' }, { sleep: async () => void (gone = true), stopped: () => gone });
    await expect(p).rejects.toThrow();
    expect(f.mock.calls.some((c) => String(c[0]).startsWith('/api/incidents'))).toBe(false);
  });

  it('without a link it just creates a practice incident, as before', async () => {
    const f = vi.fn(async () => res(201, { id: 'n3', token: 't', reportUrl: 'https://x/r/rep7' }));
    expect((await incidentForStart(f as unknown as typeof fetch, 'en', null)).id).toBe('n3');
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('a button press always takes effect', () => {
  it('with no connected session it acts on the local count at once and is also kept for the server', () => {
    expect(pressPlan({ ended: false }, false)).toEqual({ local: true, send: true });
  });
  it('with a connected session only the server acts (its state wins)', () => {
    expect(pressPlan({ ended: false }, true)).toEqual({ local: false, send: true });
  });
  it('after the session ended it acts locally and is not sent', () => {
    expect(pressPlan({ ended: true }, false)).toEqual({ local: true, send: false });
    expect(pressPlan({ ended: true }, true)).toEqual({ local: true, send: false });
  });
  it('the local effect of a stop press while the connection is pending stops the local count', () => {
    const v = degradedButton(startedView(initialView, 0), 'crew');
    expect(v).toMatchObject({ counting: false, step: 'handover' });
  });
});

describe('runStart: Live must connect within 4 s', () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  const mk = (connect: () => Promise<AgentConnection>) => ({
    mic: Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream),
    createIncident: vi.fn(async () => ({ id: 'i', token: 't', leashToken: 'l' })),
    connect: vi.fn(connect),
    isDisposed: () => false,
    onConnected: vi.fn(),
    onFallback: vi.fn(),
    onCarryOn: vi.fn(),
    onLate: vi.fn(),
    carryOn: () => true,
    connectTimeoutMs: 4000,
  });
  it('a connection that takes longer: the local coach carries on at 4 s; the late connection is handed over to be ended, never used', async () => {
    vi.useFakeTimers();
    let release: (c: AgentConnection) => void = () => undefined;
    const d = mk(() => new Promise<AgentConnection>((r) => { release = r; }));
    const done = runStart(d);
    await vi.advanceTimersByTimeAsync(3900);
    expect(d.onCarryOn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(d.onCarryOn).toHaveBeenCalledTimes(1);
    expect(d.onFallback).not.toHaveBeenCalled();
    const conn = fakeConn();
    release(conn);
    await vi.advanceTimersByTimeAsync(10);
    expect(d.onLate).toHaveBeenCalledWith(conn, { id: 'i', token: 't', leashToken: 'l' });
    expect(d.onConnected).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('a connection inside 4 s is used and nothing falls back', async () => {
    vi.useFakeTimers();
    const d = mk(async () => fakeConn());
    await runStart(d);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.onConnected).toHaveBeenCalledTimes(1);
    expect(d.onCarryOn).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('the 4 s are counted from the microphone being ready: a permission prompt is not a failure', async () => {
    vi.useFakeTimers();
    let grant: () => void = () => undefined;
    const d = { ...mk(async () => { await new Promise((r) => setTimeout(r, 500)); return fakeConn(); }), mic: new Promise<MediaStream>((r) => { grant = () => r({ getTracks: () => [track] } as unknown as MediaStream); }) };
    const done = runStart(d);
    await vi.advanceTimersByTimeAsync(9000);
    expect(d.onCarryOn).not.toHaveBeenCalled();
    grant();
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(d.onConnected).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('but never for ever: 15 s from the tap', async () => {
    vi.useFakeTimers();
    const d = { ...mk(() => new Promise<AgentConnection>(() => undefined)), mic: new Promise<MediaStream>(() => undefined) };
    const done = runStart(d);
    await vi.advanceTimersByTimeAsync(15_100);
    await done;
    expect(d.onCarryOn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('playInOrder', () => {
  it('plays the next line only when the one before has ended', async () => {
    const log: string[] = [];
    let busy = 0;
    const player = {
      get playing() { return busy > 0; },
      play: async (ev: { line: string }) => { log.push(ev.line); busy = 3; },
    };
    const sleep = async () => { if (busy > 0) busy--; };
    await playInOrder(player as never, 'en', ['REASSURE', 'START'], { sleep });
    expect(log).toEqual(['REASSURE', 'START']);
  });
  it('stops when the screen is gone', async () => {
    const log: string[] = [];
    await playInOrder({ playing: false, play: async (ev) => void log.push(ev.line) }, 'en', ['REASSURE', 'START'], { sleep: async () => undefined, stopped: () => log.length >= 1 });
    expect(log).toEqual(['REASSURE']);
  });
});

describe('whenIdle', () => {
  it('waits while a clip plays, then lets the next one start', async () => {
    let n = 3;
    const p = { get playing() { return n > 0; } };
    await whenIdle(p, () => false, { sleep: async () => void n-- });
    expect(n).toBe(0);
  });
  it('gives up after the cap and when the screen is gone', async () => {
    const p = { playing: true };
    await whenIdle(p, () => false, { sleep: async () => undefined, capMs: 300 });
    await whenIdle(p, () => true, { sleep: async () => undefined });
    await whenIdle(null);
  });
});

describe('what the Start tap does on each kind of page (startPolicy)', () => {
  it('English and Hindi on a plain /coach2: opening at the tap, 4 s limit, no count at the tap', () => {
    expect(startPolicy({ text: false, join: false })).toEqual({ liveLimit: true, openingAtTap: true, countAtTap: false });
  });
  it('a page opened from the phone line\'s link: no 4 s fallback, no opening, no count at the tap (as on main)', () => {
    expect(startPolicy({ text: false, join: true })).toEqual({ liveLimit: false, openingAtTap: false, countAtTap: false });
    expect(startPolicy({ text: true, join: true })).toEqual({ liveLimit: false, openingAtTap: false, countAtTap: false });
  });
  it('the six text languages: count at the tap as on main, no Live limit', () => {
    expect(startPolicy({ text: true, join: false })).toEqual({ liveLimit: false, openingAtTap: false, countAtTap: true });
  });
  it('on a call link a connection that never arrives is not turned into a local count by runStart (no connectTimeoutMs is passed)', async () => {
    vi.useFakeTimers();
    const onFallback = vi.fn();
    const onCarryOn = vi.fn();
    const limit = startPolicy({ text: false, join: true }).liveLimit;
    const p = runStart({
      mic: Promise.resolve({ getTracks: () => [] } as unknown as MediaStream),
      createIncident: async () => ({ id: 'i', token: 't', leashToken: '' }),
      connect: () => new Promise<AgentConnection>(() => undefined),
      isDisposed: () => false,
      onConnected: vi.fn(),
      onFallback,
      onCarryOn,
      carryOn: () => false,
      connectTimeoutMs: limit ? 4000 : undefined,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onFallback).not.toHaveBeenCalled();
    expect(onCarryOn).not.toHaveBeenCalled();
    void p;
    vi.useRealTimers();
  });
});

describe('the count clock: the text languages are exactly as on main', () => {
  it('only English and Hindi count without rests', () => {
    expect(countClock('en')).toEqual({ continuous: true });
    expect(countClock('hi')).toEqual({ continuous: true });
    for (const l of ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const) expect(countClock(l)).toEqual({ continuous: false });
  });
});

describe('a stop button is final (carryOnStartsCount)', () => {
  const pre = { ...initialView };
  it('with nothing pressed the fallback starts the local count', () => {
    expect(carryOnStartsCount(pre, false, false)).toBe(true);
  });
  it('after "they\'re breathing" or the crew button the fallback must not start a count', () => {
    const after = degradedButton(pre, 'breathing');
    expect(after).toMatchObject({ step: 'recovery', counting: false });
    expect(carryOnStartsCount(after, true, false)).toBe(false);
    expect(carryOnStartsCount(degradedButton(pre, 'crew'), false, false)).toBe(false); // even if the flag were lost, the screen is past the opening
  });
  it('not when the count already runs, the session ended, or on a call link', () => {
    expect(carryOnStartsCount({ ...pre, counting: true, step: 'push' }, false, false)).toBe(false);
    expect(carryOnStartsCount({ ...pre, ended: true }, false, false)).toBe(false);
    expect(carryOnStartsCount(pre, false, true)).toBe(false);
  });
});

describe('the media path dropping before compressions falls back (dropFallsBack)', () => {
  it('only on a page with the 4 s limit, before compressions, with no stop pressed', () => {
    expect(dropFallsBack(initialView, true, false)).toBe(true);
    expect(dropFallsBack(initialView, false, false)).toBe(false); // call link / text language
    expect(dropFallsBack({ ...initialView, counting: true, step: 'push' }, true, false)).toBe(false);
    expect(dropFallsBack(initialView, true, true)).toBe(false);
  });
});

describe('one source of state (SingleSource)', () => {
  it('after the fallback has started the local count, a late Live event is not applied and a second takeover does nothing', () => {
    const src = new SingleSource();
    let v = startedView(initialView, 0);
    const apply = (e: AgentStreamEvent) => {
      if (src.accepts()) v = reduceView(v, e, 10);
    };
    apply(st('shout', false, 1)); // before the takeover Live is believed (localStart keeps the count; here the view was local already)
    expect(src.takeOver()).toBe(true);
    expect(src.takeOver()).toBe(false);
    const before = v;
    apply(st('start', false, 9)); // a late counting:false
    apply({ event: 'ended', data: { reason: 'x' } } as AgentStreamEvent);
    expect(v).toEqual(before);
    expect(src.tookOver).toBe(true);
  });
});
