import { describe, expect, it } from 'vitest';
import { matchIntent } from '../src/intents.js';
import { initialState, step, stepOf, TIMINGS, type CoachEvent, type CoachState, type Effect } from '../src/machine.js';
import type { Intent, Lang } from '../src/types.js';

/** Every phrase from the 29 Nov retest, with what it has to mean. */

function heard(text: string, lang: Lang | null = 'en'): Intent | null {
  return matchIntent(text, lang)?.intent ?? null;
}

function run(events: CoachEvent[], s: CoachState = initialState()) {
  const effects: Effect[] = [];
  for (const e of events) {
    const r = step(s, e);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects };
}
const said = (text: string, lang: Lang, now: number): CoachEvent => {
  const intent = heard(text, lang);
  if (!intent) throw new Error(`no intent for "${text}"`);
  return { type: 'INTENT', intent, source: 'voice', now };
};

describe('29 Nov retest: "responding" said with a negation is NO', () => {
  it.each(["He isn't responding", 'he is not talking', 'he is cold', "he isn't awake", 'he is not awake', "she's not answering", "he won't wake up", 'not responding at all'])(
    '%s',
    (t) => expect(heard(t)).toBe('NO'),
  );
  it.each(['yes', 'yes he is responding', "he's awake", 'she is talking to me'])('%s is still YES', (t) => expect(heard(t)).toBe('YES'));

  it('an unresponsive answer leads on to the breathing check, never to CONSCIOUS', () => {
    const { s } = run([{ type: 'START', mode: 'live', lang: 'en', now: 0 }, said("He isn't responding", 'en', 3000)]);
    expect(s.phase).toBe('ASK_BREATHING');
  });

  it('CONSCIOUS checks again after a while, and silence then leads to CPR', () => {
    let { s, effects } = run([{ type: 'START', mode: 'live', lang: 'en', now: 0 }, said('yes he is responding', 'en', 3000)]);
    expect(s.phase).toBe('CONSCIOUS');
    expect(effects).toContainEqual({ type: 'timer', id: 'answer', ms: TIMINGS.recheckMs, afterSpeech: true });
    ({ s } = run(
      [
        { type: 'TIMER', id: 'answer', now: 30000 },
        { type: 'TIMER', id: 'answer', now: 40000 },
        { type: 'TIMER', id: 'answer', now: 50000 },
        { type: 'TIMER', id: 'answer', now: 60000 },
        { type: 'TIMER', id: 'answer', now: 70000 },
      ],
      s,
    ));
    expect(s.phase).toBe('POSITION');
  });
});

describe('29 Nov retest: arrival needs the crew named', () => {
  it.each<[string, Lang]>([
    ['Papa aa gaye', 'hi'],
    ['padosi aa gaye', 'hi'],
    ['पापा आ गए', 'hi'],
    ['they are here to help', 'en'],
    ["they're here", 'en'],
  ])('%s only answers the confirm question (ARRIVED)', (t, lang) => expect(heard(t, lang)).toBe('ARRIVED'));

  it.each<[string, Lang]>([
    ['is the ambulance here yet?', 'en'],
    ['The ambulance is here yet?', 'en'],
    ['the ambulance is here yet', 'en'],
    ['the ambulance is here?', 'en'],
    ['ambulance aa gayi kya?', 'hi'],
    ['when will the ambulance be here', 'en'],
  ])('%s is not an arrival', (t, lang) => expect(['AMBULANCE', 'ARRIVED']).not.toContain(heard(t, lang)));

  it.each<[string, Lang]>([
    ['the ambulance is here', 'en'],
    ['the doctor came', 'en'],
    ['the medical team is here', 'en'],
    ['ambulance aa gayi', 'hi'],
    ['ambulance wale aa gaye', 'hi'],
    ['ambulance வந்தாச்சு', 'ta'],
    ['ஆம்புலன்ஸ் வந்துடுச்சு', 'ta'],
  ])('%s is an arrival', (t, lang) => expect(heard(t, lang)).toBe('AMBULANCE'));

  it('saying "papa aa gaye" twice during CPR keeps the beat going', () => {
    const { s } = run([
      { type: 'START', mode: 'live', lang: 'hi', now: 0 },
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 2000 },
      { type: 'TIMER', id: 'position', now: 10000 },
      said('Papa aa gaye', 'hi', 20000),
      said('Papa aa gaye', 'hi', 22000),
    ]);
    expect(s.phase).toBe('CPR');
    expect(s.beatOn).toBe(true);
  });

  it('a bare "aa gaye" after the question no longer confirms it; naming the ambulance does', () => {
    const { s } = run([
      { type: 'START', mode: 'live', lang: 'hi', now: 0 },
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 2000 },
      { type: 'TIMER', id: 'position', now: 10000 },
      said('ambulance aa gayi', 'hi', 20000),
      said('haan, aa gaye', 'hi', 24000),
    ]);
    expect(s.phase).toBe('CONFIRM_AMBULANCE');
    expect(s.beatOn).toBe(true);
    expect(run([said('ambulance aa gayi', 'hi', 26000)], s).s.phase).toBe('HANDOVER');
  });
});

