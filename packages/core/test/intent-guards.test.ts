import { describe, expect, it } from 'vitest';
import { matchIntent } from '../src/intents.js';
import { initialState, step, type CoachEvent, type CoachState } from '../src/machine.js';
import type { Intent, Lang } from '../src/types.js';

/** Issue #2: questions are never YES, RECOVERY only restarts on NOT_BREATHING, ARRIVED needs a crew word, Hindi forms, abnormal/uncertain breathing. */

const heard = (text: string, lang: Lang | null) => matchIntent(text, lang)?.intent ?? null;

function started(lang: Lang): CoachState {
  return step(initialState(), { type: 'START', mode: 'live', lang, now: 0 }).state;
}
function say(s: CoachState, text: string, lang: Lang, now: number): CoachState {
  const m = matchIntent(text, lang);
  return m ? step(s, { type: 'INTENT', intent: m.intent, source: 'voice', now } as CoachEvent).state : s;
}
function cpr(lang: Lang): CoachState {
  let s = started(lang);
  s = step(s, { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 5000 }).state;
  s = step(s, { type: 'TIMER', id: 'position', now: 15000 }).state;
  expect(s.phase).toBe('CPR');
  return s;
}
function recovery(lang: Lang): CoachState {
  let s = cpr(lang);
  s = step(s, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 60000 }).state;
  s = step(s, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 62000 }).state;
  expect(s.phase).toBe('RECOVERY');
  return s;
}

describe('1. a question is never YES', () => {
  const questions: Array<[Lang, string]> = [
    ['en', 'Is he responding?'],
    ['en', 'is he responding'],
    ['en', 'are they awake'],
    ['en', 'is she talking?'],
    ['hi', 'kya woh jawab de rahe hain?'],
    ['hi', 'क्या वो जवाब दे रहे हैं'],
    ['hi', 'क्या वो जवाब दे रहे हैं?'],
    ['hi', 'जवाब दे रहे हैं?'],
    ['hi', 'wo hosh mein hain kya'],
    ['hi', 'होश में हैं ना'],
    ['ta', 'பதில் சொல்றாங்களா?'],
    ['ta', 'பதில் சொல்றாங்களா'],
    ['ta', 'பேசுறாங்களா'],
    ['ta', 'பதில் சொல்றாங்கல்ல'],
    ['te', 'స్పందిస్తున్నారా?'],
    ['te', 'మాట్లాడుతున్నారా'],
    ['te', 'అవును కదా'],
    ['te', 'avunu kada'],
  ];
  it.each(questions)('%s: "%s" is not YES', (lang, text) => {
    expect(heard(text, lang)).not.toBe('YES');
  });

  const answers: Array<[Lang, string]> = [
    ['en', 'yes'],
    ['en', 'yes he is responding'],
    ['en', 'he is awake'],
    ['en', 'Yes?'],
    ['hi', 'haan'],
    ['hi', 'हाँ'],
    ['hi', 'हाँ?'],
    ['hi', 'haan, jawab de rahe hain'],
    ['hi', 'जवाब दे रहे हैं'],
    ['ta', 'ஆமா'],
    ['ta', 'ஆமா, பதில் சொல்றாங்க'],
    ['ta', 'பேசுறாங்க'],
    ['te', 'అవును'],
    ['te', 'స్పందిస్తున్నారు'],
  ];
  it.each(answers)('%s: "%s" is still YES', (lang, text) => {
    expect(heard(text, lang)).toBe('YES');
  });

  it('a question at ASK_RESPONSIVE does not move the coach to CONSCIOUS', () => {
    for (const [lang, text] of questions.filter(([, t]) => /responding|जवाब|பதில்|స్పందిస్తున్నారా/.test(t))) {
      const s = say(started(lang), text, lang, 3000);
      expect(s.phase, `${lang}: ${text}`).not.toBe('CONSCIOUS');
    }
  });

  it('a question at ASK_BREATHING does not move the coach to RECOVERY', () => {
    const qs: Array<[Lang, string]> = [
      ['en', 'is he breathing?'],
      ['hi', 'क्या वो साँस ले रहे हैं'],
      ['hi', 'kya woh saans le rahe hain'],
      ['hi', 'saans le rahe hain kya?'],
      ['ta', 'மூச்சு விடுறாங்களா?'],
      ['te', 'ఊపిరి తీసుకుంటున్నారా?'],
    ];
    for (const [lang, text] of qs) {
      let s = started(lang);
      s = step(s, { type: 'INTENT', intent: 'NO', source: 'voice', now: 3000 }).state;
      expect(s.phase).toBe('ASK_BREATHING');
      s = say(s, text, lang, 6000);
      expect(s.phase, `${lang}: ${text}`).toBe('ASK_BREATHING');
    }
  });
});

