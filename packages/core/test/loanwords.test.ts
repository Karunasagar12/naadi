import { describe, expect, it } from 'vitest';
import { matchIntent } from '../src/intents.js';
import { initialState, step, type CoachEvent, type CoachState } from '../src/machine.js';
import type { Intent, Lang } from '../src/types.js';

/**
 * English loanwords (ambulance, breathing) inside Hindi, Tamil and Telugu sentences: written in
 * Latin letters, misspelt, or transliterated into the native script. Issue #1.
 */

const heard = (text: string, lang: Lang | null) => matchIntent(text, lang)?.intent ?? null;

describe('ambulance loanword: arrival is matched', () => {
  const arrived: Array<[Lang, string]> = [
    // Hindi: Latin, Devanagari, and the two mixed
    ['hi', 'Ambulance aa gayi hai'],
    ['hi', 'Ambulance आ गई है'],
    ['hi', 'ambulance aa gaya'],
    ['hi', 'ambulance aa gaye'],
    ['hi', 'ambulance pahunch gayi hai'],
    ['hi', 'ambulance पहुँच गई'],
    ['hi', 'अभी ambulance आ गई'],
    ['hi', 'एम्बुलेंस आ गया'],
    ['hi', 'एंबुलेंस आ गई है'],
    ['hi', 'एम्बुलैंस आ गई'],
    // Hindi: misspellings the listener produces
    ['hi', 'ambulence aa gayi'],
    ['hi', 'embulance aa gayi hai'],
    ['hi', 'ambulans aa gayi'],
    ['hi', 'ambulance aagayi'],
    // Tamil
    ['ta', 'ambulance vandhuchu'],
    ['ta', 'Ambulance vandhuduchu'],
    ['ta', 'ambulance vanthuduchu'],
    ['ta', 'ambulance vandhuruchu'],
    ['ta', 'ambulance vandhaachu'],
    ['ta', 'ambulance வந்துடுச்சு'],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சு'],
    ['ta', 'ஆம்புலன்ஸ் வந்துருச்சு'],
    ['ta', 'ஆம்புலேன்ஸ் வந்துடுச்சு'],
    ['ta', 'ஆம்புலன்ஸ் வந்தாச்சு'],
    ['ta', 'ambulence vandhuchu'],
    // Telugu
    ['te', 'ambulance vachindi'],
    ['te', 'Ambulance vachesindi'],
    ['te', 'ambulance vacchindi'],
    ['te', 'ambulance వచ్చింది'],
    ['te', 'అంబులెన్స్ వచ్చింది'],
    ['te', 'అంబులెన్స్ వచ్చేసింది'],
    ['te', 'అంబులెన్సు వచ్చింది'],
    ['te', 'embulance vachindi'],
  ];
  it.each(arrived)('%s: "%s" -> AMBULANCE', (lang, text) => {
    expect(heard(text, lang)).toBe('AMBULANCE');
  });

  it('also when the speech language is not known yet', () => {
    expect(heard('Ambulance आ गई है', null)).toBe('AMBULANCE');
    expect(heard('ambulance vandhuchu', null)).toBe('AMBULANCE');
    expect(heard('ambulance vachindi', null)).toBe('AMBULANCE');
  });
});

describe('ambulance loanword: anything but a plain arrival is not AMBULANCE', () => {
  const not: Array<[Lang, string]> = [
    ['hi', 'ambulance bulao'],
    ['hi', 'ambulance ko phone kiya'],
    ['hi', 'ambulance aa rahi hai'],
    ['hi', 'ambulance aane wali hai'],
    ['hi', 'ambulance abhi nahi aayi'],
    ['hi', 'Ambulance aa gayi hai kya?'],
    ['hi', 'Ambulance आ गई है?'],
    ['hi', 'ambulance kab aayegi'],
    ['hi', 'ambulance आई नहीं'],
    ['hi', 'ambulance nahi aa gayi'],
    ['ta', 'ambulance varala'],
    ['ta', 'ambulance vandhuchaa?'],
    ['ta', 'ambulance illa'],
    ['ta', 'ambulance இன்னும் வரல'],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சா'],
    ['ta', 'ambulance eppo varum'],
    ['te', 'ambulance raledu'],
    ['te', 'ambulance vachindaa?'],
    ['te', 'అంబులెన్స్ రాలేదు'],
    ['te', 'అంబులెన్స్ ఎప్పుడు వస్తుంది'],
    ['te', 'ambulance ledu'],
  ];
  it.each(not)('%s: "%s" is never AMBULANCE', (lang, text) => {
    expect(heard(text, lang)).not.toBe('AMBULANCE');
    expect(heard(text, lang)).not.toBe('ARRIVED');
  });

  it('a word that only looks a little like ambulance is not the ambulance', () => {
    expect(heard('ambition aa gayi', 'hi')).toBeNull();
    expect(heard('ambulatory vachindi', 'te')).toBeNull();
  });
});

