import { describe, expect, it } from 'vitest';
import type { ReplyEvidence } from '../src/index.js';
import { applyTool, initialAgentState, noteCallerSpoke, notePlayed, initialState, step } from '../src/index.js';

const started = () => {
  const s = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
  return initialAgentState(s); // phase ASK_RESPONSIVE
};

describe('agent gate: non-stop tools', () => {
  it('start_compressions goes straight from the first question to CPR', () => {
    const a = started();
    const r = applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version });
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach.phase).toBe('CPR');
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.state.version).toBe(a.version + 1);
  });

  it('refuses a stale call and leaves state untouched', () => {
    const a = noteCallerSpoke(started());
    const r = applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version - 1 });
    expect(r.outcome).toEqual({ accepted: false, reason: 'stale' });
    expect(r.state.coach).toEqual(a.coach);
    expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'start_compressions', accepted: false, reason: 'stale' });
  });

  it('refuses a tool in the wrong phase', () => {
    const a = started();
    const r = applyTool(a, { tool: 'restart_cpr' }, { now: 1000, version: a.version });
    expect(r.outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
  });

  it('refuses an unknown tool and a malformed one, and logs both', () => {
    const a = started();
    const r1 = applyTool(a, { tool: 'give_drugs' } as never, { now: 1, version: a.version });
    expect(r1.outcome.reason).toBe('unknown_tool');
    const r2 = applyTool(r1.state, { tool: 'report_breathing' } as never, { now: 2, version: r1.state.version });
    expect(r2.outcome.reason).toBe('bad_arguments');
    expect(r2.state.ledger).toHaveLength(2);
  });

  it('records facts without changing the phase', () => {
    const a = started();
    const r = applyTool(a, { tool: 'record', fact: 'caller is alone' }, { now: 5, version: a.version });
    expect(r.state.facts).toEqual(['caller is alone']);
    expect(r.state.coach.phase).toBe('ASK_RESPONSIVE');
  });

  it('restart_cpr from RECOVERY returns to positioning', () => {
    // reach RECOVERY through buttons, which bypass the gate
    let c = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
    for (const ev of [
      { type: 'INTENT', intent: 'NO', source: 'button', now: 1 },
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'button', now: 2 },
      { type: 'READY', now: 3 },
      { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 4 },
      { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 5 },
    ] as const) c = step(c, ev).state;
    expect(c.phase).toBe('RECOVERY');
    const a = initialAgentState(c);
    const r = applyTool(a, { tool: 'restart_cpr' }, { now: 10, version: a.version });
    expect(r.outcome.accepted).toBe(true);
    expect(r.state.coach.phase).toBe('POSITION');
  });
});

describe('agent gate: locked stop', () => {
  const inCpr = () => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const good = (at: number) => ({ text: 'yes he is breathing normally', at, fromCaller: true, verdict: 'clear_yes' as const, confidence: 0.97 });
  const asked = () => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version });
    expect(r.state.coach.phase).toBe('CONFIRM_BREATHING');
    expect(r.state.coach.beatOn).toBe(true);
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };
  const stop = (a: ReturnType<typeof asked>, reply: ReplyEvidence, now = 7000) =>
    applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply }, { now, version: a.version });

  it('stops only with every piece of evidence', () => {
    const r = stop(asked(), good(6000));
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach.phase).toBe('RECOVERY');
    expect(r.state.coach.beatOn).toBe(false);
  });

  it.each([
    ['no question asked', (a: any) => ({ ...a, confirmation: null }), good(6000), 7000, 'no_confirmation_asked'],
    ['question still playing', (a: any) => ({ ...a, confirmation: { ...a.confirmation, playedAt: null } }), good(6000), 7000, 'question_not_finished'],
    ['expired', (a: any) => a, good(6000), 5000 + 12001, 'confirmation_expired'],
    ['echo of our own voice', (a: any) => a, { ...good(6000), fromCaller: false }, 7000, 'reply_not_from_caller'],
    ['reply came before the question ended', (a: any) => a, good(4999), 7000, 'reply_before_question'],
    ['unclear', (a: any) => a, { ...good(6000), verdict: 'unclear' as const }, 7000, 'verdict_not_clear_yes'],
    ['low confidence', (a: any) => a, { ...good(6000), confidence: 0.84 }, 7000, 'low_confidence'],
    ['bare yes', (a: any) => a, { ...good(6000), text: 'yes' }, 7000, 'reply_does_not_say_it'],
    ['a question', (a: any) => a, { ...good(6000), text: 'is he breathing?' }, 7000, 'reply_does_not_say_it'],
  ])('refuses: %s', (_n, mutate, reply, now, reason) => {
    const a = mutate(asked());
    const r = stop(a, reply as never, now as number);
    expect(r.outcome.accepted).toBe(false);
    expect(r.outcome.reason).toBe(reason);
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.state.coach.phase).toBe('CONFIRM_BREATHING');
  });

  it('refuses a stop of the wrong kind', () => {
    const a = asked();
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: { ...good(6000), text: 'the ambulance is here' } }, { now: 7000, version: a.version });
    expect(r.outcome.reason).toBe('confirmation_kind_mismatch');
  });

  it('refuses a stop straight from CPR with no question', () => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(1500) }, { now: 2000, version: a.version });
    expect(r.outcome.reason).toBe('wrong_phase');
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('allows one retry, then points to the buttons', () => {
    let a = asked();
    let r = stop(a, { ...good(6000), verdict: 'unclear' as const });
    expect(r.outcome.pointToButtons).toBeUndefined();
    const again = applyTool(r.state, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 8000, version: r.state.version });
    expect(again.outcome.accepted).toBe(true);
    a = notePlayed(again.state, again.state.confirmation!.id, 9000);
    r = stop(a, { ...good(9500), verdict: 'unclear' as const }, 10000);
    expect(r.outcome).toMatchObject({ accepted: false, pointToButtons: true });
    const third = applyTool(r.state, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 11000, version: r.state.version });
    expect(third.outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
  });

  it('crew arrival hands over', () => {
    const a0 = inCpr();
    const q = applyTool(a0, { tool: 'ask_stop_confirmation', kind: 'crew' }, { now: 2000, version: a0.version });
    const a = notePlayed(q.state, q.state.confirmation!.id, 5000);
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: { ...good(6000), text: 'the ambulance is here' } }, { now: 7000, version: a.version });
    expect(r.state.coach.phase).toBe('HANDOVER');
  });
});