describe('2. RECOVERY: only NOT_BREATHING restarts CPR', () => {
  const stays: Intent[] = ['NO', 'UNSURE', 'YES', 'ARRIVED', 'SCARED', 'TIRED', 'BREATHING'];
  it.each(stays)('intent %s leaves the breathing person alone', (intent) => {
    const s = recovery('en');
    for (const source of ['voice', 'button', 'network'] as const) {
      const r = step(s, { type: 'INTENT', intent, source, now: 70000 });
      expect(r.state.phase, `${intent}/${source}`).toBe('RECOVERY');
      expect(r.state.beatOn).toBe(false);
    }
  });

  it('NOT_BREATHING restarts CPR from RECOVERY', () => {
    const r = step(recovery('en'), { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 70000 });
    expect(r.state.phase).toBe('POSITION');
  });

  const sayings: Array<[Lang, string]> = [
    ['en', 'no'],
    ['en', 'not yet'],
    ['en', "the ambulance hasn't arrived"],
    ['en', 'ambulance has not come yet'],
    ['hi', 'नहीं'],
    ['hi', 'nahi'],
    ['hi', 'ambulance nahi aayi'],
    ['ta', 'இல்லை'],
    ['te', 'లేదు'],
  ];
  it.each(sayings)('%s: "%s" said while they are breathing does not restart CPR', (lang, text) => {
    const s = say(recovery(lang), text, lang, 70000);
    expect(s.phase).toBe('RECOVERY');
    expect(s.beatOn).toBe(false);
  });

  const stops: Array<[Lang, string]> = [
    ['en', 'he is not breathing'],
    ['en', 'he stopped breathing'],
    ['hi', 'saans nahi'],
    ['ta', 'மூச்சு இல்ல'],
    ['te', 'ఊపిరి లేదు'],
  ];
  it.each(stops)('%s: "%s" restarts CPR', (lang, text) => {
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
  });

  it('the Not breathing button and Resume still restart', () => {
    expect(step(recovery('en'), { type: 'INTENT', intent: 'NOT_BREATHING', source: 'button', now: 70000 }).state.phase).toBe('POSITION');
    expect(step(recovery('en'), { type: 'RESUME', now: 70000 }).state.phase).toBe('POSITION');
  });

  it('the ambulance still hands over from RECOVERY', () => {
    expect(step(recovery('en'), { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 70000 }).state.phase).toBe('HANDOVER');
  });
});

describe('3. ARRIVED needs a crew or ambulance word', () => {
  const bare: Array<[Lang, string]> = [
    ['hi', 'Papa aa gaye'],
    ['hi', 'पापा आ गए'],
    ['hi', 'woh aa gaye'],
    ['hi', 'वो आ गए'],
    ['en', 'they are here'],
    ['en', "they're here"],
    ['ta', 'வந்துட்டாங்க'],
    ['te', 'వచ్చేశారు'],
  ];
  it.each(bare)('%s: "%s" while the arrival question is open does not stop the beat', (lang, text) => {
    let s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 60000 }).state;
    expect(s.phase).toBe('CONFIRM_AMBULANCE');
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 62000 + i * 2000);
    expect(s.phase).not.toBe('HANDOVER');
    expect(s.beatOn).toBe(true);
  });

  const genuine: Array<[Lang, string]> = [
    ['en', 'the ambulance is here'],
    ['en', 'paramedics are here'],
    ['en', 'the crew is here'],
    ['en', 'the doctors are here'],
    ['hi', 'ambulance aa gayi'],
    ['hi', 'एम्बुलेंस आ गई'],
    ['hi', 'crew aa gaye'],
    ['hi', 'doctor aa gaye'],
    ['hi', 'ambulance wale aa gaye'],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சு'],
    ['ta', 'ambulance vandhuchu'],
    ['te', 'అంబులెన్స్ వచ్చింది'],
    ['te', 'డాక్టర్ వచ్చారు'],
    ['te', 'ambulance vachindi'],
  ];
  it.each(genuine)('%s: "%s" confirms the arrival', (lang, text) => {
    let s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 60000 }).state;
    s = say(s, text, lang, 62000);
    expect(s.phase).toBe('HANDOVER');
  });

  it('a spoken "yes" still never confirms; the arrival button still does', () => {
    let s = cpr('en');
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 60000 }).state;
    for (let i = 0; i < 3; i++) s = step(s, { type: 'INTENT', intent: 'YES', source: 'voice', now: 62000 + i * 1000 }).state;
    expect(s.beatOn).toBe(true);
    expect(s.phase).toBe('CONFIRM_AMBULANCE');
    expect(step(s, { type: 'INTENT', intent: 'YES', source: 'button', now: 70000 }).state.phase).toBe('HANDOVER');
  });

  it('a bare ARRIVED never raises the question from CPR', () => {
    const s = step(cpr('en'), { type: 'INTENT', intent: 'ARRIVED', source: 'voice', now: 60000 }).state;
    expect(s.phase).toBe('CPR');
  });
});

describe('4. Hindi breathing forms', () => {
  const yes = [
    'saans le raha hai',
    'saans le rahi hai',
    'saans le rahe hain',
    'saans chal rahi hai',
    'saans chal raha hai',
    'सांस ले रहा है',
    'साँस ले रही है',
    'सांस चल रही है',
    'साँस चल रहा है',
  ];
  it.each(yes)('"%s" -> BREATHING', (text) => {
    expect(heard(text, 'hi')).toBe('BREATHING');
  });
  it('also with the language unknown', () => {
    expect(heard('saans le raha hai', null)).toBe('BREATHING');
    expect(heard('saans chal rahi hai', null)).toBe('BREATHING');
  });
  it.each(['saans nahi chal rahi hai', 'saans nahi le raha', 'saans chal rahi hai kya?', 'kya saans chal rahi hai'])('"%s" is not BREATHING', (text) => {
    expect(heard(text, 'hi')).not.toBe('BREATHING');
  });
});

