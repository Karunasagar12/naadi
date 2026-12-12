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

/** Review of PR #14: words and forms that must never stop, or even start to stop, the beat. */
describe('review regressions: never BREATHING or AMBULANCE', () => {
  const notBreathing: Array<[Lang, string]> = [
    // near-spellings of "breathing" are different words
    ['hi', 'heart beating chal rahi hai'],
    ['hi', 'beating ho rahi hai'],
    ['ta', 'beating irukku'],
    ['te', 'beating undi'],
    ['hi', 'breaking ho rahi hai'],
    ['hi', 'treating chal rahi hai'],
    ['hi', 'creating ho rahi hai'],
    // partial, weak, past, future, asked
    ['hi', 'breathing thodi thodi ho rahi hai'],
    ['hi', 'breathing halki halki chal rahi hai'],
    ['ta', 'breathing konjam irukku'],
    ['ta', 'breathing kammiya irukku'],
    ['te', 'breathing koncham undi'],
    ['hi', 'breathing ho rahi thi'],
    ['hi', 'breathing ho rahi hai na'],
    ['hi', 'breathing shuru ho jayegi'],
    ['hi', 'ब्रीदिंग शुरू हो जाएगी'],
    ['ta', 'ப்ரீத்திங் இருக்குமா'],
    // native script and misspellings go through the same negation and abnormal checks
    ['hi', 'not ब्रीदिंग हो रही है'],
    ['hi', 'ब्रीदिंग not हो रही है'],
    ['hi', 'brething weird ho rahi hai'],
  ];
  it.each(notBreathing)('%s: "%s" is not BREATHING', (lang, text) => {
    expect(heard(text, lang)).not.toBe('BREATHING');
  });

  it.each<[Lang, string]>([
    ['hi', 'breathing thodi thodi ho rahi hai'],
    ['hi', 'breathing halki halki chal rahi hai'],
    ['ta', 'breathing konjam irukku'],
    ['ta', 'breathing kammiya irukku'],
    ['te', 'breathing koncham undi'],
    ['hi', 'not ब्रीदिंग हो रही है'],
    ['hi', 'brething weird ho rahi hai'],
  ])('%s: weak or negated "%s" is NOT_BREATHING', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
  });

  const notAmbulance: Array<[Lang, string]> = [
    ['hi', 'ambulance ka phone aaya'],
    ['hi', 'ambulance se message aaya'],
    ['ta', 'ambulance-ku call vandhuchu'],
    ['te', 'ambulance nunchi call vachindi'],
    ['hi', 'ambulance pahunch rahi hai'],
    ['hi', 'ambulance पहुंच रही है'],
    ['hi', 'ambulance 5 minute mein pahunch jayegi'],
    ['hi', 'ambulance पहुंचने वाली है'],
    ['hi', 'ambulance aa gayi to batana'],
    ['hi', 'ambulance aayi thi kal'],
    ['hi', 'ambulance ko bulaane aaya'],
  ];
  it.each(notAmbulance)('%s: "%s" is not AMBULANCE or ARRIVED', (lang, text) => {
    const i = heard(text, lang);
    expect(i).not.toBe('AMBULANCE');
    expect(i).not.toBe('ARRIVED');
  });

  it('still matches the real transcripts and completed forms', () => {
    for (const t of ['Ambulance aa gayi hai', 'Ambulance आ गई है', 'ambulance pahunch gayi', 'ambulance पहुंच गई है']) expect(heard(t, 'hi')).toBe('AMBULANCE');
  });

  it('no typo tolerance on beat-stopping words, only listed spellings', () => {
    expect(heard('ambulanxe aa gayi', 'hi')).toBeNull();
    expect(heard('breathinq ho rahi hai', 'hi')).toBeNull();
    expect(heard('brething ho rahi hai', 'hi')).toBe('BREATHING');
    expect(heard('breathing ho rahi hai', 'hi')).toBe('BREATHING');
  });

  it('keeps main\'s order: breathing and ambulance in one sentence is AMBULANCE', () => {
    expect(heard('breathing ho rahi hai, ambulance aa gayi', 'hi')).toBe('AMBULANCE');
  });
});

