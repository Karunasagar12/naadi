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
