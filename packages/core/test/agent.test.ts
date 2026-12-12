import { describe, expect, it } from 'vitest';
import type { ReplyEvidence } from '../src/index.js';
import { adoptConfirmation, applyCoachEvent, applyFallbackIntent, applyTool as rawApplyTool, initialAgentState, noteCallerSpoke, notePlayed, initialState, step } from '../src/index.js';

type Raw = typeof rawApplyTool;
/**
 * Legacy tests build replies with seq 0 on a state with no recorded utterance. The gate now requires the
 * evidence to be bound to a recorded utterance, so this wrapper records one (as the server would) first.
 * Tests of the binding itself use `rawApplyTool`.
 */
const applyTool: Raw = (a, call, ctx) => {
  const c = call as unknown as { tool?: string; reply?: { seq?: number; at?: number } } | null;
  if (c && c.tool === 'stop_cpr' && c.reply && c.reply.seq === 0 && a && a.callerSeq === 0 && Number.isFinite(c.reply.at)) {
    const b = noteCallerSpoke(a, c.reply.at as number);
    const offset = (ctx as { version: number }).version - a.version;
    return rawApplyTool(b, { ...c, reply: { ...c.reply, seq: b.callerSeq } } as never, { ...ctx, version: b.version + offset });
  }
  return rawApplyTool(a, call, ctx);
};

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
    const a = noteCallerSpoke(started(), 500);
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
  const good = (at: number) => ({ text: 'yes he is breathing normally', at, seq: 0, fromCaller: true, verdict: 'clear_yes' as const, confidence: 0.97 });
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
    ['low confidence', (a: any) => a, { ...good(6000), confidence: 0.74 }, 7000, 'low_confidence'],
    ['hedged, however sure the check is', (a: any) => a, { ...good(6000), text: 'I think he is breathing normally', confidence: 0.99 }, 7000, 'reply_is_hedged'],
    ['hedged in Hindi', (a: any) => a, { ...good(6000), text: 'shayad saans le rahe hain', confidence: 1 }, 7000, 'reply_is_hedged'],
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
    a = noteCallerSpoke(a, 9500); // a new utterance, so a new reply
    r = stop(a, { ...good(9500), seq: a.callerSeq, verdict: 'unclear' as const }, 10000);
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
  const reply = (text: string, at: number): ReplyEvidence => ({ text, at, seq: 0, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 });
  const stopCrew = (a: ReturnType<typeof started>, r: ReplyEvidence, now: number) =>
    applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: r }, { now, version: a.version });

  it('a confirmation does not outlive the machine confirm episode', () => {
    let a = ask(inCpr(), 'crew', 1500, 1600);
    expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
    a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 8000 }, 'timer').state; // machine gives up, back to CPR
    expect(a.coach.phase).toBe('CPR');
    expect(a.confirmation).toBeNull();
    a = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 9000 }, 'network').state;
    expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
    const r = stopCrew(a, reply('the ambulance is here', 2000), 9500);
    expect(r.outcome).toMatchObject({ accepted: false });
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('applyCoachEvent bumps the version and counts confirm episodes', () => {
    const a = inCpr();
    const r = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'network', now: 3000 }, 'network');
    // the network cannot raise a breathing question: the machine ignores it, nothing is entered
    expect(r.state.episode).toBe(a.episode);
    const b = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 3000 }, 'network');
    expect(b.state.episode).toBe(a.episode + 1);
    expect(b.state.version).toBe(a.version + 1);
  });

  it('applyCoachEvent ignores a raw voice intent, so speech cannot skip the gate', () => {
    const a = inCpr();
    const r = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 3000 }, 'user');
    expect({ ...r.state, ledger: null }).toEqual({ ...a, ledger: null });
    expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'origin_not_allowed' });
    expect(r.effects).toEqual([]);
  });

  it('refuses a confirmation from an earlier episode', () => {
    const a = ask(inCpr(), 'crew', 1500, 1600);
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
      expect({ ...out.state, ledger: null, confirmation: null, lastNow: null, stopRefusalsThisCpr: null, version: null, callerSeq: null, callerAt: null }).toEqual({ ...a, ledger: null, confirmation: null, lastNow: null, stopRefusalsThisCpr: null, version: null, callerSeq: null, callerAt: null });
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
      expect({ ...out.state, ledger: null, confirmation: null, lastNow: null, stopRefusalsThisCpr: null, version: null, callerSeq: null, callerAt: null }).toEqual({ ...a, ledger: null, confirmation: null, lastNow: null, stopRefusalsThisCpr: null, version: null, callerSeq: null, callerAt: null });
    });
  });
});

