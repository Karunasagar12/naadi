import { describe, expect, it, vi } from 'vitest';
import { actionsFor, createPracticeIncident, fallbackPath, initialView, leashTokenOf, liveRoute, reduceView, screenFor } from '../coach2-live';
import type { AgentStreamEvent } from '../agent-client';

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
  it('live only when the server has an agent and the language is en or hi', () => {
    expect(liveRoute({ agent: true }, 'en', false)).toBe('live');
    expect(liveRoute({ agent: true }, 'hi', false)).toBe('live');
    expect(liveRoute({ agent: true }, 'ta', false)).toBe('fallback');
    expect(liveRoute({ agent: false }, 'en', false)).toBe('fallback');
    expect(liveRoute({}, 'en', false)).toBe('fallback');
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