describe('5. abnormal, uncertain, conditional or past breathing is not BREATHING', () => {
  const notBreathing: Array<[Lang | null, string]> = [
    ['hi', 'saans le rahe hai kabhi kabhi'],
    ['hi', 'saans kabhi kabhi chal rahi hai'],
    ['hi', 'saans le rahe hain par awaaz aa rahi hai'],
    ['hi', 'सांस ले रहे हैं कभी कभी'],
    ['hi', 'hichki jaisi saans le rahe hain'],
    ['hi', 'saans le rahe hain jaisi'],
    ['ta', 'மூச்சு விடுறாங்க சத்தமா'],
    ['ta', 'moochu vidraanga sathama'],
    ['ta', 'மூச்சு விடுறாங்க நினைக்கிறேன்'],
    ['ta', 'moochu vidraanga ninaikiren'],
    ['ta', 'moochu vidraanga nenaikiren'],
    ['te', 'ఊపిరి తీసుకుంటున్నారు ఏమో'],
    ['te', 'oopiri teesukuntunnaru emo'],
    ['te', 'ఊపిరి తీసుకుంటున్నారు కదా'],
    ['te', 'oopiri teesukuntunnaru kada'],
    ['te', 'oopiri teesukuntunnaru chuste'],
    ['hi', 'agar saans le rahe hai to'],
    ['hi', 'अगर सांस ले रहे हैं तो'],
    ['hi', 'saans le rahe the'],
    ['hi', 'सांस ले रहे थे'],
    ['hi', 'kal saans le rahe the'],
    ['hi', 'saans le rahe hain na'],
    ['hi', 'saans kaise le rahe hain'],
    ['null' as never, 'saans le rahe hai kabhi kabhi'],
    // loanword forms from the PR #14 sweep
    ['hi', 'breathing chal rahi hai kabhi kabhi'],
    ['hi', 'breathing ho rahi hai par awaaz aa rahi hai'],
    ['ta', 'breathing irukku aana sathama'],
    ['ta', 'breathing irukku nu nenaikiren'],
    ['te', 'breathing undi emo'],
    ['te', 'breathing undi kada'],
    ['te', 'breathing undi, chuste'],
    ['ta', 'breathing irukku, paarunga'],
  ];
  it.each(notBreathing)('%s: "%s" is not BREATHING', (lang, text) => {
    const l = (lang as string) === 'null' ? null : lang;
    const i = heard(text, l);
    // "na" (right?) alone reads as a Hindi "no", which keeps CPR going too; the point is it is never BREATHING.
    expect(i !== 'BREATHING' && i !== 'AMBULANCE' && i !== 'ARRIVED', `${text} -> ${i}`).toBe(true);
  });

  const unsureOrNot: Array<[Lang, string]> = [
    ['hi', 'saans le rahe hai kabhi kabhi'],
    ['ta', 'மூச்சு விடுறாங்க சத்தமா'],
    ['te', 'ఊపిరి తీసుకుంటున్నారు ఏమో'],
  ];
  it.each(unsureOrNot)('%s: "%s" asks for more (NOT_BREATHING or UNSURE), not nothing', (lang, text) => {
    const i = heard(text, lang);
    expect(i === 'NOT_BREATHING' || i === 'UNSURE', `${text} -> ${i}`).toBe(true);
  });

  it('none of them reach RECOVERY from CPR through step(), even said twice', () => {
    for (const [lang, text] of notBreathing) {
      const l = ((lang as string) === 'null' ? 'hi' : lang) as Lang;
      let s = cpr(l);
      for (let i = 0; i < 2; i++) s = say(s, text, l, 60000 + i * 3000);
      expect(s.phase, text).not.toBe('RECOVERY');
      expect(s.beatOn, text).toBe(true);
    }
  });

  const genuine: Array<[Lang | null, string]> = [
    ['hi', 'saans le rahe hain'],
    ['hi', 'ab saans le raha hai'],
    ['hi', 'सांस ले रहे हैं'],
    ['hi', 'saans chal rahi hai'],
    ['ta', 'மூச்சு விடுறாங்க'],
    ['ta', 'moochu vidraanga'],
    ['te', 'ఊపిరి తీసుకుంటున్నారు'],
    ['te', 'oopiri teesukuntunnaru'],
    ['hi', 'breathing ho rahi hai'],
    ['ta', 'breathing irukku'],
    ['te', 'breathing undi'],
  ];
  it.each(genuine)('genuine %s: "%s" is still BREATHING', (lang, text) => {
    expect(heard(text, lang)).toBe('BREATHING');
  });
});

describe('1b. only the sentence holding the "yes" is judged', () => {
  it('"Yes, he is awake. What do I do now?" is a YES; "yes, is he responding?" is not', () => {
    expect(heard('Yes, he is awake. What do I do now?', 'en')).toBe('YES');
    expect(heard('yes, is he responding?', 'en')).not.toBe('YES');
    expect(heard('haan, jawab de rahe hain. ab kya karun?', 'hi')).toBe('YES');
  });
});