describe('agent gate: round 3', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const reply = (text: string, at: number): ReplyEvidence => ({ text, at, seq: 0, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 });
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
        reply: { get text() { return reads++ === 0 ? 'he is breathing normally' : 'no'; }, at: 6000, seq: 0, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 },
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
      a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 10000 }, 'timer').state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 11000 }, 'network').state;
      expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
      const r = T(a, { tool: 'stop_cpr', kind: 'crew', reply: good(10500, 'the ambulance is here') } as never, 11200);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('A2: the same with a raw voice intent that tries to re-enter the confirm phase', () => {
      let a = inCpr();
      a = T(a, { tool: 'ask_stop_confirmation', kind: 'breathing' } as never, 2000).state;
      a = notePlayed(a, a.confirmation!.id, 3000);
      a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 10000 }, 'timer').state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 11000 }, 'user').state;
      const r = T(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(10200) } as never, 11100);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('D: a button stop, restart, and a machine re-entry do not reuse the old confirmation', () => {
      let a = inCpr();
      a = T(a, { tool: 'ask_stop_confirmation', kind: 'breathing' } as never, 2000).state;
      a = notePlayed(a, a.confirmation!.id, 3000);
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'YES', source: 'button', now: 3500 }, 'user').state;
      expect(a.coach.phase).toBe('RECOVERY');
      expect(a.confirmation).toBeNull();
      a = T(a, { tool: 'restart_cpr' } as never, 3700).state;
      a = T(a, { tool: 'start_compressions' } as never, 3800).state;
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 4000 }, 'user').state;
      const r = T(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(3900) } as never, 4100);
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    });
  });
});

describe('agent gate: round 4', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const rep = (text: string, at: number, seq = 0, extra: Partial<ReplyEvidence> = {}): ReplyEvidence =>
    ({ text, at, seq, fromCaller: true, verdict: 'clear_yes', confidence: 0.97, ...extra });
  const asked = (kind: 'breathing' | 'crew' = 'breathing') => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now: 2000, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };
  const stop = (a: ReturnType<typeof started>, r: ReplyEvidence, now = 7000) =>
    applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: r }, { now, version: a.version });

  describe('origins', () => {
    const events: [string, CoachEventLike, 'user' | 'timer' | 'network'][] = [
      ['RESET', { type: 'RESET' }, 'user'],
      ['READY', { type: 'READY', now: 6000 }, 'user'],
      ['RESUME', { type: 'RESUME', now: 6000 }, 'user'],
      ['LANG', { type: 'LANG', lang: 'hi', now: 6000 }, 'user'],
      ['button INTENT', { type: 'INTENT', intent: 'YES', source: 'button', now: 6000 }, 'user'],
      ['TIMER', { type: 'TIMER', id: 'confirm', now: 6000 }, 'timer'],
      ['network INTENT', { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 6000 }, 'network'],
      ['NEWS', { type: 'NEWS', line: 'HOSPITAL_READY', now: 6000 }, 'network'],
    ];
    it('RESET from the user ends the session (a human stop), from anything else it changes nothing', () => {
      const a = asked();
      const ok = applyCoachEvent(a, { type: 'RESET' }, 'user');
      expect(ok.state.coach.beatOn).toBe(false);
      for (const origin of ['timer', 'network'] as const) {
        const r = applyCoachEvent(a, { type: 'RESET' }, origin);
        expect(r.state.coach).toEqual(a.coach);
        expect(r.state.coach.beatOn).toBe(true);
        expect(r.effects).toEqual([]);
        expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'event:RESET', accepted: false, reason: 'origin_not_allowed' });
      }
    });
    it.each(events)('%s is refused from every other origin and leaves state alone', (_n, ev, right) => {
      const a = asked();
      for (const origin of (['user', 'timer', 'network'] as const).filter((o) => o !== right)) {
        const r = applyCoachEvent(a, ev as never, origin);
        expect({ ...r.state, ledger: null }).toEqual({ ...a, ledger: null });
        expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'origin_not_allowed' });
      }
    });
  });

  describe('clock rollback', () => {
    it('an expired reply cannot be revived by sending an earlier now', () => {
      let a = inCpr();
      a = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 1000, version: a.version }).state;
      a = notePlayed(a, a.confirmation!.id, 2000);
      a = applyTool(a, { tool: 'record', fact: 'later' }, { now: 20000, version: a.version }).state;
      const r = stop(a, rep('he is breathing normally', 3000), 4000);
      expect(r.outcome).toEqual({ accepted: false, reason: 'bad_arguments' });
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('applyCoachEvent and notePlayed ignore a rolled-back now', () => {
      let a = inCpr();
      a = applyTool(a, { tool: 'record', fact: 'x' }, { now: 9000, version: a.version }).state;
      const e = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 8000 }, 'network');
      expect(e.state.coach).toEqual(a.coach);
      expect(e.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'bad_arguments' });
      const q = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 9500, version: a.version }).state;
      expect(notePlayed(q, q.confirmation!.id, 9400)).toBe(q);
    });
    it('every call moves the high-water mark', () => {
      let a = inCpr();
      expect(a.lastNow).toBe(1000);
      a = applyCoachEvent(a, { type: 'TIMER', id: 'encourage', now: 3000 }, 'timer').state;
      expect(a.lastNow).toBe(3000);
      a = noteCallerSpoke(a, 4000);
      expect(a.lastNow).toBe(3000); // an utterance time never moves the clock
    });
  });

  describe('a later correction supersedes an earlier reply', () => {
    it('breathing said, then corrected: the first reply is refused', () => {
      let a = asked();
      a = noteCallerSpoke(a, 6000); // "he is breathing normally"  -> seq 1
      const first = rep('he is breathing normally', 6000, a.callerSeq);
      a = noteCallerSpoke(a, 6500); // "no, he stopped breathing"  -> seq 2
      const r = stop(a, first, 7000);
      expect(r.outcome).toEqual({ accepted: false, reason: 'reply_superseded' });
      expect(r.state.coach.beatOn).toBe(true);
    });
    it('correction first, then the breathing statement: the later reply is the one that counts', () => {
      let a = asked();
      a = noteCallerSpoke(a, 6000); // "no, he is not breathing"
      const first = rep('no he is not breathing', 6000, a.callerSeq, { verdict: 'clear_no' });
      a = noteCallerSpoke(a, 6500); // "yes he is breathing normally"
      const second = rep('yes he is breathing normally', 6500, a.callerSeq);
      expect(stop(a, first, 7000).outcome.reason).toBe('reply_superseded');
      expect(stop(a, second, 7000).outcome).toEqual({ accepted: true });
    });
    it('evidence with a missing or fractional seq is malformed', () => {
      const a = asked();
      expect(stop(a, { ...rep('he is breathing normally', 6000), seq: undefined } as never).outcome.reason).toBe('bad_arguments');
      expect(stop(a, rep('he is breathing normally', 6000, 0.5)).outcome.reason).toBe('bad_arguments');
    });
  });

  describe('malformed context', () => {
    it('null, throwing and non-numeric contexts are refused and ledgered, never thrown', () => {
      const a = started();
      const hostile = [
        null, undefined, {}, { now: 'x', version: 0 },
        { get now(): number { throw new Error('boom'); }, version: 0 },
        { now: 5, get version(): number { throw new Error('boom'); } },
      ];
      for (const ctx of hostile) {
        const r = applyTool(a, { tool: 'record', fact: 'x' }, ctx as never);
        expect(r.outcome).toEqual({ accepted: false, reason: 'bad_arguments' });
        expect(r.state.ledger).toHaveLength(1);
        expect(r.state.facts).toEqual([]);
      }
    });
    it('a getter on the context is read once', () => {
      let reads = 0;
      const a = started();
      const ctx = { get now() { reads++; return 5; }, version: a.version };
      applyTool(a, { tool: 'record', fact: 'x' }, ctx);
      expect(reads).toBe(1);
    });
  });

  describe('the retry is not used up by a repeat', () => {
    it('the same refused stop sent twice counts once; a new utterance counts again', () => {
      let a = noteCallerSpoke(asked(), 6000);
      const bad = rep('he is breathing normally', 6000, a.callerSeq, { verdict: 'unclear' });
      let r = rawApplyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: bad }, { now: 7000, version: a.version });
      r = rawApplyTool(r.state, { tool: 'stop_cpr', kind: 'breathing', reply: bad }, { now: 7000, version: r.state.version });
      expect(r.state.confirmation!.refusals).toBe(1);
      expect(r.outcome.pointToButtons).toBeUndefined();
      a = noteCallerSpoke(r.state, 7100);
      r = rawApplyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: rep('he is breathing normally', 7100, a.callerSeq, { verdict: 'unclear' }) }, { now: 7200, version: a.version });
      expect(r.state.confirmation!.refusals).toBe(2);
      expect(r.outcome.pointToButtons).toBe(true);
    });
  });
});

