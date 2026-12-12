import { describe, expect, it } from 'vitest';
import type { ReplyEvidence } from '../src/index.js';
import { applyCoachEvent, applyTool, initialAgentState, noteCallerSpoke, notePlayed, initialState, step } from '../src/index.js';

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

describe('agent gate: review fixes', () => {
  const inCpr = () => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const ask = (a: ReturnType<typeof started>, kind: 'breathing' | 'crew', now: number, playedAt: number) => {
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, playedAt);
  };
  const reply = (text: string, at: number): ReplyEvidence => ({ text, at, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 });
  const stopCrew = (a: ReturnType<typeof started>, r: ReplyEvidence, now: number) =>
    applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: r }, { now, version: a.version });

  it('a confirmation does not outlive the machine confirm episode', () => {
    let a = ask(inCpr(), 'crew', 500, 1000);
    expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
    a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 8000 }).state; // machine gives up, back to CPR
    expect(a.coach.phase).toBe('CPR');
    expect(a.confirmation).toBeNull();
    a = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 9000 }).state;
    expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
    const r = stopCrew(a, reply('the ambulance is here', 2000), 9500);
    expect(r.outcome).toMatchObject({ accepted: false });
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('applyCoachEvent bumps the version and counts confirm episodes', () => {
    const a = inCpr();
    const r = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'network', now: 3000 });
    // the network cannot raise a breathing question: the machine ignores it, nothing is entered
    expect(r.state.episode).toBe(a.episode);
    const b = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 3000 });
    expect(b.state.episode).toBe(a.episode + 1);
    expect(b.state.version).toBe(a.version + 1);
  });

  it('applyCoachEvent ignores a raw voice intent, so speech cannot skip the gate', () => {
    const a = inCpr();
    const r = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 3000 });
    expect(r.state).toBe(a);
    expect(r.effects).toEqual([]);
  });

  it('refuses a confirmation from an earlier episode', () => {
    const a = ask(inCpr(), 'crew', 500, 1000);
    const stale = { ...a, episode: a.episode + 1 };
    const r = stopCrew(stale, reply('the ambulance is here', 2000), 3000);
    expect(r.outcome.reason).toBe('confirmation_superseded');
    expect(r.state.coach.beatOn).toBe(true);
  });

  describe('numbers', () => {
    const base = () => ask(inCpr(), 'breathing', 2000, 5000);
    const good = () => reply('he is breathing normally', 6000);
    const go = (a: ReturnType<typeof base>, r: ReplyEvidence, now = 7000) =>
      applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: r }, { now, version: a.version });

    it.each([NaN, Infinity, -Infinity])('refuses ctx.now = %s', (n) => {
      expect(go(base(), good(), n).outcome.reason).toBe('bad_arguments');
    });
    it.each([['at', NaN], ['at', Infinity], ['confidence', NaN], ['confidence', Infinity], ['confidence', 2], ['confidence', -0.1]] as const)('refuses reply.%s = %s', (k, v) => {
      const r = go(base(), { ...good(), [k]: v });
      expect(r.outcome.reason).toBe('bad_arguments');
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('refuses a reply from the future', () => {
      expect(go(base(), reply('he is breathing normally', 9000), 7000).outcome.reason).toBe('bad_arguments');
    });
    it('refuses a clock that goes backwards', () => {
      expect(go(base(), reply('he is breathing normally', 4000), 4500).outcome.reason).toBe('bad_arguments');
    });
    it('refuses when the question is recorded as played before it was asked', () => {
      const a = base();
      const bent = { ...a, confirmation: { ...a.confirmation!, playedAt: 1 } };
      expect(go(bent, good()).outcome.reason).toBe('bad_arguments');
    });
    it('notePlayed ignores non-finite, backwards, wrong-id and repeat notices', () => {
      const a = ask(inCpr(), 'breathing', 2000, 0 + 2000);
      const fresh = applyTool(inCpr(), { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: inCpr().version }).state;
      const id = fresh.confirmation!.id;
      expect(notePlayed(fresh, id, NaN)).toBe(fresh);
      expect(notePlayed(fresh, id, Infinity)).toBe(fresh);
      expect(notePlayed(fresh, id, 1999)).toBe(fresh);
      expect(notePlayed(fresh, id + 1, 3000)).toBe(fresh);
      expect(notePlayed(a, a.confirmation!.id, 9000)).toBe(a);
    });
  });

  describe('the reply must name the thing', () => {
    it('"yes he opened his eyes" does not stop after a breathing question', () => {
      const a = ask(inCpr(), 'breathing', 2000, 5000);
      const r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply('yes he opened his eyes', 6000) }, { now: 7000, version: a.version });
      expect(r.outcome.reason).toBe('reply_does_not_say_it');
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('a crew reply without an ambulance or crew word does not stop', () => {
      const a = ask(inCpr(), 'crew', 2000, 5000);
      const r = stopCrew(a, reply('they are here', 6000), 7000);
      expect(r.outcome.reason).toBe('reply_does_not_say_it');
    });
    it('a breathing reply in Hindi with a breath word still stops', () => {
      let c = step(initialState('hi'), { type: 'START', mode: 'practice', lang: 'hi', now: 0 }).state;
      let a = initialAgentState(c);
      a = applyTool(a, { tool: 'start_compressions' }, { now: 1, version: a.version }).state;
      a = ask(a, 'breathing', 2000, 5000);
      const r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply('haan saans le rahe hain', 6000) }, { now: 7000, version: a.version });
      expect(r.outcome).toEqual({ accepted: true });
      expect(r.state.coach.phase).toBe('RECOVERY');
    });
  });

  describe('retry', () => {
    const askedAndRefused = (kind: 'breathing' | 'crew') => {
      const a = ask(inCpr(), kind, 2000, 5000);
      return applyTool(a, { tool: 'stop_cpr', kind, reply: { ...reply('x', 6000), verdict: 'unclear' } }, { now: 7000, version: a.version }).state;
    };
    it('must be the same kind as the open confirmation', () => {
      const a = askedAndRefused('breathing');
      const r = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'crew' }, { now: 8000, version: a.version });
      expect(r.outcome).toEqual({ accepted: false, reason: 'confirmation_kind_mismatch' });
    });
    it('restarts the machine confirm window', () => {
      const a = askedAndRefused('breathing');
      const r = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 8000, version: a.version });
      expect(r.effects).toEqual([
        { type: 'clearTimer', id: 'confirm' },
        { type: 'say', line: 'CONFIRM_BREATHING', lang: 'en' },
        { type: 'timer', id: 'confirm', ms: 7000, afterSpeech: true },
      ]);
    });
  });

  describe('refusal counting', () => {
    const open = () => ask(inCpr(), 'breathing', 2000, 5000);
    const go = (a: ReturnType<typeof open>, r: ReplyEvidence, now = 7000) =>
      applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: r }, { now, version: a.version });
    it.each([
      ['echo', { ...reply('he is breathing normally', 6000), fromCaller: false }, 7000],
      ['before question', reply('he is breathing normally', 4000), 7000],
      ['expired', reply('he is breathing normally', 6000), 5000 + 12001],
      ['future/bad args', { ...reply('he is breathing normally', 6000), confidence: 5 }, 7000],
    ] as const)('procedural refusal (%s) does not count', (_n, r, now) => {
      const a = open();
      const out = go(a, r as ReplyEvidence, now);
      expect(out.outcome.accepted).toBe(false);
      expect(out.state.confirmation!.refusals).toBe(0);
      expect({ ...out.state, ledger: null, confirmation: null }).toEqual({ ...a, ledger: null, confirmation: null });
    });
    it('stale and not-yet-played do not count', () => {
      const a = open();
      const stale = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply('he is breathing normally', 6000) }, { now: 7000, version: a.version - 1 });
      expect(stale.state.confirmation!.refusals).toBe(0);
      const unplayed = { ...a, confirmation: { ...a.confirmation!, playedAt: null } };
      expect(go(unplayed, reply('he is breathing normally', 6000)).state.confirmation!.refusals).toBe(0);
    });
    it.each([
      ['verdict', { ...reply('he is breathing normally', 6000), verdict: 'unclear' as const }],
      ['confidence', { ...reply('he is breathing normally', 6000), confidence: 0.5 }],
      ['content', reply('yes', 6000)],
    ])('content refusal (%s) counts, and changes nothing else', (_n, r) => {
      const a = open();
      const out = go(a, r);
      expect(out.state.confirmation!.refusals).toBe(1);
      expect(out.state.coach).toEqual(a.coach);
      expect({ ...out.state, ledger: null, confirmation: null }).toEqual({ ...a, ledger: null, confirmation: null });
    });
  });
});

