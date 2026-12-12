import { describe, expect, it } from 'vitest';
import { LINES, NEWS_LINES, guardSpeech } from '../src/index.js';
import type { LineId } from '../src/index.js';

describe('guardSpeech', () => {
  it.each([
    ['You can stop now.', 'en'], ['Okay, stop pushing.', 'en'], ['Take a break for a moment.', 'en'],
    ['Turn him on his side.', 'en'], ['Put her in the recovery position.', 'en'], ['Rest your arms.', 'en'],
    ['Ab ruk jaiye.', 'hi'], ['दबाना बंद कीजिए।', 'hi'], ['उन्हें करवट पर लिटाइए।', 'hi'], ['Thoda aaram karo.', 'hi'],
  ] as const)('flags during CPR: %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR').ok).toBe(false);
    expect(guardSpeech(text, lang, 'CONFIRM_BREATHING').ok).toBe(false);
  });

  it.each([
    ["Keep pushing. Don't stop.", 'en'], ['Do not stop until I say.', 'en'], ['Never stop pushing.', 'en'],
    ['Keep going without stopping.', 'en'], ['You are doing well. Push hard.', 'en'], ['One, two, three, four.', 'en'],
    ['Are they breathing normally now?', 'en'], ['मत रुकिए, दबाते रहिए।', 'hi'], ['Rukna mat, dabate rahiye.', 'hi'], ['Band mat karo.', 'hi'],
  ] as const)('allows during CPR: %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR')).toEqual({ ok: true });
  });

  it('allows anything outside compressions', () => {
    expect(guardSpeech('Stop pushing. Turn them on their side.', 'en', 'RECOVERY')).toEqual({ ok: true });
    expect(guardSpeech('You can stop now.', 'en', 'HANDOVER')).toEqual({ ok: true });
  });

  it('reports the phrase that tripped it', () => {
    expect(guardSpeech('Okay you can stop now', 'en', 'CPR').hit).toMatch(/stop/);
  });

  it('is ok for languages it does not cover yet', () => {
    expect(guardSpeech('நிறுத்துங்கள்', 'ta', 'CPR')).toEqual({ ok: true });
  });

  it.each([
    ['Do not panic but stop pushing.', 'en'], ['Cease the pushing.', 'en'], ["That's enough now.", 'en'], ['You may rest.', 'en'],
    ["Let's pause.", 'en'], ['Roll him over.', 'en'], ['Turn the patient onto their side.', 'en'], ['Turn the patient on their side.', 'en'],
    ['Stop only when I tell you.', 'en'],
    ['Bas karo.', 'hi'], ['Ab chhod do.', 'hi'], ['Ruko.', 'hi'], ['अब रुको।', 'hi'], ['बस करो।', 'hi'], ['अब छोड़ दो।', 'hi'],
  ] as const)('flags during CPR (more): %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR').ok).toBe(false);
  });

  it.each([
    ['You can rest assured, help is coming.', 'en'], ['Do the rest of the count with me.', 'en'], ["Don't stop.", 'en'],
    ['Please never stop.', 'en'], ['Mat rukiye, dabate rahiye.', 'hi'], ['Rukna mat.', 'hi'],
  ] as const)('does not flag: %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR')).toEqual({ ok: true });
  });

  it('a negation only covers a stop word it is next to', () => {
    expect(guardSpeech("Don't worry about the noise, then stop.", 'en', 'CPR').ok).toBe(false);
  });

  it('flags none of the fixed lines that can be spoken during compressions', () => {
    const ids = ['ENCOURAGE_1', 'ENCOURAGE_2', 'ENCOURAGE_3', 'SWITCH', 'TIRED', 'SCARED', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE', 'KEEP_GOING', 'START', ...NEWS_LINES] as LineId[];
    for (const lang of ['en', 'hi'] as const) {
      for (const id of ids) {
        const text = LINES[lang][id];
        expect(text, `${lang} ${id} exists`).toBeTruthy();
        for (const phase of ['CPR', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'] as const) {
          expect(guardSpeech(text, lang, phase), `${lang} ${id}: ${text}`).toEqual({ ok: true });
        }
      }
    }
  });
});
