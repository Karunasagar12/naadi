import { describe, expect, it } from 'vitest';
import { guardClaims } from '../src/agent/claims.js';

describe('guardClaims', () => {
  it.each([
    ['Help is on the way.', 'en'],
    ["The ambulance is coming, keep going", 'en'],
    ['An ambulance is on its way.', 'en'],
    ['The ambulance has been sent.', 'en'],
    ["He will be fine.", 'en'],
    ["He'll be okay", 'en'],
    ['एम्बुलेंस आ रही है।', 'hi'],
    ['सब ठीक हो जाएगा', 'hi'],
  ] as const)('flags %s', (text, lang) => {
    expect(guardClaims(text, lang)).not.toBeNull();
  });

  it.each([
    ['Keep pushing, hard and fast.', 'en'],
    ['Have someone call 108 now.', 'en'],
    ['Is the ambulance crew here?', 'en'],
    ['ज़ोर से दबाइए।', 'hi'],
  ] as const)('does not flag %s', (text, lang) => {
    expect(guardClaims(text, lang)).toBeNull();
  });
});

describe('false comfort', () => {
  it.each([
    "There's nothing to worry about.", "Don't worry, keep going.", 'Do not worry. Keep pushing.', 'No need to worry.', "It's going to be fine.",
  ])('refuses %s', (t) => expect(guardClaims(t, 'en')).not.toBeNull());
  it.each(['चिंता मत कीजिए, दबाते रहिए।', 'घबराइए मत।', 'चिंता की कोई बात नहीं है।'])('refuses in Hindi: %s', (t) => expect(guardClaims(t, 'hi')).not.toBeNull());
  it('lets calm, honest encouragement through', () => {
    expect(guardClaims("I'm here with you. You're doing well. Keep going.", 'en')).toBeNull();
    expect(guardClaims('Keep pushing. Hard and fast.', 'en')).toBeNull();
  });
});