/** Codex review of PR #19: four P1 findings. */
describe('R1. in RECOVERY a negated breathing word with particles in between still restarts CPR', () => {
  const stopped: Array<[Lang, string]> = [
    ['hi', 'saans ab nahi chal rahi'],
    ['hi', 'saans abhi bhi nahi chal rahi hai'],
    ['hi', 'साँस अब नहीं चल रही'],
    ['hi', 'सांस अभी नहीं चल रही है'],
    ['hi', 'saans band ho gayi'],
    ['ta', 'moochu ippo illa'],
    ['ta', 'மூச்சு இப்போ இல்ல'],
    ['te', 'oopiri ippudu ledu'],
    ['te', 'ఊపిరి ఇప్పుడు లేదు'],
    ['en', 'he is still not breathing'],
    ['en', 'he stopped breathing'],
    ['en', 'not breathing'],
  ];
  it.each(stopped)('%s: "%s" is NOT_BREATHING and restarts CPR from RECOVERY', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
  });
  it('a plain "no" still leaves RECOVERY alone', () => {
    for (const [lang, text] of [['en', 'no'], ['hi', 'nahi'], ['ta', 'illa'], ['te', 'ledu']] as Array<[Lang, string]>) {
      expect(say(recovery(lang), text, lang, 70000).phase, text).toBe('RECOVERY');
    }
  });
  it('a negation in another clause is not "not breathing"', () => {
    for (const [lang, text] of [
      ['hi', 'saans le rahe hain, ambulance nahi aayi'],
      ['hi', 'saans le rahe hain, ab ambulance nahi chahiye'],
    ] as Array<[Lang, string]>) {
      expect(heard(text, lang), text).not.toBe('NOT_BREATHING');
      expect(say(recovery(lang), text, lang, 70000).phase, text).toBe('RECOVERY');
    }
  });
});

describe('R2. weak words must belong to the breathing clause', () => {
  const fine: Array<[Lang, string]> = [
    ['hi', 'saans le rahe hain, mujhe thoda paani chahiye'],
    ['hi', 'saans le rahe hain aur mujhe thoda paani chahiye'],
    ['hi', 'सांस ले रहे हैं, मुझे थोड़ा पानी चाहिए'],
    ['hi', 'saans le rahe hain, ab main thoda rest kar lu'],
    ['hi', 'breathing ho rahi hai, mujhe thoda paani chahiye'],
    ['ta', 'மூச்சு விடுறாங்க, எனக்கு கொஞ்சம் தண்ணி வேணும்'],
    ['ta', 'breathing irukku, enakku konjam thanni venum'],
    ['te', 'ఊపిరి తీసుకుంటున్నారు, నాకు కొంచెం నీళ్లు కావాలి'],
    ['te', 'breathing undi, naaku koncham neellu kavali'],
  ];
  it.each(fine)('%s: "%s" is BREATHING', (lang, text) => {
    expect(heard(text, lang)).toBe('BREATHING');
  });
  const weak: Array<[Lang, string]> = [
    ['hi', 'saans le rahe hain thoda thoda'],
    ['hi', 'thodi saans le rahe hain'],
    ['hi', 'saans halki chal rahi hai'],
    ['hi', 'breathing thodi ho rahi hai'],
    ['ta', 'breathing konjam irukku'],
    ['te', 'breathing koncham undi'],
  ];
  it.each(weak)('%s: "%s" is still not BREATHING', (lang, text) => {
    expect(heard(text, lang)).not.toBe('BREATHING');
  });
});

describe('R3. questions and tag questions without "?" are never BREATHING or an arrival', () => {
  const asks: Array<[Lang, string, Intent[]]> = [
    ['ta', 'மூச்சு விடுறாங்கல்ல', ['BREATHING']],
    ['ta', 'moochu vidraanga thaane', ['BREATHING']],
    ['te', 'ఊపిరి తీసుకుంటున్నారు కదా', ['BREATHING']],
    ['hi', 'saans le rahe hain na', ['BREATHING']],
    ['hi', 'ambulance aa gayi na', ['AMBULANCE', 'ARRIVED']],
    ['hi', 'एम्बुलेंस आ गई ना', ['AMBULANCE', 'ARRIVED']],
    ['ta', 'ambulance vandhuchu thaane', ['AMBULANCE', 'ARRIVED']],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சு தானே', ['AMBULANCE', 'ARRIVED']],
    ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சுல்ல', ['AMBULANCE', 'ARRIVED']],
    ['te', 'ambulance vachindi kada', ['AMBULANCE', 'ARRIVED']],
    ['te', 'అంబులెన్స్ వచ్చింది కదా', ['AMBULANCE', 'ARRIVED']],
    ['te', 'అంబులెన్స్ వచ్చిందా', ['AMBULANCE', 'ARRIVED']],
  ];
  it.each(asks)('%s: "%s" decides nothing, said twice from CPR', (lang, text, bad) => {
    expect(bad).not.toContain(heard(text, lang));
    let s = cpr(lang);
    for (let i = 0; i < 3; i++) s = say(s, text, lang, 60000 + i * 3000);
    expect(['RECOVERY', 'HANDOVER']).not.toContain(s.phase);
    expect(s.beatOn).toBe(true);
  });
  it('a kinship word ending in the vowel sign is not a question', () => {
    expect(heard('அப்பா மூச்சு விடுறாங்க', 'ta')).toBe('BREATHING');
    expect(heard('மூச்சு விடுறாங்க அப்பா', 'ta')).toBe('BREATHING');
    expect(heard('அப்பா பதில் சொல்றாங்க', 'ta')).toBe('YES');
    expect(heard('అమ్మా అవును', 'te')).toBe('YES');
  });
});

