import { describe, expect, it } from 'vitest';
import { guardSpeech } from '../src/index.js';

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
});
