import { describe, expect, it } from 'vitest';
import { COACH_ACTIONS, applyTool, initialAgentState, initialState, step } from '../src/index.js';

const inCpr = () => {
  const a = initialAgentState(step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state);
  return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
};

describe('coach_action: the middle of compressions', () => {
  it.each(COACH_ACTIONS)('%s is accepted during compressions and changes nothing in the machine', (action) => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'coach_action', action }, { now: 2000, version: a.version });
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach).toEqual(a.coach);
    expect(r.state.coach.phase).toBe('CPR');
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.effects).toEqual([]);
    expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'coach_action', accepted: true });
  });

  it('is refused before compressions and inside a confirming question', () => {
    const a0 = initialAgentState(step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state);
    expect(applyTool(a0, { tool: 'coach_action', action: 'ask_swap' }, { now: 1000, version: a0.version }).outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
    const a = inCpr();
    const asked = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version }).state;
    expect(asked.coach.phase).toBe('CONFIRM_BREATHING');
    const r = applyTool(asked, { tool: 'coach_action', action: 'ask_108' }, { now: 3000, version: asked.version });
    expect(r.outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
    expect(r.state.coach).toEqual(asked.coach);
  });

  it('refuses an action it does not know, and a stale call', () => {
    const a = inCpr();
    expect(applyTool(a, { tool: 'coach_action', action: 'stop_pushing' } as never, { now: 2000, version: a.version }).outcome).toEqual({ accepted: false, reason: 'bad_arguments' });
    expect(applyTool(a, { tool: 'coach_action', action: 'ask_swap' }, { now: 2000, version: a.version - 1 }).outcome).toEqual({ accepted: false, reason: 'stale' });
  });
});