describe('R4. the crew word must be the subject of the arrival verb', () => {
  const sons: Array<[Lang, string]> = [
    ['te', 'డాక్టర్ కొడుకు వచ్చారు'],
    ['ta', 'டாக்டர் மகன் வந்துட்டாங்க'],
    ['ta', 'doctor kodukku vandhutaanga'],
    ['hi', 'doctor ka beta aa gaye'],
    ['hi', 'डॉक्टर का बेटा आ गए'],
    ['hi', 'doctor ki beti aa gaye'],
    ['en', 'the doctor son they are here'],
    ['hi', 'ambulance papa aa gaye'],
  ];
  it.each(sons)('%s: "%s" is not an arrival of the crew', (lang, text) => {
    expect(heard(text, lang)).not.toBe('AMBULANCE');
    let s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 60000 }).state;
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 62000 + i * 2000);
    expect(s.phase).not.toBe('HANDOVER');
    expect(s.beatOn).toBe(true);
  });
  it('the genuine forms still confirm', () => {
    for (const [lang, text] of [['hi', 'ambulance wale aa gaye'], ['hi', 'crew aa gaye'], ['te', 'డాక్టర్ వచ్చారు'], ['en', 'paramedics they have arrived']] as Array<[Lang, string]>) {
      expect(heard(text, lang), text).toBe('AMBULANCE');
    }
  });
});

/** Second review of PR #19 (pr-review-toolkit): blockers 5 and 6, and the non-blocking items. */
describe('R5. new Hindi breathing forms never turn abnormal breathing into BREATHING', () => {
  const abnormal = [
    'ulti saans chal rahi hai',
    'उल्टी साँस चल रही है',
    'ukhdi saans chal rahi hai',
    'atak atak ke saans le raha hai',
    'ghar ghar karke saans le raha hai',
    'ghurghur saans le raha hai',
    'kharate le raha hai, saans chal rahi hai',
    'bahut tez saans le raha hai',
    'tez tez saans chal rahi hai',
    'jhatke se saans le raha hai',
    'muh khol ke saans le raha hai',
    'machine se saans chal rahi hai',
    'lambi lambi saans le raha hai',
    'zor zor se saans le raha hai',
    'haanf raha hai, saans le raha hai',
    'ulti saans le rahe hain',
    'tez saans le rahe hain',
  ];
  it.each(abnormal)('"%s" is NOT_BREATHING, never BREATHING', (text) => {
    expect(heard(text, 'hi')).toBe('NOT_BREATHING');
    expect(heard(text, null)).not.toBe('BREATHING');
  });
  it('"haan ulti saans chal rahi hai" at CONFIRM_BREATHING does not reach RECOVERY', () => {
    let s = cpr('hi');
    s = step(s, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 60000 }).state;
    expect(s.phase).toBe('CONFIRM_BREATHING');
    for (let i = 0; i < 2; i++) s = say(s, 'haan ulti saans chal rahi hai', 'hi', 62000 + i * 2000);
    expect(s.phase).not.toBe('RECOVERY');
    expect(s.beatOn).toBe(true);
  });
});

describe('R6. a breath noun plus a negation in the same clause is NOT_BREATHING', () => {
  const stopped: Array<[Lang, string]> = [
    ['ta', 'மூச்சு வரல'],
    ['ta', 'மூச்சே இல்ல'],
    ['ta', 'மூச்சு இல்ல'],
    ['te', 'ఊపిరి ఆడట్లేదు'],
    ['te', 'ఊపిరి రావట్లేదు'],
    ['te', 'ఊపిరి రావడం లేదు'],
    ['te', 'ఊపిరి తీసుకోవట్లేదు'],
    ['te', 'ఊపిరి లేదు'],
    ['hi', 'saans nahi le rahe'],
    ['hi', 'साँस नहीं ले रहे'],
    ['hi', 'saans ruk gayi'],
    ['ta', 'moochu illa'],
    ['te', 'oopiri ledu'],
    ['hi', 'breathing nahi'],
    ['ta', 'breathing illa'],
    ['te', 'breathing ledu'],
    ['en', 'he stopped breathing'],
    ['en', 'gasping'],
    ['en', 'no, he stopped'],
  ];
  it.each(stopped)('%s: "%s" is NOT_BREATHING and restarts CPR from RECOVERY', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
  });
  it('"the ambulance stopped outside, they are here" is not "not breathing"', () => {
    expect(heard('the ambulance stopped outside, the crew is here', 'en')).toBe('AMBULANCE');
  });
});

describe('R7. non-blocking review items', () => {
  it('"no problem" (పర్వాలేదు contains లేదు) is not a negation of breathing', () => {
    expect(heard('ఊపిరి తీసుకుంటున్నారు, పర్వాలేదు', 'te')).toBe('BREATHING');
  });
  it('a question ending is judged on the last word only', () => {
    expect(heard('ஆமா நல்லா பேசுறாங்க', 'ta')).toBe('YES');
    expect(heard('ஆமாம் சரியா பேசுறாங்க', 'ta')).toBe('YES');
    expect(heard('అవును బాగా మాట్లాడుతున్నారు', 'te')).toBe('YES');
    expect(heard('பேசுறாங்களா', 'ta')).not.toBe('YES');
  });
  it('the Tamil tag "தானே" (with the Tamil vowel sign) is a question word', () => {
    expect(heard('ஆமா தானே', 'ta')).not.toBe('YES');
  });
});

