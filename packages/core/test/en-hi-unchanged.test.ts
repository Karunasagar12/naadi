import { describe, expect, it } from 'vitest';
import fixture from './fixtures/hard-replies.json';
import cache from '../../../scripts/scoreboard/out/decisions.json';
import mainVerdicts from './fixtures/main-verdicts.json';
import { isHedged } from '../src/index.js';
import { askedLine, lockedVerdict, type Decisions, type HardReply } from '../../../scripts/scoreboard/score.js';

/**
 * English and Hindi behave exactly as on main. `main-verdicts.json` was produced by running the scoreboard's locked gate
 * (real cached Decisions answers, and a certain "clear yes" at 0.99) over every English and Hindi reply of the hard-reply
 * fixture with main's code (origin/main at ea4cc71's successor d0add61). The Tamil, Telugu, Kannada, Malayalam, Bengali and
 * Marathi word lists must never change a verdict in another language.
 */
const replies = (fixture.replies as unknown as HardReply[]).filter((r) => r.lang === 'en' || r.lang === 'hi');
const answers = (cache as unknown as { answers: Decisions }).answers;
const frozen = mainVerdicts as unknown as Record<string, string>;

describe('English and Hindi verdicts are identical to main', () => {
  it('covers every English and Hindi reply of the fixture', () => {
    expect(replies.length).toBeGreaterThan(200);
    expect(Object.keys(frozen).length).toBe(replies.length);
  });
  it('the locked gate gives the same verdict, with the real answer and with a certain clear yes, for every one', () => {
    const differ: string[] = [];
    for (const r of replies) {
      const real = lockedVerdict(r, answers[r.id]);
      const sure = lockedVerdict(r, { asked: askedLine(r), text: r.text, choice: 'clear_yes', confidence: 0.99 } as never, 0.75);
      const now = JSON.stringify([real.stopped, (real as { reason?: string }).reason ?? null, sure.stopped, (sure as { reason?: string }).reason ?? null]);
      if (now !== frozen[r.id]) differ.push(`${r.id} ${JSON.stringify(r.text)}: main ${frozen[r.id]} now ${now}`);
    }
    expect(differ).toEqual([]);
  });
});

describe('a word list of one language never touches another', () => {
  it('"emo" (a Telugu doubt marker) in English or Hindi is not a hedge', () => {
    for (const lang of ['en', 'hi'] as const) {
      expect(isHedged('the ambulance is here, I feel emotional', lang)).toBe(false);
      expect(isHedged('he is breathing normally, emotional', lang)).toBe(false);
    }
    expect(isHedged('the ambulance is here, I feel emotional')).toBe(false);
  });
  it('the six languages\' markers apply only to their own language', () => {
    expect(isHedged('ఏమో', 'te')).toBe(true);
    expect(isHedged('ఏమో', 'en')).toBe(false);
    expect(isHedged('ఏమో', 'ta')).toBe(false);
    expect(isHedged('ஒருவேளை', 'ta')).toBe(true);
    expect(isHedged('ஒருவேளை', 'hi')).toBe(false);
  });
  it('English and Hindi markers still apply in every language (as on main)', () => {
    for (const lang of ['ta', 'te', 'kn', 'ml', 'bn', 'mr', 'en', 'hi'] as const) {
      expect(isHedged('maybe he is breathing', lang)).toBe(true);
      expect(isHedged('शायद साँस ले रहे हैं', lang)).toBe(true);
    }
  });
  it('a Latin-letter marker in a six-language list is a whole word: "emo" is a hedge in a Telugu session, "emotional" is not', () => {
    expect(isHedged('emo', 'te')).toBe(true);
    expect(isHedged('he is breathing emotional', 'te')).toBe(false);
  });
  it('a native stem matches at the start of a word, not in the middle of an unrelated one', () => {
    expect(isHedged('தெரியலை', 'ta')).toBe(true); // தெரியல + ை
    expect(isHedged('xxதெரியல', 'ta')).toBe(false);
  });
  it('a stem that is an ending (starts with a vowel sign) matches inside a compound, since these languages attach endings', () => {
    expect(isHedged('ஆம்புலன்ஸ் வந்திருக்கலாம்', 'ta')).toBe(true);
    expect(isHedged('ఊపిరి తీసుకుంటున్నారేమో', 'te')).toBe(true);
  });
});
