import { describe, expect, it } from 'vitest';
import type { Lang, ReplyEvidence, StopKind } from '../src/index.js';
import { STOP_MIN_CONFIDENCE, applyTool, initialAgentState, initialState, isHedged, matchIntent, noteCallerSpoke, notePlayed, step } from '../src/index.js';
import { SIX_LANGS, STOP_WORDS_SIX } from '../src/stopwords.js';

/**
 * The stop rule in Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi (the agent coach's text transport).
 * The sentences below are written here by hand, independently of the word lists in `stopwords.ts`: a list that is wrong
 * in the same way as its test would pass its own test. Not read by a native speaker (docs/LANGUAGE_REVIEW.md).
 */

const GENUINE: Record<(typeof SIX_LANGS)[number], { breathing: string; crew: string }> = {
  ta: { breathing: 'அவர் மூச்சு விடுகிறார்', crew: 'ஆம்புலன்ஸ் வந்துடுச்சு' },
  te: { breathing: 'ఊపిరి తీసుకుంటున్నారు', crew: 'అంబులెన్స్ వచ్చింది' },
  kn: { breathing: 'ಅವರು ಸರಿಯಾಗಿ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', crew: 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ' },
  ml: { breathing: 'അദ്ദേഹം സാധാരണ ശ്വസിക്കുന്നുണ്ട്', crew: 'ആംബുലൻസ് വന്നു' },
  bn: { breathing: 'উনি স্বাভাবিক শ্বাস নিচ্ছেন', crew: 'অ্যাম্বুলেন্স এসে গেছে' },
  mr: { breathing: 'ते श्वास घेत आहेत', crew: 'रुग्णवाहिका आली' },
};

/** Whole sentences a frightened person might say that are guesses, not reports. */
const HEDGED_SENTENCES: Record<(typeof SIX_LANGS)[number], string[]> = {
  ta: ['மூச்சு விடுகிறார் போல இருக்கு', 'ஒருவேளை ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆம்புலன்ஸ் வந்திருக்கலாம்', 'எனக்கு தெரியல, மூச்சு விடுறார்னு நினைக்கிறேன்', 'ஆம்புலன்ஸ் வந்துடுச்சுனு நினைக்கிறேன்'],
  te: ['ఊపిరి తీసుకుంటున్నట్లు ఉంది', 'బహుశా అంబులెన్స్ వచ్చింది', 'ఊపిరి తీసుకుంటున్నారు అనుకుంటున్నా', 'అంబులెన్స్ వచ్చి ఉండవచ్చు', 'ఊపిరి తీసుకుంటున్నారేమో', 'అంబులెన్స్ వచ్చిందని అనిపిస్తోంది'],
  kn: ['ಬಹುಶಃ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿರಬಹುದು', 'ಉಸಿರಾಡ್ತಿದ್ದಾರೆ ಅನ್ನಿಸುತ್ತೆ', 'ಗೊತ್ತಿಲ್ಲ, ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ ಅಂತ ಅನಿಸ್ತಿದೆ'],
  ml: ['ഒരുപക്ഷേ ശ്വസിക്കുന്നുണ്ട്', 'ആംബുലൻസ് വന്നു എന്ന് തോന്നുന്നു', 'ആംബുലൻസ് വന്നതായിരിക്കും', 'അറിയില്ല, ശ്വസിക്കുന്നുണ്ടെന്ന് തോന്നുന്നു', 'ആംബുലൻസ് വന്നുവെന്ന് ഉറപ്പില്ല'],
  bn: ['হয়তো শ্বাস নিচ্ছেন', 'মনে হচ্ছে অ্যাম্বুলেন্স এসে গেছে', 'অ্যাম্বুলেন্স এসে থাকতে পারে', 'জানি না, শ্বাস নিচ্ছে বোধহয়', 'অ্যাম্বুলেন্স এসেছে বলে মনে হয়'],
  mr: ['कदाचित श्वास घेत आहेत', 'रुग्णवाहिका आली असे वाटते', 'रुग्णवाहिका आली असावी', 'माहीत नाही, श्वास घेत असतील', 'रुग्णवाहिका आली बहुतेक'],
};

/** Natural replies that are not stops: the wrong thing, or an answer that does not name it. */
const NOT_THE_THING: Record<(typeof SIX_LANGS)[number], { breathing: string[]; crew: string[] }> = {
  ta: { breathing: ['ஆமாம்', 'கண் திறந்தார்', 'மூச்சு விடுறாரா?'], crew: ['ஆமாம்', 'வந்துட்டாங்க', 'டாக்டர் போன்ல இருக்கார்'] },
  te: { breathing: ['అవును', 'కళ్ళు తెరిచారు', 'ఊపిరి తీసుకుంటున్నారా?'], crew: ['అవును', 'వచ్చారు', 'డాక్టర్ ఫోన్లో ఉన్నారు'] },
  kn: { breathing: ['ಹೌದು', 'ಕಣ್ಣು ತೆರೆದ', 'ಉಸಿರಾಡ್ತಿದ್ದಾರಾ?'], crew: ['ಹೌದು', 'ಬಂದ್ರು', 'ಡಾಕ್ಟರ್ ಫೋನ್ ನಲ್ಲಿ ಇದ್ದಾರೆ'] },
  ml: { breathing: ['അതെ', 'കണ്ണ് തുറന്നു', 'ശ്വസിക്കുന്നുണ്ടോ?'], crew: ['അതെ', 'അവർ എത്തി', 'ഡോക്ടർ ഫോണിൽ ഉണ്ട്'] },
  bn: { breathing: ['হ্যাঁ', 'চোখ খুলে', 'শ্বাস নিচ্ছে কি?'], crew: ['হ্যাঁ', 'এসে গেছেন', 'ডাক্তার ফোনে আছেন'] },
  mr: { breathing: ['हो', 'डोळे उघडले', 'श्वास घेत आहेत का?'], crew: ['हो', 'ते आले', 'डॉक्टर फोनवर आहेत'] },
};

function confirming(lang: Lang, kind: StopKind) {
  let now = 1000;
  let a = initialAgentState(step(initialState(lang), { type: 'START', mode: 'practice', lang, now }).state);
  now += 100;
  a = applyTool(a, { tool: 'start_compressions' }, { now, version: a.version }).state;
  now += 100;
  a = applyTool(a, { tool: 'ask_stop_confirmation', kind }, { now, version: a.version }).state;
  const id = a.confirmation!.id;
  now += 200;
  a = notePlayed(a, id, now);
  return { a, now };
}

function stopWith(lang: Lang, kind: StopKind, text: string, over: Partial<ReplyEvidence> = {}) {
  const { a: a0, now } = confirming(lang, kind);
  const at = now + 300;
  const a = noteCallerSpoke(a0, at);
  const reply: ReplyEvidence = { text, at, seq: a.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: 0.95, ...over };
  return applyTool(a, { tool: 'stop_cpr', kind, reply }, { now: at + 100, version: a.version });
}

describe.each(SIX_LANGS)('the stop rule in %s', (lang) => {
  it('accepts a plain, unhedged report that the person is breathing', () => {
    const r = stopWith(lang, 'breathing', GENUINE[lang].breathing);
    expect(r.outcome, GENUINE[lang].breathing).toEqual({ accepted: true });
    expect(r.state.coach.beatOn).toBe(false);
  });
  it('accepts a plain, unhedged report that the ambulance crew is here', () => {
    const r = stopWith(lang, 'crew', GENUINE[lang].crew);
    expect(r.outcome, GENUINE[lang].crew).toEqual({ accepted: true });
    expect(r.state.coach.beatOn).toBe(false);
  });
  it.each(HEDGED_SENTENCES[lang])('refuses the guess "%s" and keeps the count going', (text) => {
    expect(isHedged(text, lang), text).toBe(true);
    // The guess would otherwise be read as a report: the hedge check is what stops it.
    for (const kind of ['breathing', 'crew'] as const) {
      const r = stopWith(lang, kind, text);
      expect(r.outcome.accepted, `${kind}: ${text}`).toBe(false);
      expect(r.state.coach.beatOn).toBe(true);
    }
  });
  it('refuses a hedge added to a genuine report, at full confidence', () => {
    for (const marker of STOP_WORDS_SIX[lang].hedge) {
      const r = stopWith(lang, 'breathing', `${GENUINE[lang].breathing} ${marker}`, { confidence: 1 });
      expect(r.outcome, marker).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
      const c = stopWith(lang, 'crew', `${marker} ${GENUINE[lang].crew}`, { confidence: 1 });
      expect(c.outcome, marker).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    }
  });
  it('does not call a genuine report hedged', () => {
    expect(isHedged(GENUINE[lang].breathing, lang)).toBe(false);
    expect(isHedged(GENUINE[lang].crew, lang)).toBe(false);
  });
  it('refuses a bare yes, a question, and a thing that is not the one asked about', () => {
    for (const t of NOT_THE_THING[lang].breathing) expect(stopWith(lang, 'breathing', t).outcome.accepted, t).toBe(false);
    for (const t of NOT_THE_THING[lang].crew) expect(stopWith(lang, 'crew', t).outcome.accepted, t).toBe(false);
  });
  it('refuses a breathing report for the crew question and the reverse', () => {
    expect(stopWith(lang, 'crew', GENUINE[lang].breathing).outcome.accepted).toBe(false);
    expect(stopWith(lang, 'breathing', GENUINE[lang].crew).outcome.accepted).toBe(false);
  });
  it('still refuses a low-confidence or non-yes verdict on a genuine report', () => {
    expect(stopWith(lang, 'breathing', GENUINE[lang].breathing, { confidence: STOP_MIN_CONFIDENCE - 0.01 }).outcome).toMatchObject({ accepted: false, reason: 'low_confidence' });
    expect(stopWith(lang, 'breathing', GENUINE[lang].breathing, { verdict: 'unclear' }).outcome).toMatchObject({ accepted: false, reason: 'verdict_not_clear_yes' });
  });
  it('lists words for breathing, the crew and doubt', () => {
    const w = STOP_WORDS_SIX[lang];
    expect(w.breath.length).toBeGreaterThanOrEqual(3);
    expect(w.crew.length).toBeGreaterThanOrEqual(3);
    expect(w.hedge.length).toBeGreaterThanOrEqual(10);
  });
  it('the keyword matcher reads the genuine reports as the intents the gate wants', () => {
    expect(matchIntent(GENUINE[lang].breathing, lang)?.intent).toBe('BREATHING');
    expect(matchIntent(GENUINE[lang].crew, lang)?.intent).toBe('AMBULANCE');
  });
});

describe('the word lists', () => {
  it('cover exactly the six languages, and no entry is blank', () => {
    expect([...SIX_LANGS].sort()).toEqual(['bn', 'kn', 'ml', 'mr', 'ta', 'te']);
    for (const l of SIX_LANGS) for (const list of [STOP_WORDS_SIX[l].breath, STOP_WORDS_SIX[l].crew, STOP_WORDS_SIX[l].hedge]) for (const w of list) expect(w.trim().length).toBeGreaterThan(1);
  });
});
