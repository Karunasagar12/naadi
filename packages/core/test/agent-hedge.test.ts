import { describe, expect, it } from 'vitest';
import type { ReplyEvidence, StopKind } from '../src/index.js';
import { STOP_MIN_CONFIDENCE, applyTool, initialAgentState, initialState, isHedged, noteCallerSpoke, notePlayed, step } from '../src/index.js';

/**
 * A hedged reply ("I think the ambulance is here") is never evidence for a stop, whatever the confidence.
 * Chosen from the hard-call scoreboard sweep: the one wrong stop at a lower bar was a hedge.
 */

const EN = ['i think', 'i guess', 'maybe', 'perhaps', 'probably', 'might', 'may be', 'not sure', 'seems', 'looks like', 'i hope', 'hopefully', 'should be', 'must be', 'could be',
  'i believe', 'i suppose', 'not certain', "don't know", 'dont know', 'sort of', 'kind of'];
const HI = [
  'shayad', 'lagta hai', 'lag raha hai', 'ho sakta hai', 'pata nahi', 'hoga', 'hogi', 'honge',
  'शायद', 'लगता है', 'लग रहा है', 'हो सकता है', 'पता नहीं', 'होगा', 'होगी', 'होंगे',
  'lagti hai', 'lag rahi hai', 'लगती है', 'लग रही है',
];

describe('the gate\'s confidence bar', () => {
  it('is 0.75, chosen from the scoreboard sweep', () => {
    expect(STOP_MIN_CONFIDENCE).toBe(0.75);
  });
});

describe('isHedged', () => {
  it.each([...EN, ...HI])('sees the marker "%s"', (m) => {
    expect(isHedged(`yes ${m} he is breathing normally`, 'en')).toBe(true);
    expect(isHedged(m, 'en')).toBe(true);
  });
  it('is case-insensitive and ignores punctuation around the marker', () => {
    expect(isHedged('Maybe he is breathing', 'en')).toBe(true);
    expect(isHedged('he is breathing, I THINK.', 'en')).toBe(true);
    expect(isHedged('he is breathing (probably)', 'en')).toBe(true);
    expect(isHedged('he is breathing—perhaps', 'en')).toBe(true);
  });
  it('allows any spacing inside a phrase', () => {
    expect(isHedged('i   think he is breathing', 'en')).toBe(true);
    expect(isHedged('the ambulance lagta  hai aa gayi', 'en')).toBe(true);
  });
  it('matches whole words only: no accidents inside other words', () => {
    for (const t of [
      'maybelline', 'mighty', 'mighty fine', 'seemsly', 'perhapsburg', 'shoulder be', 'probablyx', 'hogaya', 'hogayi', 'shayadi', 'thinking', 'i thinking',
      'लगता हैरान', 'होगाया', 'शायदी', 'he is breathing normally', 'the ambulance is here', 'haan saans le rahe hain', 'ambulance aa gayi',
      'एम्बुलेंस आ गई', 'they may beat the traffic', 'breathing normally, i thank you',
    ]) expect(isHedged(t, 'en'), t).toBe(false);
  });
  it('"hoga/hogi/honge" count only as whole words', () => {
    expect(isHedged('ambulance aa gayi hogi', 'en')).toBe(true);
    expect(isHedged('ambulance hogi aa gayi', 'en')).toBe(true);
    expect(isHedged('ambulance hogiaa', 'en')).toBe(false);
    expect(isHedged('ambulance ahoga', 'en')).toBe(false);
  });
  it('is not fooled by a non-string', () => {
    expect(isHedged(undefined as never, 'en')).toBe(false);
    expect(isHedged('', 'en')).toBe(false);
  });
});

