import { describe, expect, it } from 'vitest';
import { applies, initialMachine, reduceStart, type StartEffect, type StartEvent, type StartMachine } from '../coach2-mode';

/** Runs events from a fresh tap (attempt 1); returns the machine and every effect in order. */
function run(events: StartEvent[], from?: StartMachine) {
  let s = from ?? reduceStart(initialMachine(), { t: 'tap' }).state;
  const effects: StartEffect[] = [];
  for (const e of events) {
    const r = reduceStart(s, e);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects };
}
const A = 1;
const up: StartEvent[] = [{ t: 'pc', id: A, state: 'connected' }, { t: 'listening', id: A, status: 'on' }, { t: 'playing', id: A }, { t: 'resolved', id: A }];

describe('connecting -> live needs all four, right now', () => {
  it.each([
    ['everything', up, 'live', ['goLive']],
    ['all four in another order', [up[3]!, up[2]!, up[1]!, up[0]!], 'live', ['goLive']],
    ['no peer connection', [up[1]!, up[2]!, up[3]!], 'connecting', []],
    ['server never said listening-on', [up[0]!, up[2]!, up[3]!], 'connecting', []],
    ['audio never started (blocked or silent)', [up[0]!, up[1]!, up[3]!], 'connecting', []],
    ['the connection object has not arrived', [up[0]!, up[1]!, up[2]!], 'connecting', []],
    ['connected once, then failed (not connected now)', [up[0]!, { t: 'pc', id: A, state: 'failed' }, up[1]!, up[2]!, up[3]!], 'connecting', []],
    ['connected once, then disconnected, then back', [up[0]!, { t: 'pc', id: A, state: 'disconnected' }, { t: 'pc', id: A, state: 'connected' }, up[1]!, up[2]!, up[3]!], 'live', ['goLive']],
    ['listening off is not listening-on', [up[0]!, { t: 'listening', id: A, status: 'off' }, up[2]!, up[3]!], 'connecting', []],
  ] as const)('%s', (_n, evs, mode, fx) => {
    const r = run([...evs]);
    expect(r.s.mode).toBe(mode);
    expect(r.effects).toEqual(fx);
  });
});

describe('connecting -> local, and local is final', () => {
  it.each([
    ['the 4 s timeout', { t: 'timeout', id: A } as StartEvent],
    ['agent_down', { t: 'listening', id: A, status: 'agent_down' } as StartEvent],
    ['a connect error', { t: 'error', id: A } as StartEvent],
    ['blocked playback', { t: 'blocked', id: A } as StartEvent],
  ])('%s starts the local fallback once', (_n, ev) => {
    const r = run([ev]);
    expect(r.s.mode).toBe('local');
    expect(r.effects).toEqual(['goLocal']);
  });
  it('a connection that completes after local is closed at once and its session ended; nothing is attached', () => {
    const r = run([{ t: 'timeout', id: A }, ...up]);
    expect(r.s.mode).toBe('local');
    expect(r.effects).toEqual(['goLocal', 'closeAndEnd']);
    expect(applies(r.s, A)).toBe(false);
  });
  it('a second timeout or error after local does nothing more', () => {
    const r = run([{ t: 'timeout', id: A }, { t: 'timeout', id: A }, { t: 'error', id: A }]);
    expect(r.effects).toEqual(['goLocal']);
  });
  it('a connection that had already arrived when the timeout fires is ended too', () => {
    const r = run([{ t: 'resolved', id: A }, { t: 'timeout', id: A }]);
    expect(r.effects).toEqual(['goLocal', 'closeAndEnd']);
  });
});