describe('agent gate: round 5', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const rep = (text: string, at: number, seq = 0, extra: Partial<ReplyEvidence> = {}): ReplyEvidence =>
    ({ text, at, seq, fromCaller: true, verdict: 'clear_yes', confidence: 0.97, ...extra });
  const askedKind = (kind: 'breathing' | 'crew') => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now: 2000, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };
  const stopKind = (a: ReturnType<typeof started>, kind: 'breathing' | 'crew', r: ReplyEvidence, now = 7000) =>
    applyTool(a, { tool: 'stop_cpr', kind, reply: r }, { now, version: a.version });

  it('previous-round gap: notePlayed ignores a now earlier than the high-water mark even after askedAt', () => {
    let a = inCpr();
    a = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version }).state;
    a = applyTool(a, { tool: 'record', fact: 'x' }, { now: 12000, version: a.version }).state;
    expect(notePlayed(a, a.confirmation!.id, 10000)).toBe(a);
  });

  it('previous-round gap: noteCallerSpoke bumps both version and callerSeq', () => {
    const a = started();
    const b = noteCallerSpoke(a, 10);
    expect(b.callerSeq).toBe(a.callerSeq + 1);
    expect(b.version).toBe(a.version + 1);
  });

  describe('A: an ignored event does not make a tool call stale', () => {
    it('a switch timer and NEWS during a confirm phase leave the version alone', () => {
      const a = askedKind('breathing');
      const t = applyCoachEvent(a, { type: 'TIMER', id: 'switch', now: 6000 }, 'timer');
      expect(t.state.version).toBe(a.version);
      const n = applyCoachEvent(t.state, { type: 'NEWS', line: 'HOSPITAL_READY', now: 6100 }, 'network');
      expect(n.state.version).toBe(a.version);
      expect(stopKind(n.state, 'breathing', rep('he is breathing normally', 6200), 6300).outcome).toEqual({ accepted: true });
    });
    it('a user event that changes the machine still bumps it', () => {
      const a = inCpr();
      expect(applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 3000 } as any, 'user').state.version).toBe(a.version + 1);
    });
    it('a timer tick that changes the machine but is not a CONFIRM phase change does not bump (not new information from the caller)', () => {
      const a = inCpr();
      const r = applyCoachEvent(a, { type: 'TIMER', id: 'encourage', now: 3000 }, 'timer');
      expect(r.state.version).toBe(a.version);
    });
    it('a timer that leaves a CONFIRM phase still bumps and clears the confirmation', () => {
      let a = inCpr();
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 3000 } as any, 'user').state;
      expect(a.coach.phase).toBe('CONFIRM_BREATHING');
      const r = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 3000 + 13000 }, 'timer');
      if (r.state.coach.phase !== 'CONFIRM_BREATHING') {
        expect(r.state.version).toBe(a.version + 1);
        expect(r.state.confirmation).toBeNull();
      }
    });
  });

  describe('B: the keyword fallback route', () => {
    it('the keyword fallback never stops compressions: in a confirm phase a clear breathing phrase is refused and the beat runs on', () => {
      let a = inCpr();
      a = applyFallbackIntent(a, 'BREATHING', 2000).state;
      expect(a.coach.phase).toBe('CONFIRM_BREATHING');
      const yes = applyFallbackIntent(a, 'YES', 3000).state;
      expect(yes.coach.beatOn).toBe(true);
      const done = applyFallbackIntent(yes, 'BREATHING', 4000);
      expect(done.state.coach.phase).toBe('CONFIRM_BREATHING');
      expect(done.state.coach.beatOn).toBe(true);
      expect(done.effects).toEqual([]);
      expect(done.state.ledger.at(-1)).toMatchObject({ tool: 'fallback_intent', accepted: false, reason: 'fallback_cannot_stop' });
    });
    it('the same for the crew question: "the ambulance is here" through the fallback never hands over', () => {
      let a = inCpr();
      a = applyFallbackIntent(a, 'AMBULANCE', 2000).state;
      expect(a.coach.phase).toBe('CONFIRM_AMBULANCE');
      const r = applyFallbackIntent(a, 'AMBULANCE', 3000);
      expect(r.state.coach.phase).toBe('CONFIRM_AMBULANCE');
      expect(r.state.coach.beatOn).toBe(true);
      expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'fallback_cannot_stop' });
    });
    it('writes a ledger entry named fallback_intent and moves the clock', () => {
      const a = inCpr();
      const r = applyFallbackIntent(a, 'TIRED', 3000);
      expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'fallback_intent', accepted: true });
      expect(r.state.lastNow).toBe(3000);
    });
    it('clears an open confirmation when it enters a different confirm phase, and refuses a rolled-back clock', () => {
      const a = askedKind('breathing');
      const r = applyFallbackIntent(a, 'AMBULANCE', 6000);
      expect(r.state.coach.phase).toBe('CONFIRM_AMBULANCE');
      expect(r.state.confirmation).toBeNull();
      expect(r.state.episode).toBe(a.episode + 1);
      const back = applyFallbackIntent(r.state, 'AMBULANCE', 100);
      expect(back.state.ledger.at(-1)).toMatchObject({ tool: 'fallback_intent', accepted: false, reason: 'bad_arguments' });
      expect(back.state.coach).toEqual(r.state.coach);
    });
  });

  describe('E: version and adopted confirmations (re-review of d4f1d8f)', () => {
    /** Unanswered 'answer' timers until the machine leaves ASK_RESPONSIVE. */
    const untilPhaseChanges = (a0: ReturnType<typeof started>) => {
      let a = a0;
      let now = 20000;
      for (let i = 0; i < 6 && a.coach.phase === a0.coach.phase; i++) a = applyCoachEvent(a, { type: 'TIMER', id: 'answer', now: (now += 10000) }, 'timer').state;
      return a;
    };
    it('a timer that changes the phase bumps the version; a tick that leaves the phase alone does not', () => {
      const a = started();
      const t = untilPhaseChanges(a);
      expect(t.coach.phase).not.toBe(a.coach.phase);
      expect(t.version).toBeGreaterThan(a.version);
      const c = inCpr();
      expect(applyCoachEvent(c, { type: 'TIMER', id: 'encourage', now: 30000 }, 'timer').state.version).toBe(c.version);
    });
    it('a call computed in ASK_RESPONSIVE is stale once a timer moved the machine to ASK_BREATHING', () => {
      const a = started();
      const t = untilPhaseChanges(a);
      expect(t.coach.phase).toBe('ASK_BREATHING');
      const r = applyTool(t, { tool: 'report_breathing', answer: 'normal' }, { now: 99000, version: a.version });
      expect(r.outcome).toEqual({ accepted: false, reason: 'stale' });
    });
    it('adoptConfirmation records a machine-raised question as the gate confirmation, once, without effects or a version bump', () => {
      let a = inCpr();
      a = applyFallbackIntent(a, 'AMBULANCE', 2000).state;
      expect(a.confirmation).toBeNull();
      const b = adoptConfirmation(a, 2000);
      expect(b.confirmation).toMatchObject({ kind: 'crew', episode: a.episode, playedAt: null, refusals: 0 });
      expect(b.version).toBe(a.version);
      expect(adoptConfirmation(b, 2100)).toBe(b);
      const p = notePlayed(b, b.confirmation!.id, 3000);
      expect(stopKind(p, 'crew', rep('the ambulance is here', 3500), 4000).outcome).toEqual({ accepted: true });
    });
    it('adoptConfirmation does nothing outside a confirm phase', () => {
      const a = inCpr();
      expect(adoptConfirmation(a, 2000)).toBe(a);
    });
  });

  describe('C: taking over a question the machine raised', () => {
    it('the matching kind opens a confirmation for the current episode and re-speaks', () => {
      let a = inCpr();
      a = applyFallbackIntent(a, 'AMBULANCE', 2000).state; // the machine asks the crew question
      expect(a.confirmation).toBeNull();
      const r = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'crew' }, { now: 2500, version: a.version });
      expect(r.outcome.accepted).toBe(true);
      expect(r.state.confirmation).toMatchObject({ kind: 'crew', episode: a.episode, playedAt: null, refusals: 0 });
      expect(r.effects).toEqual([
        { type: 'clearTimer', id: 'confirm' },
        { type: 'say', line: 'CONFIRM_AMBULANCE', lang: 'en' },
        { type: 'timer', id: 'confirm', ms: 7000, afterSpeech: true },
      ]);
      const p = notePlayed(r.state, r.state.confirmation!.id, 3000);
      expect(stopKind(p, 'crew', rep('the ambulance is here', 3500), 4000).outcome).toEqual({ accepted: true });
    });
    it('a different kind is refused', () => {
      let a = inCpr();
      a = applyFallbackIntent(a, 'AMBULANCE', 2000).state;
      expect(applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2500, version: a.version }).outcome)
        .toEqual({ accepted: false, reason: 'confirmation_kind_mismatch' });
    });
  });

  describe('D: never loop', () => {
    it('after four refused stops in one run of compressions every refusal points to the buttons; compressions restarting resets it', () => {
      let a = askedKind('breathing');
      const outcomes = [];
      for (let i = 0; i < 5; i++) {
        const r = stopKind(a, 'breathing', rep('he is breathing normally', 6000 + i, 0, { fromCaller: false }), 7000 + i);
        a = r.state;
        outcomes.push(r.outcome);
      }
      expect(a.stopRefusalsThisCpr).toBe(5);
      expect(outcomes.slice(0, 3).every((o) => o.pointToButtons === undefined)).toBe(true);
      expect(outcomes[3]!.pointToButtons).toBe(true);
      expect(outcomes[4]!.pointToButtons).toBe(true);
      // the person ends it with a button, then compressions start again
      a = applyCoachEvent(a, { type: 'INTENT', intent: 'YES', source: 'button', now: 8000 }, 'user').state;
      a = applyTool(a, { tool: 'restart_cpr' }, { now: 8100, version: a.version }).state;
      a = applyTool(a, { tool: 'start_compressions' }, { now: 8200, version: a.version }).state;
      expect(a.coach.phase).toBe('CPR');
      expect(a.stopRefusalsThisCpr).toBe(0);
    });
  });

  describe('E: crew words the machine itself accepts', () => {
    it.each(['the doctors are here', 'the medical team is here', 'डॉक्टर आ गए'])('%s stops a crew confirmation when the machine reads it as the crew', (text) => {
      const a = askedKind('crew');
      const r = stopKind(a, 'crew', rep(text, 6000));
      // only stops if the machine reads it as AMBULANCE; otherwise the gate must refuse, never half-accept
      expect(r.outcome.accepted).toBe(r.state.coach.phase === 'HANDOVER');
    });
    it('"the doctors are here" stops', () => {
      const a = askedKind('crew');
      expect(stopKind(a, 'crew', rep('the doctors are here', 6000)).outcome).toEqual({ accepted: true });
    });
    it('"they are here, the crew" stays refused', () => {
      const a = askedKind('crew');
      expect(stopKind(a, 'crew', rep('they are here, the crew', 6000)).outcome.reason).toBe('reply_does_not_say_it');
    });
  });

  describe('F: starting from POSITION keeps the real position clear', () => {
    it('effects from POSITION include clearTimer position', () => {
      let a = started();
      a = applyTool(a, { tool: 'report_responsive', answer: 'no' }, { now: 1, version: a.version }).state;
      a = applyTool(a, { tool: 'report_breathing', answer: 'not_normal' }, { now: 2, version: a.version }).state;
      expect(a.coach.phase).toBe('POSITION');
      const r = applyTool(a, { tool: 'start_compressions' }, { now: 3, version: a.version });
      expect(r.effects[0]).toEqual({ type: 'clearTimer', id: 'position' });
      expect(r.effects.filter((e) => e.type === 'timer' && e.id === 'position')).toEqual([]);
    });
  });
});

