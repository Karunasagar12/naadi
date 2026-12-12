import { describe, expect, it } from 'vitest';
import type { ReplyEvidence, StopKind } from '../src/index.js';
import { STOP_MIN_CONFIDENCE, applyTool, initialAgentState, initialState, isHedged, noteCallerSpoke, notePlayed, step } from '../src/index.js';

/**
 * A hedged reply ("I think the ambulance is here") is never evidence for a stop, whatever the confidence.
 * Chosen from the hard-call scoreboard sweep: the one wrong stop at a lower bar was a hedge.
 */

const EN = ['i think', 'i guess', 'maybe', 'perhaps', 'probably', 'might', 'may be', 'not sure', 'seems', 'looks like', 'i hope', 'hopefully', 'should be', 'must be', 'could be'];
const HI = [
  'shayad', 'lagta hai', 'lag raha hai', 'ho sakta hai', 'pata nahi', 'hoga', 'hogi', 'honge',
  'शायद', 'लगता है', 'लग रहा है', 'हो सकता है', 'पता नहीं', 'होगा', 'होगी', 'होंगे',
];

describe('the gate\'s confidence bar', () => {
  it('is 0.75, chosen from the scoreboard sweep', () => {
    expect(STOP_MIN_CONFIDENCE).toBe(0.75);
  });
});

describe('isHedged', () => {
  it.each([...EN, ...HI])('sees the marker "%s"', (m) => {
    expect(isHedged(`yes ${m} he is breathing normally`)).toBe(true);
    expect(isHedged(m)).toBe(true);
  });
  it('is case-insensitive and ignores punctuation around the marker', () => {
    expect(isHedged('Maybe he is breathing')).toBe(true);
    expect(isHedged('he is breathing, I THINK.')).toBe(true);
    expect(isHedged('he is breathing (probably)')).toBe(true);
    expect(isHedged('he is breathing—perhaps')).toBe(true);
  });
  it('allows any spacing inside a phrase', () => {
    expect(isHedged('i   think he is breathing')).toBe(true);
    expect(isHedged('the ambulance lagta  hai aa gayi')).toBe(true);
  });
  it('matches whole words only: no accidents inside other words', () => {
    for (const t of [
      'maybelline', 'mighty', 'mighty fine', 'seemsly', 'perhapsburg', 'shoulder be', 'probablyx', 'hogaya', 'hogayi', 'shayadi', 'thinking', 'i thinking',
      'लगता हैरान', 'होगाया', 'शायदी', 'he is breathing normally', 'the ambulance is here', 'haan saans le rahe hain', 'ambulance aa gayi',
      'एम्बुलेंस आ गई', 'they may beat the traffic', 'breathing normally, i thank you',
    ]) expect(isHedged(t), t).toBe(false);
  });
  it('"hoga/hogi/honge" count only as whole words', () => {
    expect(isHedged('ambulance aa gayi hogi')).toBe(true);
    expect(isHedged('ambulance hogi aa gayi')).toBe(true);
    expect(isHedged('ambulance hogiaa')).toBe(false);
    expect(isHedged('ambulance ahoga')).toBe(false);
  });
  it('is not fooled by a non-string', () => {
    expect(isHedged(undefined as never)).toBe(false);
    expect(isHedged('')).toBe(false);
  });
});

describe('stop_cpr refuses a hedged reply', () => {
  const inCpr = () => {
    const s0 = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
    const a = initialAgentState(s0);
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const asked = (kind: StopKind) => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now: 2000, version: a.version });
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };
  const stopWith = (kind: StopKind, text: string, confidence = 0.99, at = 6000, base = asked(kind)) => {
    const a = noteCallerSpoke(base, at);
    const reply: ReplyEvidence = { text, at, seq: a.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence };
    return applyTool(a, { tool: 'stop_cpr', kind, reply }, { now: at + 500, version: a.version });
  };

  it('hr-302 "I think the ambulance is here" at confidence 0.99 is refused, and the beat keeps running', () => {
    const r = stopWith('crew', 'I think the ambulance is here', 0.99);
    expect(r.outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.state.coach.phase).toBe('CONFIRM_AMBULANCE');
  });

  it('the same sentence without the hedge stops', () => {
    expect(stopWith('crew', 'the ambulance is here').outcome.accepted).toBe(true);
  });

  it.each([...EN, ...HI])('a genuine reply carrying "%s" is refused at confidence 1', (m) => {
    const r = stopWith('breathing', `yes he is breathing normally ${m}`, 1);
    expect(r.outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('is checked after the confidence bar and before the "says it" check', () => {
    expect(stopWith('breathing', 'I think he is breathing normally', 0.5).outcome.reason).toBe('low_confidence');
    expect(stopWith('breathing', 'I think yes', 0.99).outcome.reason).toBe('reply_is_hedged');
    expect(stopWith('breathing', 'he is breathing normally', 0.74).outcome.reason).toBe('low_confidence');
  });

  it('a confidence at the new bar passes the bar check', () => {
    expect(stopWith('breathing', 'he is breathing normally', 0.75).outcome.accepted).toBe(true);
  });

  it('is a content refusal: it uses the one retry and can lead to pointToButtons', () => {
    const base = asked('breathing');
    let a = noteCallerSpoke(base, 6000);
    const ev = (text: string, at: number): ReplyEvidence => ({ text, at, seq: a.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: 0.99 });
    let r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: ev('maybe he is breathing normally', 6000) }, { now: 6500, version: a.version });
    expect(r.outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    expect(r.outcome.pointToButtons).toBeUndefined();
    expect(r.state.confirmation!.refusals).toBe(1);
    // the one retry: a new question, a new utterance, hedged again
    const again = applyTool(r.state, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 8000, version: r.state.version });
    expect(again.outcome.accepted).toBe(true);
    a = notePlayed(again.state, again.state.confirmation!.id, 9000);
    a = noteCallerSpoke(a, 9500);
    r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: ev('probably he is breathing normally', 9500) }, { now: 10000, version: a.version });
    expect(r.outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged', pointToButtons: true });
  });

  it('repeating the same hedged stop on the same utterance does not use up the retry', () => {
    const base = noteCallerSpoke(asked('breathing'), 6000);
    const reply: ReplyEvidence = { text: 'maybe he is breathing normally', at: 6000, seq: base.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: 0.99 };
    const r1 = applyTool(base, { tool: 'stop_cpr', kind: 'breathing', reply }, { now: 6500, version: base.version });
    const r2 = applyTool(r1.state, { tool: 'stop_cpr', kind: 'breathing', reply }, { now: 6600, version: r1.state.version });
    expect(r2.outcome.reason).toBe('reply_is_hedged');
    expect(r2.state.confirmation!.refusals).toBe(1);
  });
});