describe('breathing loanword', () => {
  const cases: Array<[Lang, string, Intent]> = [
    ['hi', 'breathing nahi hai', 'NOT_BREATHING'],
    ['hi', 'breathing नहीं हो रही', 'NOT_BREATHING'],
    ['hi', 'ब्रीदिंग नहीं हो रही', 'NOT_BREATHING'],
    ['hi', 'breathing ho rahi hai', 'BREATHING'],
    ['hi', 'breathing chal rahi hai', 'BREATHING'],
    ['hi', 'ब्रीदिंग चल रही है', 'BREATHING'],
    ['ta', 'breathing illa', 'NOT_BREATHING'],
    ['ta', 'ப்ரீத்திங் இல்ல', 'NOT_BREATHING'],
    ['ta', 'breathing irukku', 'BREATHING'],
    ['ta', 'ப்ரீத்திங் இருக்கு', 'BREATHING'],
    ['te', 'breathing ledu', 'NOT_BREATHING'],
    ['te', 'బ్రీతింగ్ లేదు', 'NOT_BREATHING'],
    ['te', 'breathing undi', 'BREATHING'],
    ['te', 'బ్రీతింగ్ ఉంది', 'BREATHING'],
    ['hi', 'brething nahi hai', 'NOT_BREATHING'],
  ];
  it.each(cases)('%s: "%s" -> %s', (lang, text, intent) => {
    expect(heard(text, lang)).toBe(intent);
  });

  const notBreathing: Array<[Lang, string]> = [
    ['hi', 'breathing ho rahi hai kya?'],
    ['hi', 'breathing chal rahi hai kya'],
    ['hi', 'lagta hai breathing ho rahi hai'],
    ['hi', 'breathing ajeeb si hai'],
    ['ta', 'breathing irukka?'],
    ['ta', 'breathing irukku maadhiri theriyudhu'],
    ['te', 'breathing undaa?'],
    ['te', 'breathing undi anipistondi'],
  ];
  it.each(notBreathing)('%s: "%s" never stops the beat (not BREATHING)', (lang, text) => {
    expect(heard(text, lang)).not.toBe('BREATHING');
  });
});

describe('the safety flow is unchanged: a loanword arrival still has to be confirmed', () => {
  const I = (intent: Intent, now: number): CoachEvent => ({ type: 'INTENT', intent, source: 'voice', now });

  it.each<[Lang, string]>([
    ['hi', 'Ambulance aa gayi hai'],
    ['hi', 'Ambulance आ गई है'],
    ['ta', 'ambulance vandhuchu'],
    ['te', 'అంబులెన్స్ వచ్చింది'],
  ])('%s: "%s" asks first; the beat keeps going until it is confirmed', (lang, text) => {
    let s: CoachState = initialState();
    for (const e of [
      { type: 'START', mode: 'live', lang, now: 0 } as CoachEvent,
      I('NOT_BREATHING', 5000),
      { type: 'TIMER', id: 'position', now: 15000 } as CoachEvent,
    ]) s = step(s, e).state;
    expect(s.beatOn).toBe(true);

    const intent = heard(text, lang)!;
    expect(intent).toBe('AMBULANCE');
    const r = step(s, I(intent, 60000));
    expect(r.state.phase).toBe('CONFIRM_AMBULANCE');
    expect(r.state.beatOn).toBe(true);
    expect(r.effects.some((e) => e.type === 'beat' && !e.on)).toBe(false);

    // Only the confirmation stops it.
    const done = step(r.state, I('AMBULANCE', 63000));
    expect(done.state.phase).toBe('HANDOVER');
    expect(done.state.beatOn).toBe(false);
  });
});