describe('review regressions: transcripts never reach RECOVERY or HANDOVER through step()', () => {
  const sentences: Array<[Lang, string]> = [
    ['hi', 'heart beating chal rahi hai'], ['hi', 'beating ho rahi hai'], ['ta', 'beating irukku'], ['te', 'beating undi'],
    ['hi', 'breaking ho rahi hai'], ['hi', 'treating chal rahi hai'], ['hi', 'creating ho rahi hai'],
    ['hi', 'breathing thodi thodi ho rahi hai'], ['hi', 'breathing halki halki chal rahi hai'], ['ta', 'breathing konjam irukku'],
    ['ta', 'breathing kammiya irukku'], ['te', 'breathing koncham undi'], ['hi', 'breathing ho rahi thi'], ['hi', 'breathing ho rahi hai na'],
    ['hi', 'breathing shuru ho jayegi'], ['hi', 'ब्रीदिंग शुरू हो जाएगी'], ['ta', 'ப்ரீத்திங் இருக்குமா'],
    ['hi', 'not ब्रीदिंग हो रही है'], ['hi', 'ब्रीदिंग not हो रही है'], ['hi', 'brething weird ho rahi hai'],
    ['hi', 'ambulance ka phone aaya'], ['hi', 'ambulance se message aaya'], ['ta', 'ambulance-ku call vandhuchu'], ['te', 'ambulance nunchi call vachindi'],
    ['hi', 'ambulance pahunch rahi hai'], ['hi', 'ambulance पहुंच रही है'], ['hi', 'ambulance 5 minute mein pahunch jayegi'],
    ['hi', 'ambulance पहुंचने वाली है'], ['hi', 'ambulance aa gayi to batana'], ['hi', 'ambulance aayi thi kal'],
  ];
  it.each(sentences)('%s: "%s"', (lang, text) => {
    let s: CoachState = initialState();
    for (const e of [
      { type: 'START', mode: 'live', lang, now: 0 } as CoachEvent,
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 5000 } as CoachEvent,
      { type: 'TIMER', id: 'position', now: 15000 } as CoachEvent,
    ]) s = step(s, e).state;
    const intent = heard(text, lang);
    let now = 60000;
    // Said twice, as a rescuer repeating themselves would: even a "yes" in a row never gets past the confirmation by speech alone.
    for (let i = 0; i < 2 && intent; i++, now += 3000) {
      const r = step(s, { type: 'INTENT', intent, source: 'voice', now });
      s = r.state;
      expect(s.phase, `after "${text}" -> ${intent}`).not.toBe('RECOVERY');
      expect(s.phase).not.toBe('HANDOVER');
      expect(s.beatOn).toBe(true);
    }
  });
});