describe('agent gate: round 3', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const reply = (text: string, at: number): ReplyEvidence => ({ text, at, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 });
  const asked = (kind: 'breathing' | 'crew') => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now: 2000, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };

  it('"they are here" does not stop a crew confirmation', () => {
    const a = asked('crew');
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: reply('they are here', 6000) }, { now: 7000, version: a.version });
    expect(r.outcome.reason).toBe('reply_does_not_say_it');
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('a crew word next to a bare "they are here" still does not stop (the machine reads it as ARRIVED)', () => {
    for (const text of ['they are here, the crew', 'they are here 108', 'they came, ambulance']) {
      const a = asked('crew');
      const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: reply(text, 6000) }, { now: 7000, version: a.version });
      expect(r.outcome.reason).toBe('reply_does_not_say_it');
      expect(r.state.coach.beatOn).toBe(true);
    }
  });

  it('a stale stop_cpr is refused and leaves the machine running', () => {
    const a = asked('breathing');
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply('he is breathing normally', 6000) }, { now: 7000, version: a.version - 1 });
    expect(r.outcome).toEqual({ accepted: false, reason: 'stale' });
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('the kind must match the phase as well as the open confirmation', () => {
    const a = asked('breathing');
    // the confirmation says breathing but the machine is asking the crew question
    const odd = { ...a, coach: { ...a.coach, phase: 'CONFIRM_AMBULANCE' as const } };
    const r = applyTool(odd, { tool: 'stop_cpr', kind: 'breathing', reply: reply('he is breathing normally', 6000) }, { now: 7000, version: odd.version });
    expect(r.outcome.reason).toBe('confirmation_kind_mismatch');
    expect(r.state.coach.beatOn).toBe(true);
  });

  describe('size caps and one read per field', () => {
    it('refuses a reply text over 500 characters, and accepts exactly 500', () => {
      const a = asked('breathing');
      const long = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply('breathing '.repeat(60), 6000) }, { now: 7000, version: a.version });
      expect(long.outcome.reason).toBe('bad_arguments');
      const edge = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: reply(`breathing normally${' '.repeat(500 - 18)}`, 6000) }, { now: 7000, version: a.version });
      expect(edge.outcome.reason).not.toBe('bad_arguments');
    });
    it('refuses a fact over 2000 characters', () => {
      const a = started();
      expect(applyTool(a, { tool: 'record', fact: 'x'.repeat(2001) }, { now: 1, version: a.version }).outcome.reason).toBe('bad_arguments');
      expect(applyTool(a, { tool: 'record', fact: 'x'.repeat(2000) }, { now: 1, version: a.version }).outcome.accepted).toBe(true);
    });
    it('a getter cannot show different values on each read', () => {
      const a = asked('breathing');
      let reads = 0;
      const sneaky = {
        tool: 'stop_cpr', kind: 'breathing',
        reply: { get text() { return reads++ === 0 ? 'he is breathing normally' : 'no'; }, at: 6000, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 },
      };
      const r = applyTool(a, sneaky as never, { now: 7000, version: a.version });
      expect(reads).toBe(1);
      expect(r.outcome.accepted).toBe(true);
    });
    it('a getter that throws is a malformed call', () => {
      const a = started();
      const r = applyTool(a, { tool: 'record', get fact(): string { throw new Error('boom'); } } as never, { now: 1, version: a.version });
      expect(r.outcome.reason).toBe('bad_arguments');
    });
  });

  describe('start_compressions effects', () => {
    const tail = [
      { type: 'alert' },
      { type: 'say', line: 'ALERT_PRACTICE', lang: 'en' },
      { type: 'say', line: 'POSITION', lang: 'en' },
      { type: 'beat', on: true },
      { type: 'record', kind: 'cpr_started' },
      { type: 'say', line: 'START', lang: 'en' },
      { type: 'timer', id: 'encourage', ms: 18000 },
      { type: 'timer', id: 'switch', ms: 120000 },
    ];
    const judged = { type: 'record', kind: 'not_breathing', detail: 'agent judged from the call' };
    const go = (a: ReturnType<typeof started>) => applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version });

    it('from LISTEN', () => {
      const a = initialAgentState(step(initialState('en'), { type: 'START', mode: 'practice', lang: null, now: 0 }).state);
      expect(a.coach.phase).toBe('LISTEN');
      expect(go(a).effects).toEqual([{ type: 'clearTimer', id: 'answer' }, { type: 'langGrid', show: false }, judged, ...tail]);
    });
    it('from ASK_RESPONSIVE', () => {
      const a = started();
      expect(go(a).effects).toEqual([{ type: 'clearTimer', id: 'answer' }, judged, ...tail]);
    });
    it('from ASK_BREATHING', () => {
      const a0 = started();
      const a = applyTool(a0, { tool: 'report_responsive', answer: 'no' }, { now: 1, version: a0.version }).state;
      expect(a.coach.phase).toBe('ASK_BREATHING');
      expect(go(a).effects).toEqual([{ type: 'clearTimer', id: 'answer' }, judged, ...tail]);
    });
    it('never asks a question or records a caller answer', () => {
      for (const e of go(started()).effects) {
        expect(e.type).not.toBe('ask');
        if (e.type === 'record') expect(['not_breathing', 'cpr_started']).toContain(e.kind);
      }
    });
  });

  describe('outside events cannot revive a confirmation (reviewer probes A, A2, D)', () => {
    const good = (at: number, text = 'he is breathing normally'): ReplyEvidence => reply(text, at);
    const T = (a: ReturnType<typeof started>, call: never, now: number) => applyTool(a, call, { now, version: a.version });

    it('A: confirm timer, then a network ambulance event, then the old reply', () => {
      let a = inCpr();
      a = T(a, { tool: 'ask_stop_confirmation', kind: 'crew' } as never, 2000).state;
      a = notePlayed(a, a.confirmation!.id, 3000);
      a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 10000 }).state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 11000 }).state;
      expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
      const r = T(a, { tool: 'stop_cpr', kind: 'crew', reply: good(10500, 'the ambulance is here') } as never, 11200);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('A2: the same with a raw voice intent that tries to re-enter the confirm phase', () => {
      let a = inCpr();
      a = T(a, { tool: 'ask_stop_confirmation', kind: 'breathing' } as never, 2000).state;
      a = notePlayed(a, a.confirmation!.id, 3000);
      a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 10000 }).state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 11000 }).state;
      const r = T(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(10200) } as never, 11100);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('D: a button stop, restart, and a machine re-entry do not reuse the old confirmation', () => {
      let a = inCpr();
      a = T(a, { tool: 'ask_stop_confirmation', kind: 'breathing' } as never, 2000).state;
      a = notePlayed(a, a.confirmation!.id, 3000);
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'YES', source: 'button', now: 3500 }).state;
      expect(a.coach.phase).toBe('RECOVERY');
      expect(a.confirmation).toBeNull();
      a = T(a, { tool: 'restart_cpr' } as never, 3700).state;
      a = T(a, { tool: 'start_compressions' } as never, 3800).state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 4000 }).state;
      const r = T(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(3900) } as never, 4100);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
  });
});