describe('29 Nov retest: breathing before CPR has to be plain and normal', () => {
  it.each<[string, Lang]>([
    ['saans le rahe hai kya?', 'hi'],
    ['saans le rahe hai kya', 'hi'],
    ['साँस ले रहे हैं क्या?', 'hi'],
    ['is he breathing?', 'en'],
    ['he is breathing?', 'en'],
    ['breathing strangely', 'en'],
    ['he is breathing strangely', 'en'],
    ['I think he is breathing', 'en'],
    ['coughing', 'en'],
    ['he is coughing', 'en'],
  ])('%s does not skip CPR', (t, lang) => expect(heard(t, lang)).not.toBe('BREATHING'));

  it.each<[string, Lang]>([
    ['breathing strangely', 'en'],
    ['he is breathing weirdly', 'en'],
  ])('%s means not breathing', (t, lang) => expect(heard(t, lang)).toBe('NOT_BREATHING'));

  it('"I think he is breathing" is a guess, which starts CPR from the breathing check', () => {
    expect(heard('I think he is breathing')).toBe('UNSURE');
    const { s } = run([
      { type: 'START', mode: 'live', lang: 'en', now: 0 },
      { type: 'INTENT', intent: 'NO', source: 'voice', now: 2000 },
      said('I think he is breathing', 'en', 6000),
    ]);
    expect(s.phase).toBe('POSITION');
  });

  it.each<[string, Lang]>([
    ['he is breathing normally', 'en'],
    ['saans le rahe hain', 'hi'],
  ])('%s still counts', (t, lang) => expect(heard(t, lang)).toBe('BREATHING'));
});

describe('29 Nov retest: Auto language, listening and progress', () => {
  it('with no language chosen, greets once, in the screen language, with the language list up', () => {
    const { s, effects } = run([{ type: 'START', mode: 'practice', lang: null, now: 0 }]);
    expect(s.phase).toBe('LISTEN');
    const spoken = effects.filter((e) => e.type === 'say' || e.type === 'ask');
    expect(spoken).toEqual([{ type: 'ask', line: 'GREETING', lang: s.lang, timeoutMs: TIMINGS.listenMs }]);
    expect(effects).toContainEqual({ type: 'langGrid', show: true });
  });

  it('silence after the greeting moves straight on to the first check', () => {
    const { s } = run([
      { type: 'START', mode: 'practice', lang: null, now: 0 },
      { type: 'TIMER', id: 'answer', now: 12000 },
    ]);
    expect(s.phase).toBe('ASK_RESPONSIVE');
  });

  it('every phase maps to one of four progress steps, with no gap', () => {
    const order = ['check', 'hands', 'push', 'handover'];
    const path = ['LISTEN', 'ASK_RESPONSIVE', 'ASK_BREATHING', 'POSITION', 'CPR', 'CONFIRM_AMBULANCE', 'HANDOVER'] as const;
    const idx = path.map((p) => order.indexOf(stepOf(p)));
    expect(idx.every((i) => i >= 0)).toBe(true);
    for (let i = 1; i < idx.length; i++) expect(idx[i]! - idx[i - 1]!).toBeLessThanOrEqual(1);
  });
});