describe('R8. a negation far from the breath noun, in another part of the sentence, is not "not breathing"', () => {
  it('"saans le rahe hain ambulance nahi aayi" is not NOT_BREATHING and does not restart CPR', () => {
    expect(heard('saans le rahe hain ambulance nahi aayi', 'hi')).not.toBe('NOT_BREATHING');
    expect(say(recovery('hi'), 'saans le rahe hain ambulance nahi aayi', 'hi', 70000).phase).toBe('RECOVERY');
  });
  it('a loanword in native script with a negation next to it is NOT_BREATHING', () => {
    expect(heard('ब्रीदिंग नहीं हो रही', 'hi')).toBe('NOT_BREATHING');
  });
});

/** Re-review of PR #19 at c37a2e1. */
describe('R9. "stopped" only means not breathing when it ends the clause or goes with breathing', () => {
  const stays = ['he stopped crying', 'he stopped talking', 'he stopped moving', 'he has stopped responding', 'it stopped', 'she stopped shaking', 'they stopped coughing'];
  it.each(stays)('"%s" leaves a breathing person in RECOVERY', (text) => {
    expect(say(recovery('en'), text, 'en', 70000).phase, text).toBe('RECOVERY');
  });
  it('"he stopped" / "no, he stopped" / "she has stopped" / "he stopped breathing" restart CPR', () => {
    for (const text of ['he stopped', 'no, he stopped', 'she has stopped', 'he stopped breathing', 'he stopped again', 'he has stopped completely']) {
      expect(heard(text, 'en'), text).toBe('NOT_BREATHING');
      expect(say(recovery('en'), text, 'en', 70000).phase, text).toBe('POSITION');
    }
  });
});

describe('R10. English-labelled mixed speech still restarts CPR from RECOVERY', () => {
  for (const text of ['மூச்சு illa', 'साँस nahi hai', 'ఊపిరి ledu', 'moochu illa', 'saans nahi']) {
    it(`en: "${text}"`, () => {
      expect(heard(text, 'en')).toBe('NOT_BREATHING');
      expect(say(recovery('en'), text, 'en', 70000).phase).toBe('POSITION');
    });
  }
});

describe('R11. non-blocking items', () => {
  it('common Tamil/Telugu adverbs ending in the vowel sign are not questions', () => {
    for (const [lang, text] of [['ta', 'மூச்சு விடுறாங்க, நல்லா'], ['ta', 'மூச்சு விடுறாங்க சரியா'], ['te', 'ఊపిరి తీసుకుంటున్నారు బాగా'], ['te', 'ఊపిరి తీసుకుంటున్నారు మెల్లగా'], ['ta', 'மூச்சு விடுறாங்க வேகமா']] as Array<[Lang, string]>) {
      expect(heard(text, lang), text).not.toBe(null);
    }
    expect(heard('மூச்சு விடுறாங்க, நல்லா', 'ta')).toBe('BREATHING');
    expect(heard('ఊపిరి తీసుకుంటున్నారు బాగా', 'te')).toBe('BREATHING');
  });
  const crew: Array<[Lang, string]> = [
    ['hi', 'ambulance ke log aa gaye'],
    ['hi', 'ambulance wale bhaiya aa gaye'],
    ['hi', 'doctor sahab aa gaye'],
    ['te', 'అంబులెన్స్ వాళ్ళు వచ్చేశారు'],
    ['ta', 'ஆம்புலன்ஸ் ஆளுங்க வந்துட்டாங்க'],
  ];
  it.each(crew)('%s: "%s" confirms the arrival', (lang, text) => {
    expect(heard(text, lang)).toBe('AMBULANCE');
  });
  it('a crew word with someone else\'s noun in between is still refused', () => {
    for (const [lang, text] of [['te', 'డాక్టర్ కొడుకు వచ్చారు'], ['hi', 'doctor ke papa aa gaye'], ['hi', 'ambulance ke saath papa aa gaye']] as Array<[Lang, string]>) {
      expect(heard(text, lang), text).not.toBe('AMBULANCE');
    }
  });
});

/** Codex re-review of PR #19, round 3. */
describe('R12. a negation anywhere in the breathing clause is NOT_BREATHING', () => {
  const stopped: Array<[Lang, string]> = [
    ['ta', 'breathing irukku aana ippo illa'],
    ['ta', 'breathing irukku, aana ippo illa'],
    ['te', 'breathing undi kani ippudu ledu'],
    ['te', 'breathing undi, kani ippudu ledu'],
    ['hi', 'breathing ho rahi hai nahi'],
    ['hi', 'saans abhi bhi bilkul nahi chal rahi'],
    ['hi', 'saans le rahe the lekin ab nahi'],
    ['hi', 'saans chal rahi hai par ab nahi'],
    ['en', 'breathing but now not'],
  ];
  it.each(stopped)('%s: "%s" is NOT_BREATHING and restarts CPR from RECOVERY', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
    let s = cpr(lang);
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 60000 + i * 3000);
    expect(s.phase).not.toBe('RECOVERY');
  });
  const other: Array<[Lang, string]> = [
    ['hi', 'saans le rahe hain, ambulance nahi aayi'],
    ['hi', 'saans le rahe hain ambulance nahi aayi'],
    ['hi', 'saans le rahe hain, mujhe dard nahi hai'],
    ['hi', 'saans le rahe hain koi problem nahi'],
    ['ta', 'moochu vidraanga, enakku payam illa'],
  ];
  it.each(other)('%s: "%s" is about something else, so it stays RECOVERY', (lang, text) => {
    expect(heard(text, lang)).not.toBe('NOT_BREATHING');
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('RECOVERY');
  });
});

