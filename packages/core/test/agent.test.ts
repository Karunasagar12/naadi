import { describe, expect, it } from 'vitest';
import { applyTool, initialAgentState, noteCallerSpoke, initialState, step } from '../src/index.js';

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