describe('agent gate: never throws on malformed input', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const junk: unknown[] = [null, undefined, 0, 1, 'x', true, [], {}, { type: 5 }, { type: 'NOPE' }, { type: 'INTENT' }, { type: 'TIMER', now: 'x' }];

  it('applyCoachEvent refuses a malformed event and ledgers it', () => {
    for (const e of junk) {
      const a = inCpr();
      const r = applyCoachEvent(a, e as never, 'network');
      expect(r.state.coach).toEqual(a.coach);
      expect(r.state.version).toBe(a.version);
      expect(r.effects).toEqual([]);
      expect(r.state.ledger.at(-1), JSON.stringify(e)).toMatchObject({ accepted: false });
    }
    const a = inCpr();
    expect(applyCoachEvent(a, null as never, 'network').state.ledger.at(-1)).toMatchObject({ reason: 'bad_arguments' });
  });
  it('applyCoachEvent survives a throwing getter and a bad origin', () => {
    const a = inCpr();
    const boom = { type: 'TIMER', id: 'encourage', get now(): number { throw new Error('boom'); } };
    expect(applyCoachEvent(a, boom as never, 'timer').state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'bad_arguments' });
    for (const o of [null, undefined, 'root', 5]) {
      const r = applyCoachEvent(a, { type: 'TIMER', id: 'encourage', now: 2000 }, o as never);
      expect(r.state.coach).toEqual(a.coach);
    }
  });
  it('applyFallbackIntent refuses a bad intent or time and ledgers it', () => {
    const a = inCpr();
    for (const [intent, now] of [[null, 2000], ['NOPE', 2000], [5, 2000], ['YES', 'x'], ['YES', null], ['YES', NaN]] as const) {
      const r = applyFallbackIntent(a, intent as never, now as never);
      expect(r.state.coach).toEqual(a.coach);
      expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'fallback_intent', accepted: false, reason: 'bad_arguments' });
    }
  });
  it('notePlayed and noteCallerSpoke never throw', () => {
    const a = inCpr();
    for (const bad of [null, undefined, 'x', {}, NaN]) {
      expect(notePlayed(a, bad as never, 2000)).toBe(a);
      expect(notePlayed(a, 1, bad as never)).toBe(a);
      expect(notePlayed(bad as never, 1, 2000)).toBe(bad);
      expect(noteCallerSpoke(bad as never, 2000)).toBe(bad);
    }
    // a caller utterance with an unusable time still counts, so earlier replies are superseded (fails safe)
    const b = noteCallerSpoke(a, 'x' as never);
    expect(b.callerSeq).toBe(a.callerSeq + 1);
    expect(b.lastNow).toBe(a.lastNow);
  });
  it('applyTool with no state at all does not throw', () => {
    expect(applyTool(null as never, { tool: 'record', fact: 'x' }, { now: 1, version: 0 }).outcome.reason).toBe('bad_arguments');
  });
  it('a non-numeric ctx.version is bad_arguments, not stale', () => {
    const a = started();
    for (const v of ['0', null, undefined, NaN, {}]) {
      expect(applyTool(a, { tool: 'record', fact: 'x' }, { now: 5, version: v } as never).outcome).toEqual({ accepted: false, reason: 'bad_arguments' });
    }
    expect(applyTool(a, { tool: 'record', fact: 'x' }, { now: 5, version: a.version + 7 }).outcome.reason).toBe('stale');
  });
});