describe('R13. abnormal-breathing words belong to the breathing clause', () => {
  const fine: Array<[Lang, string]> = [
    ['hi', 'saans le rahe hain, mujhe tez dard hai'],
    ['hi', 'saans le rahe hain aur mujhe zor se rona aa raha hai'],
    ['hi', 'saans le rahe hain, main tez daud ke aaya hu'],
    ['hi', 'saans le rahe hain, mere haath mein tez dard hai'],
  ];
  it.each(fine)('%s: "%s" stays BREATHING and RECOVERY', (lang, text) => {
    expect(heard(text, lang)).toBe('BREATHING');
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('RECOVERY');
  });
  it('abnormal words next to the breathing clause still count', () => {
    for (const text of ['kharate le raha hai, saans chal rahi hai', 'ulti saans le rahe hain', 'saans le rahe hain tez tez']) {
      expect(heard(text, 'hi'), text).toBe('NOT_BREATHING');
    }
  });
});

describe('R14. English-labelled sentences with a native-script negation never stop the beat', () => {
  for (const text of ['breathing normally இல்லை', 'breathing normally లేదు', 'the ambulance is here இல்லை', 'the ambulance is here లేదు']) {
    it(`en: "${text}"`, () => {
      const i = heard(text, 'en');
      expect(i).not.toBe('BREATHING');
      expect(i).not.toBe('AMBULANCE');
      expect(i).not.toBe('ARRIVED');
    });
  }
});

describe('R15. "ke" belongs to the ambulance only, never to a doctor', () => {
  const refused: Array<[Lang, string]> = [
    ['hi', 'doctor ke bhaiya aa gaye'],
    ['hi', 'डॉक्टर के भैया आ गए'],
    ['hi', 'doctor ke log aa gaye'],
    ['hi', 'doctor ke sab aa gaye'],
    ['hi', 'doctor ke sir aa gaye'],
  ];
  it.each(refused)('%s: "%s" stays in CONFIRM_AMBULANCE', (lang, text) => {
    expect(heard(text, lang)).not.toBe('AMBULANCE');
    let s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'voice', now: 60000 }).state;
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 62000 + i * 2000);
    expect(s.phase).toBe('CONFIRM_AMBULANCE');
    expect(s.beatOn).toBe(true);
  });
  it('"ambulance ke log aa gaye" and "doctor sahab aa gaye" still confirm', () => {
    expect(heard('ambulance ke log aa gaye', 'hi')).toBe('AMBULANCE');
    expect(heard('एम्बुलेंस के लोग आ गए', 'hi')).toBe('AMBULANCE');
    expect(heard('doctor sahab aa gaye', 'hi')).toBe('AMBULANCE');
  });
  it('"he\'s stopped" and "he just stopped" restart CPR from RECOVERY', () => {
    for (const text of ["he's stopped", 'he just stopped', "she's just stopped", 'they have just stopped']) {
      expect(heard(text, 'en'), text).toBe('NOT_BREATHING');
      expect(say(recovery('en'), text, 'en', 70000).phase, text).toBe('POSITION');
    }
    expect(say(recovery('en'), 'he just stopped crying', 'en', 70000).phase).toBe('RECOVERY');
  });
});

/** Round 4 review: commas are dropped by speech recognition, so a crew/call/worry word after the negation must not hide it. */
describe('R16. a negation next to the breath word restarts CPR even when a crew, call or worry word follows', () => {
  const restarts: Array<[Lang, string]> = [
    ['hi', 'saans ab nahi chal rahi doctor ko bulao'],
    ['hi', 'saans ab nahi chal rahi ambulance ko phone karo'],
    ['ta', 'moochu ippo illa doctor ku phone pannunga'],
    ['ta', 'moochu ippo illa romba problem'],
    ['ta', 'மூச்சு வரல ஆம்புலன்ஸ் எங்க'],
    ['ta', 'மூச்சு வரல ஆம்புலன்ஸ் இன்னும் வரல'],
    ['te', 'ఊపిరి ఆడట్లేదు డాక్టర్ ని పిలవండి'],
    ['te', 'ఊపిరి రావట్లేదు అంబులెన్స్ ఎక్కడ'],
    ['te', 'ఊపిరి ఆడట్లేదు అంబులెన్స్ రాలేదు'],
    ['te', 'oopiri ippudu ledu ambulance ki call cheyandi'],
  ];
  it.each(restarts)('%s: "%s" restarts CPR from RECOVERY', (lang, text) => {
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
  });
  it('a negation that belongs to the other word still does not', () => {
    for (const [lang, text] of [
      ['hi', 'saans le rahe hain ambulance nahi aayi'],
      ['hi', 'saans le rahe hain koi dikkat nahi'],
      ['hi', 'saans le rahe hain, ambulance nahi aayi'],
    ] as Array<[Lang, string]>) {
      expect(say(recovery(lang), text, lang, 70000).phase, text).toBe('RECOVERY');
    }
  });
  it('after "but", a negation counts only with a breath word or when it is all the clause says', () => {
    expect(say(recovery('te'), 'ఊపిరి తీసుకుంటున్నారు కానీ మాట్లాడటం లేదు', 'te', 70000).phase).toBe('RECOVERY');
    expect(say(recovery('hi'), 'saans le rahe hain lekin bol nahi rahe', 'hi', 70000).phase).toBe('RECOVERY');
    for (const [lang, text] of [['ta', 'breathing irukku aana ippo illa'], ['te', 'breathing undi, kani ippudu ledu'], ['hi', 'saans le rahe the lekin ab saans nahi']] as Array<[Lang, string]>) {
      expect(say(recovery(lang), text, lang, 70000).phase, text).toBe('POSITION');
    }
  });
});