/** Re-review of PR #14: presumptions, unrelated nouns and conditionals must not confirm. */
describe('second review regressions', () => {
  const sentences: Array<[Lang, string]> = [
    ['hi', 'ambulance आ चुकी होगी'],
    ['hi', 'ambulance aa chuki hogi'],
    ['hi', 'ambulance aa gayi hogi'],
    ['hi', 'ambulance aa gayi lagta hai'],
    ['hi', 'breathing machine chal rahi hai'],
    ['hi', 'breathing ki machine chal rahi hai'],
    ['hi', 'agar breathing ho rahi hai to'],
    ['hi', 'अगर breathing हो रही है तो'],
    ['hi', 'breathing kaise ho rahi hai'],
    ['hi', 'breathing kyun ho rahi hai'],
    ['hi', 'ब्रीदिंग कैसे हो रही है'],
    ['ta', 'breathing irundhaa irukku'],
    ['ta', 'breathing enna irukku'],
    ['te', 'breathing unte undi'],
    ['te', 'breathing ela undi'],
  ];
  it.each(sentences)('%s: "%s" does not confirm', (lang, text) => {
    const i = heard(text, lang);
    expect(i).not.toBe('BREATHING');
    expect(i).not.toBe('AMBULANCE');
    expect(i).not.toBe('ARRIVED');
  });

  it.each(sentences)('%s: "%s" never reaches RECOVERY or HANDOVER from active CPR', (lang, text) => {
    let s: CoachState = initialState();
    for (const e of [
      { type: 'START', mode: 'live', lang, now: 0 } as CoachEvent,
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 5000 } as CoachEvent,
      { type: 'TIMER', id: 'position', now: 15000 } as CoachEvent,
    ]) s = step(s, e).state;
    const intent = heard(text, lang);
    for (let i = 0, now = 60000; i < 2 && intent; i++, now += 3000) {
      s = step(s, { type: 'INTENT', intent, source: 'voice', now }).state;
      expect(['RECOVERY', 'HANDOVER']).not.toContain(s.phase);
      expect(s.beatOn).toBe(true);
    }
  });

  it('plain present forms and particles still work', () => {
    expect(heard('breathing ab ho rahi hai', 'hi')).toBe('BREATHING');
    expect(heard('ab breathing bhi chal rahi hai', 'hi')).toBe('BREATHING');
    expect(heard('ambulance aa gayi hai', 'hi')).toBe('AMBULANCE');
  });
});

/**
 * The loanword path must be no more permissive than main's native-word path. `main` below is what
 * main (commit a899b38, before this PR) returned for the native sentence, recorded from its build
 * (see the PR body); it is a fixture, not a live call, so it cannot drift with this branch.
 */
describe('parity with main\'s native-word path', () => {
  const stops = (i: Intent | null) => i === 'BREATHING' || i === 'AMBULANCE' || i === 'ARRIVED';
  const pairs: Array<[Lang, string, string, Intent | null]> = [
    ['hi', 'ambulance aa chuki hogi', 'एम्बुलेंस आई होगी', 'AMBULANCE'],
    ['hi', 'ambulance आ चुकी होगी', 'एम्बुलेंस आ गई होगी', 'AMBULANCE'],
    ['hi', 'breathing machine chal rahi hai', 'saans machine le rahe hai', null],
    ['hi', 'breathing ki machine chal rahi hai', 'saans ki machine le rahe hai', null],
    ['hi', 'agar breathing ho rahi hai to', 'agar saans le rahe hai to', 'BREATHING'],
    ['hi', 'अगर breathing हो रही है तो', 'अगर सांस ले रहे हैं तो', 'BREATHING'],
    ['hi', 'breathing kaise ho rahi hai', 'saans kaise le rahe hai', null],
    ['hi', 'breathing kyun ho rahi hai', 'saans kyun le rahe hai', null],
    ['hi', 'breathing thodi thodi ho rahi hai', 'saans thodi thodi le rahe hai', null],
    ['hi', 'breathing ho rahi thi', 'saans le rahe the', 'BREATHING'],
    ['hi', 'ambulance ka phone aaya', 'एम्बुलेंस का फोन आई', null],
    ['hi', 'ambulance aa gayi to batana', 'एम्बुलेंस आई तो बताना', 'AMBULANCE'],
    ['hi', 'ambulance ka paisa aaya', 'एम्बुलेंस का पैसा आया', null],
    ['hi', 'ambulance ka bill aaya', 'एम्बुलेंस का बिल आया', null],
    ['hi', 'ambulance ka number aaya', 'एम्बुलेंस का नंबर आया', null],
  ];
  it.each(pairs)('%s: "%s" is no more permissive than main on "%s" (%s)', (lang, loan, _native, mainResult) => {
    const a = heard(loan, lang);
    expect(stops(a) && !stops(mainResult), `loanword gave ${a}, main gave ${mainResult}`).toBe(false);
  });
});