describe('agent gate: round 7 (clock freeze and evidence binding)', () => {
  const inCpr = (): ReturnType<typeof started> => {
    const a = started();
    return rawApplyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const confirmBreathing = () => {
    const a = inCpr();
    const r = rawApplyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };

  describe('a refused call never moves the clock', () => {
    it('an unknown tool with now = 1e15 leaves lastNow alone and the buttons still stop the beat', () => {
      const a = confirmBreathing();
      const r = rawApplyTool(a, { tool: 'give_drugs' } as never, { now: 1e15, version: a.version });
      expect(r.outcome.accepted).toBe(false);
      expect(r.state.lastNow).toBe(a.lastNow);
      const stop = applyCoachEvent(r.state, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 6000 }, 'user');
      expect(stop.state.coach.phase).toBe('RECOVERY');
      expect(stop.state.coach.beatOn).toBe(false);
    });
    it('every kind of refusal leaves lastNow where it was', () => {
      const a = confirmBreathing();
      const cases = [
        rawApplyTool(a, { tool: 'record', fact: 'x' }, { now: 6000, version: a.version - 1 }), // stale
        rawApplyTool(a, { tool: 'restart_cpr' }, { now: 6000, version: a.version }), // wrong phase
        rawApplyTool(a, { tool: 'record', fact: 'x'.repeat(3000) }, { now: 6000, version: a.version }), // bad args
      ];
      for (const r of cases) {
        expect(r.outcome.accepted).toBe(false);
        expect(r.state.lastNow).toBe(a.lastNow);
      }
    });
  });

  describe('an utterance time never moves the clock', () => {
    it('with an utterance stamped 60 s ahead, start_compressions, the position timer and READY all work', () => {
      let a = started();
      a = noteCallerSpoke(a, 60_000);
      expect(a.lastNow).toBe(0);
      expect(rawApplyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).outcome.accepted).toBe(true);
      // position timer and READY
      let b = started();
      b = rawApplyTool(b, { tool: 'report_responsive', answer: 'no' }, { now: 1, version: b.version }).state;
      b = rawApplyTool(b, { tool: 'report_breathing', answer: 'not_normal' }, { now: 2, version: b.version }).state;
      b = noteCallerSpoke(b, 60_000);
      expect(b.coach.phase).toBe('POSITION');
      expect(applyCoachEvent(b, { type: 'TIMER', id: 'position', now: 3000 }, 'timer').state.coach.phase).toBe('CPR');
      expect(applyCoachEvent(b, { type: 'READY', now: 3000 }, 'user').state.coach.phase).toBe('CPR');
    });
  });

  describe('human actions and timers are never refused for the clock', () => {
    it('a user event with an earlier or absurd now is applied at the clamped effective time', () => {
      let a = confirmBreathing(); // lastNow 5000
      const back = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 10 }, 'user');
      expect(back.state.coach.phase).toBe('RECOVERY');
      expect(back.state.lastNow).toBe(5000);
      const far = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 1e15 }, 'user');
      expect(far.state.coach.phase).toBe('RECOVERY');
      expect(far.state.lastNow).toBe(1e15); // no upper clamp: the server's clock is trusted
      const junk = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 'x' } as never, 'user');
      expect(junk.state.coach.phase).toBe('RECOVERY');
      a = applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 1 }, 'timer').state;
      expect(a.coach.phase).toBe('CPR');
    });
    it('RESET and a rolled-back timer are not refused either', () => {
      const a = confirmBreathing();
      expect(applyCoachEvent(a, { type: 'RESET' }, 'user').state.coach.phase).toBe('IDLE');
      expect(applyCoachEvent(a, { type: 'TIMER', id: 'confirm', now: 0 }, 'timer').state.ledger.length).toBe(a.ledger.length);
    });
  });

  describe('tool calls, network events and fallback intents: only going backwards is refused', () => {
    const TEN_MIN = 10 * 60 * 1000;
    it('a tool call far ahead is accepted; only a time before lastNow is refused', () => {
      const a = inCpr();
      expect(rawApplyTool(a, { tool: 'record', fact: 'x' }, { now: a.lastNow + TEN_MIN + 1, version: a.version }).outcome.accepted).toBe(true);
      const back = rawApplyTool(a, { tool: 'record', fact: 'x' }, { now: a.lastNow - 1, version: a.version });
      expect(back.outcome).toEqual({ accepted: false, reason: 'bad_arguments' });
      expect(back.state.lastNow).toBe(a.lastNow);
    });
    it('a network event is refused only when behind', () => {
      const a = inCpr();
      const ahead = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: a.lastNow + TEN_MIN + 1 }, 'network');
      expect(ahead.state.coach.phase).toBe('CONFIRM_AMBULANCE');
      for (const now of [a.lastNow - 1]) {
        const r = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now }, 'network');
        expect(r.state.coach).toEqual(a.coach);
        expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'bad_arguments' });
        expect(r.state.lastNow).toBe(a.lastNow);
      }
    });
    it('a fallback intent follows the same rules', () => {
      const a = inCpr();
      expect(applyFallbackIntent(a, 'TIRED', a.lastNow + TEN_MIN + 1).state.ledger.at(-1)).toMatchObject({ accepted: true });
      for (const now of [a.lastNow - 1]) {
        const r = applyFallbackIntent(a, 'TIRED', now);
        expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'fallback_intent', accepted: false, reason: 'bad_arguments' });
        expect(r.state.lastNow).toBe(a.lastNow);
      }
    });
    it('notePlayed accepts any forward jump', () => {
      const a = inCpr();
      const q = rawApplyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version }).state;
      expect(notePlayed(q, q.confirmation!.id, q.lastNow + TEN_MIN + 1).confirmation!.playedAt).toBe(q.lastNow + TEN_MIN + 1);
    });
  });

  describe('evidence is bound to the recorded utterance', () => {
    const rep = (at: number, seq: number): ReplyEvidence => ({ text: 'he is breathing normally', at, seq, fromCaller: true, verdict: 'clear_yes', confidence: 0.97 });
    const go = (a: ReturnType<typeof started>, r: ReplyEvidence) =>
      rawApplyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: r }, { now: 7000, version: a.version });
    it('refuses when the server never recorded an utterance (callerSeq 0)', () => {
      const a = confirmBreathing();
      expect(a.callerSeq).toBe(0);
      expect(go(a, rep(6000, 0)).outcome).toEqual({ accepted: false, reason: 'reply_superseded' });
    });
    it('refuses when reply.at is not the recorded utterance time, accepts when it is', () => {
      const a = noteCallerSpoke(confirmBreathing(), 6000);
      expect(a.callerAt).toBe(6000);
      expect(go(a, rep(6001, a.callerSeq)).outcome.reason).toBe('reply_superseded');
      expect(go(a, rep(6000, a.callerSeq)).outcome).toEqual({ accepted: true });
    });
    it('refuses when seq is wrong even though the time matches', () => {
      const a = noteCallerSpoke(confirmBreathing(), 6000);
      expect(go(a, rep(6000, a.callerSeq + 1)).outcome.reason).toBe('reply_superseded');
      expect(go(a, rep(6000, a.callerSeq - 1)).outcome.reason).toBe('reply_superseded');
    });
    it('an utterance with an unusable time can never be bound to', () => {
      const a = noteCallerSpoke(confirmBreathing(), NaN);
      expect(a.callerAt).toBeNull();
      expect(go(a, rep(6000, a.callerSeq)).outcome.reason).toBe('reply_superseded');
    });
  });
});