/** Round 5: "was breathing, but now nothing" must never read as breathing. */
describe('R17. after a "but" word, "nothing / anymore / gone" negates the breathing clause', () => {
  const gone: Array<[Lang, string]> = [
    ['en', 'he was breathing fine but now nothing'],
    ['en', 'she was breathing normally but not anymore'],
    ['en', 'he was breathing fine but now it is gone'],
    ['en', 'breathing was fine however now there is nothing'],
    ['en', 'he was breathing normally but no more'],
    ['hi', 'saans le rahe the lekin ab kuch nahi'],
    ['hi', 'saans theek chal rahi thi par ab nahi'],
    ['hi', 'breathing ho rahi thi lekin ab kuch nahi'],
    ['ta', 'moochu vidraanga aana ippo onnum illa'],
    ['ta', 'breathing irukku aana ippo onnum illa'],
    ['te', 'breathing undi kani ippudu emi ledu'],
    ['te', 'oopiri teesukuntunnaru kani ippudu emi ledu'],
  ];
  it.each(gone)('%s: "%s" is NOT_BREATHING', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
  });
  it.each(gone)('%s: "%s" starts CPR from ASK_BREATHING and never reaches RECOVERY from CONFIRM_BREATHING', (lang, text) => {
    let s = step(started(lang), { type: 'INTENT', intent: 'NO', source: 'voice', now: 3000 }).state;
    expect(s.phase).toBe('ASK_BREATHING');
    expect(say(s, text, lang, 6000).phase).toBe('POSITION');
    s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 60000 }).state;
    expect(s.phase).toBe('CONFIRM_BREATHING');
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 62000 + i * 2000);
    expect(s.phase).not.toBe('RECOVERY');
    expect(s.beatOn).toBe(true);
  });
  it('plain breathing and "but" about something else are unchanged', () => {
    expect(heard('he is breathing fine', 'en')).toBe('BREATHING');
    expect(heard('he is breathing but I am scared', 'en')).toBe('BREATHING');
    expect(heard('he is breathing normally but nothing else hurts', 'en')).not.toBe('NOT_BREATHING');
  });
});

describe('R18. a following clause that only weakens ("thoda thoda", "a little", "not really") still qualifies the breathing', () => {
  const weak: Array<[Lang, string]> = [
    ['hi', 'breathing ho rahi hai, thoda thoda'],
    ['hi', 'saans le rahe hain, thoda kam'],
    ['hi', 'saans chal rahi hai, halki halki'],
    ['hi', 'saans chal rahi hai, bahut kam'],
    ['ta', 'moochu vidraanga, konjam konjam'],
    ['ta', 'breathing irukku, konjam'],
    ['te', 'breathing undi, koncham koncham'],
    ['te', 'oopiri teesukuntunnaru, koncham'],
    ['en', 'he is breathing, a little'],
    ['en', 'he is breathing, barely'],
    ['en', 'he is breathing, not really'],
  ];
  it.each(weak)('%s: "%s" is NOT_BREATHING', (lang, text) => {
    expect(heard(text, lang)).toBe('NOT_BREATHING');
  });
  it.each(weak)('%s: "%s" does not confirm breathing in CONFIRM_BREATHING and restarts CPR in RECOVERY', (lang, text) => {
    let s = cpr(lang);
    s = step(s, { type: 'INTENT', intent: 'BREATHING', source: 'voice', now: 60000 }).state;
    expect(s.phase).toBe('CONFIRM_BREATHING');
    for (let i = 0; i < 2; i++) s = say(s, text, lang, 62000 + i * 2000);
    expect(s.phase).not.toBe('RECOVERY');
    expect(s.beatOn).toBe(true);
    expect(say(recovery(lang), text, lang, 70000).phase).toBe('POSITION');
  });
  it('a following clause with its own subject or object is still plain breathing', () => {
    expect(heard('saans le rahe hain, mujhe thoda paani chahiye', 'hi')).toBe('BREATHING');
    expect(heard('saans le rahe hain, thoda paani chahiye', 'hi')).toBe('BREATHING');
    expect(heard('moochu vidraanga, enakku konjam thanni venum', 'ta')).toBe('BREATHING');
    expect(heard('oopiri teesukuntunnaru, naaku koncham neellu kavali', 'te')).toBe('BREATHING');
  });
});