describe('live -> local before compressions, not after', () => {
  const live = () => run(up).s;
  it('the agent going down before compressions falls back and ends the session', () => {
    const r = run([{ t: 'listening', id: A, status: 'agent_down' }], live());
    expect(r.s.mode).toBe('local');
    expect(r.effects).toEqual(['goLocal', 'closeAndEnd']);
  });
  it('after compressions started the screen carries on in live', () => {
    const r = run([{ t: 'counting', id: A, counting: true }, { t: 'listening', id: A, status: 'agent_down' }], live());
    expect(r.s.mode).toBe('live');
    expect(r.effects).toEqual([]);
  });
});

describe('a stop button ends it for good', () => {
  it.each(['connecting', 'live', 'local'] as const)('from %s to ended; only a new tap leaves ended', (from) => {
    const base = from === 'live' ? run(up).s : from === 'local' ? run([{ t: 'timeout', id: A }]).s : run([]).s;
    const r = run([{ t: 'stop' }, { t: 'timeout', id: A }, { t: 'error', id: A }, { t: 'counting', id: A, counting: true }], base);
    expect(r.s.mode).toBe('ended');
    expect(r.s.endedFrom).toBe(from);
    const again = reduceStart(r.s, { t: 'tap' });
    expect(again.state.mode).toBe('connecting');
    expect(again.state.attempt).toBe(2);
  });
  it('ended from connecting or local: server events are never applied; ended from live: the delivered press makes the server the truth', () => {
    expect(applies(run([{ t: 'stop' }]).s, A)).toBe(false);
    expect(applies(run([{ t: 'timeout', id: A }, { t: 'stop' }]).s, A)).toBe(false);
    expect(applies(run([{ t: 'stop' }], run(up).s).s, A)).toBe(true);
  });
  it('a connection that arrives after the stop is closed and ended', () => {
    const r = run([{ t: 'stop' }, ...up]);
    expect(r.s.mode).toBe('ended');
    expect(r.effects).toEqual(['closeAndEnd']);
  });
});

describe('events are applied only in live and only from the current attempt', () => {
  it('connecting: not applied; live: applied; a stale attempt: never', () => {
    expect(applies(run([]).s, A)).toBe(false);
    const live = run(up).s;
    expect(applies(live, A)).toBe(true);
    expect(applies(live, A + 1)).toBe(false);
    expect(applies(live, 0)).toBe(false);
  });
  it('a new tap makes the old attempt stale: its late connection is closed, its events dropped', () => {
    const second = reduceStart(run([{ t: 'timeout', id: A }]).s, { t: 'tap' }).state;
    expect(second.attempt).toBe(2);
    expect(reduceStart(second, { t: 'resolved', id: A }).effects).toEqual(['closeAndEnd']);
    expect(reduceStart(second, { t: 'listening', id: A, status: 'on' }).state).toEqual(second);
  });
});

describe('the three Codex sequences', () => {
  it('agent_down fires while connectAgent is pending, then the connection completes before the timeout: it is closed, not attached, no Live audio over the local count', () => {
    const r = run([{ t: 'pc', id: A, state: 'connected' }, { t: 'listening', id: A, status: 'agent_down' }, { t: 'listening', id: A, status: 'on' }, { t: 'playing', id: A }, { t: 'resolved', id: A }, { t: 'timeout', id: A }]);
    expect(r.s.mode).toBe('local');
    expect(r.effects).toEqual(['goLocal', 'closeAndEnd']);
    expect(r.effects).not.toContain('goLive');
    expect(applies(r.s, A)).toBe(false);
  });
  it('stop pressed before the connection completes, applied locally, then a later server state says counting: it is ignored', () => {
    const r = run([{ t: 'stop' }, ...up, { t: 'counting', id: A, counting: true }]);
    expect(r.s.mode).toBe('ended');
    expect(r.effects).toEqual(['closeAndEnd']);
    expect(applies(r.s, A)).toBe(false);
  });
  it('the connection times out after the press, and the fallback must not restart the count', () => {
    const r = run([{ t: 'stop' }, { t: 'timeout', id: A }]);
    expect(r.effects).not.toContain('goLocal');
    expect(r.s.mode).toBe('ended');
  });
});