type CoachEventLike = Parameters<typeof applyCoachEvent>[1];

describe('agent gate: round 8 (long idle, field validation)', () => {
  const reachRecovery = () => {
    let a = started();
    a = rawApplyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
    a = rawApplyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version }).state;
    a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 3000 }, 'user').state;
    expect(a.coach.phase).toBe('RECOVERY');
    return a;
  };
  const MIN = 60_000;

  it.each([11, 25])('after %i idle minutes in RECOVERY, restart_cpr by tool works and start_compressions follows', (minutes) => {
    const a = reachRecovery();
    const t = a.lastNow + minutes * MIN;
    const r = rawApplyTool(a, { tool: 'restart_cpr' }, { now: t, version: a.version });
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach.phase).toBe('POSITION');
    const c = rawApplyTool(r.state, { tool: 'start_compressions' }, { now: t + 100, version: r.state.version });
    expect(c.outcome).toEqual({ accepted: true });
    expect(c.state.coach.phase).toBe('CPR');
  });
  it.each([11, 25])('after %i idle minutes, record and the fallback NOT_BREATHING work, then start_compressions', (minutes) => {
    const a = reachRecovery();
    const t = a.lastNow + minutes * MIN;
    expect(rawApplyTool(a, { tool: 'record', fact: 'still waiting' }, { now: t, version: a.version }).outcome.accepted).toBe(true);
    const f = applyFallbackIntent(a, 'NOT_BREATHING', t);
    expect(f.state.coach.phase).toBe('POSITION');
    expect(rawApplyTool(f.state, { tool: 'start_compressions' }, { now: t + 100, version: f.state.version }).state.coach.phase).toBe('CPR');
  });
  it('a human action with an earlier now is applied at max(now, lastNow)', () => {
    let a = started();
    a = rawApplyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
    a = rawApplyTool(a, { tool: 'record', fact: 'x' }, { now: 5000, version: a.version }).state;
    a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 10 }, 'user').state;
    a = applyCoachEvent(a, { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 10 }, 'user').state;
    expect(a.coach.phase).toBe('RECOVERY');
    expect(a.coach.cprMs).toBe(4000); // 5000 (effective) - 1000 (beat start), not 0
  });
  it('a REFUSED call with now = 1e15 changes nothing, and buttons keep working', () => {
    const a = reachRecovery();
    const r = rawApplyTool(a, { tool: 'give_drugs' } as never, { now: 1e15, version: a.version });
    expect(r.state.lastNow).toBe(a.lastNow);
    expect(rawApplyTool(r.state, { tool: 'restart_cpr' }, { now: a.lastNow + 100, version: r.state.version }).outcome.accepted).toBe(true);
  });
  it('a wrongly huge ACCEPTED now makes later tool calls look like rollbacks, but buttons keep working', () => {
    const a = reachRecovery();
    const huge = rawApplyTool(a, { tool: 'record', fact: 'bad clock' }, { now: 1e15, version: a.version }).state;
    expect(rawApplyTool(huge, { tool: 'restart_cpr' }, { now: a.lastNow + 100, version: huge.version }).outcome.reason).toBe('bad_arguments');
    const btn = applyCoachEvent(huge, { type: 'RESUME', now: 5000 }, 'user');
    expect(btn.state.coach.phase).toBe('POSITION');
  });

  describe('applyCoachEvent validates fields', () => {
    const a = () => started();
    it('LANG must carry a known language', () => {
      for (const lang of [undefined, null, 'xx', 5, {}]) {
        const r = applyCoachEvent(a(), { type: 'LANG', lang, now: 5 } as never, 'user');
        expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'bad_arguments' });
        expect(r.state.coach.lang).toBe('en');
      }
      expect(applyCoachEvent(a(), { type: 'LANG', lang: 'hi', now: 5 }, 'user').state.coach.lang).toBe('hi');
    });
    it('NEWS must carry a known line', () => {
      const c = rawApplyTool(a(), { tool: 'start_compressions' }, { now: 1, version: 0 }).state;
      for (const line of [undefined, null, 'GOSSIP', 5]) {
        const r = applyCoachEvent(c, { type: 'NEWS', line, now: 5 } as never, 'network');
        expect(r.state.ledger.at(-1)).toMatchObject({ accepted: false, reason: 'bad_arguments' });
        expect(r.effects).toEqual([]);
      }
      expect(applyCoachEvent(c, { type: 'NEWS', line: 'HOSPITAL_READY', now: 5 }, 'network').effects.length).toBe(1);
    });
  });

  it('a state whose ledger is not an array is not a state', () => {
    const a = started();
    const bad = { ...a, ledger: null } as never;
    expect(() => applyTool(bad, { tool: 'record', fact: 'x' }, { now: 1, version: 0 })).not.toThrow();
    expect(() => applyCoachEvent(bad, { type: 'RESET' }, 'user')).not.toThrow();
    expect(applyTool(bad, { tool: 'record', fact: 'x' }, { now: 1, version: 0 }).outcome.reason).toBe('bad_arguments');
    expect(noteCallerSpoke(bad, 1)).toBe(bad);
  });
});