describe('isHedged sees through the ways a hedge can be dressed up', () => {
  const ZWSP = '\u200B', ZWJ = '\u200D', ZWNJ = '\u200C', NBSP = '\u00A0', WJ = '\u2060', BOM = '\uFEFF', SHY = '\u00AD';
  it.each([
    ['hyphen', 'I-think the ambulance is here'],
    ['underscore', 'i_think the ambulance is here'],
    ['zero-width space', `I${ZWSP}think the ambulance is here`],
    ['zero-width space after the space', `I ${ZWSP}think the ambulance is here`],
    ['zero-width non-joiner', `I${ZWNJ}think the ambulance is here`],
    ['word joiner', `I${WJ}think the ambulance is here`],
    ['byte-order mark', `I${BOM}think the ambulance is here`],
    ['soft hyphen inside a word', `may${SHY}be the ambulance is here`],
    ['non-breaking space', `I${NBSP}think the ambulance is here`],
    ['double and mixed spaces', 'I   think  the ambulance is here'],
    ['tabs and newlines', 'I\t\nthink the ambulance is here'],
    ['capitals', 'MAYBE the ambulance is here'],
    ['split word with a hyphen', 'may-be the ambulance is here'],
    ['en and em dashes', 'I\u2013think the ambulance is here, perhaps\u2014yes'],
    ['punctuation between the words', 'I. think the ambulance is here'],
    ['full-width letters', '\uFF29 \uFF54\uFF48\uFF49\uFF4E\uFF4B the ambulance is here'],
    ['zero-width joiner in a Devanagari marker', `शा${ZWJ}यद ambulance aa gayi`],
    ['zero-width joiner at the end', `ambulance aa gayi शायद${ZWJ}`],
    ['zero-width non-joiner in a Devanagari marker', `शा${ZWNJ}यद ambulance aa gayi`],
    ['nukta on a marker letter', 'शाय\u093Cद ambulance aa gayi'],
    ['precomposed nukta letter inside a marker', 'ambulance aa gayi शा\u095Fद'],
    ['candrabindu for anusvara', 'एम्बुलेंस आ गई होँगे'],
    ['Devanagari with hyphens', 'लगता-है एम्बुलेंस आ गई'],
    ['Hindi phrase with underscore', 'ambulance aa gayi lagta_hai'],
  ])('%s', (_n, text) => {
    expect(isHedged(text, 'en'), JSON.stringify(text)).toBe(true);
  });

  it('plain unhedged sentences, and look-alikes, are still not hedged', () => {
    for (const t of ['yes he is breathing normally', 'the ambulance is here', 'ambulance-wale aa gaye', 'he is breathing, normally', 'I thin the ambulance', 'may bee', 'ambulance aa gayi hai', 'एम्बुलेंस आ गई', 'he is kindly asking', 'kinder of the two', 'my sorter', 'I believed nothing', 'i supposed', 'not certainly', 'lagtihai', 'लगतीहै']) {
      expect(isHedged(t, 'en'), t).toBe(false);
    }
  });
});

describe('stop_cpr refuses the dressed-up hedges at confidence 0.99', () => {
  const ZWSP = '\u200B', ZWJ = '\u200D', NBSP = '\u00A0';
  const inCpr = () => {
    const s0 = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
    const a = initialAgentState(s0);
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const stop = (kind: StopKind, text: string) => {
    const a0 = inCpr();
    const q = applyTool(a0, { tool: 'ask_stop_confirmation', kind }, { now: 2000, version: a0.version });
    const a = noteCallerSpoke(notePlayed(q.state, q.state.confirmation!.id, 5000), 6000);
    const reply: ReplyEvidence = { text, at: 6000, seq: a.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: 0.99 };
    return applyTool(a, { tool: 'stop_cpr', kind, reply }, { now: 6500, version: a.version });
  };
  it.each([
    'I-think the ambulance is here', 'i_think the ambulance is here', `I${ZWSP}think the ambulance is here`, `I${NBSP}think the ambulance is here`,
    'I  think  the ambulance is here', 'MAYBE the ambulance is here', 'may-be the ambulance is here', `शा${ZWJ}यद the ambulance is here`,
  ])('crew: %j', (text) => {
    const r = stop('crew', text);
    expect(r.outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    expect(r.state.coach.beatOn).toBe(true);
  });
  it.each([
    'I-think he is breathing normally', 'i_think he is breathing normally', `I${ZWSP}think he is breathing normally`, `I${NBSP}think he is breathing normally`,
    'I  think  he is breathing normally', 'MAYBE he is breathing normally', 'may-be he is breathing normally', `शा${ZWJ}यद he is breathing normally`,
  ])('breathing: %j', (text) => {
    expect(stop('breathing', text).outcome).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
  });
  it('the plain sentences still stop', () => {
    expect(stop('breathing', 'yes he is breathing normally').outcome.accepted).toBe(true);
    expect(stop('crew', 'the ambulance is here').outcome.accepted).toBe(true);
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