describe('possessives and other nouns between ambulance and the verb', () => {
  const sentences: Array<[Lang, string]> = [
    ['hi', 'ambulance ka bill aaya'],
    ['hi', 'ambulance ka number aaya'],
    ['hi', 'ambulance ka paisa aaya'],
    ['hi', 'ambulance ki receipt aayi'],
    ['hi', 'ambulance के बिल आया'],
    ['ta', 'ambulance oda bill vandhuchu'],
    ['te', 'ambulance di bill vachindi'],
  ];
  it.each(sentences)('%s: "%s" is not AMBULANCE and never reaches HANDOVER', (lang, text) => {
    const intent = heard(text, lang);
    expect(intent).not.toBe('AMBULANCE');
    expect(intent).not.toBe('ARRIVED');
    let s: CoachState = initialState();
    for (const e of [
      { type: 'START', mode: 'live', lang, now: 0 } as CoachEvent,
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 5000 } as CoachEvent,
      { type: 'TIMER', id: 'position', now: 15000 } as CoachEvent,
    ]) s = step(s, e).state;
    for (let i = 0, now = 60000; i < 2 && intent; i++, now += 3000) {
      s = step(s, { type: 'INTENT', intent, source: 'voice', now }).state;
      expect(['RECOVERY', 'HANDOVER']).not.toContain(s.phase);
      expect(s.beatOn).toBe(true);
    }
  });

  it('particles and adverbs between them are still fine', () => {
    for (const t of ['ambulance ab aa gayi', 'ambulance abhi aa gayi hai', 'ambulance finally aa gayi', 'ambulance wale aa gaye', 'ambulance bhi aa gayi']) expect(heard(t, 'hi')).toBe('AMBULANCE');
    expect(heard('ambulance ippo vandhuchu', 'ta')).toBe('AMBULANCE');
    expect(heard('ambulance ippudu vachindi', 'te')).toBe('AMBULANCE');
  });
});

describe('coordinator additions to the second review', () => {
  it.each(['एम्बुलेंस पहुंच चुकी है', 'एम्बुलेंस पहुँच चुकी है', 'एम्बुलेंस पहुंच गई है', 'ambulance pahunch chuki hai'])('hi: "%s" is AMBULANCE', (t) => {
    expect(heard(t, 'hi')).toBe('AMBULANCE');
  });
  const doubt: Array<[Lang, string]> = [
    ['hi', 'ambulance aaya hai lagta hai'],
    ['hi', 'shayad ambulance aa gayi'],
    ['hi', 'ambulance आई है लगता है'],
    ['hi', 'ambulance आ गई शायद'],
    ['ta', 'ambulance vandhuchu nu ninaikiren'],
    ['ta', 'ambulance vandhuchu nenaikiren'],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சு நினைக்கிறேன்'],
    ['te', 'ambulance vachindi emo'],
    ['te', 'అంబులెన్స్ వచ్చింది ఏమో'],
    ['hi', 'ambulance aa gayi, 108 ko phone karo'],
  ];
  it.each(doubt)('%s: "%s" is not AMBULANCE', (lang, text) => {
    expect(heard(text, lang)).not.toBe('AMBULANCE');
  });
});

describe('Hindi words that end like Tamil/Telugu conditionals', () => {
  it.each(['ambulance aa gayi, bura haal hai', 'ambulance aa gayi, kamaal ho gaya', 'ambulance aa gayi, khayal rakhna', 'ambulance aa gayi, sawaal mat karo', 'ambulance aa gayi is saal'])('hi: "%s" is still AMBULANCE', (t) => {
    expect(heard(t, 'hi')).toBe('AMBULANCE');
  });
  it('the Tamil and Telugu conditional endings still refuse', () => {
    expect(heard('ambulance vandhuchu irundhaal', 'ta')).not.toBe('AMBULANCE');
    expect(heard('ambulance vachindi aithe', 'te')).not.toBe('AMBULANCE');
    expect(heard('breathing irukku irundhaal', 'ta')).not.toBe('BREATHING');
  });
  it('agar, jab, to and kal refuse BREATHING as well as arrival', () => {
    for (const t of ['agar breathing ho rahi hai', 'jab breathing ho rahi hai', 'breathing ho rahi hai to', 'breathing ho rahi hai kal']) expect(heard(t, 'hi')).not.toBe('BREATHING');
  });
});
