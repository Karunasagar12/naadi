import { describe, expect, it } from 'vitest';
import { LANGS, LINES, NO_MATCH_CPR_GAP_MS, NO_MATCH_MEMORY_START, decideNoMatch, type NoMatchInput } from '../src/index.js';

const q = (over: Partial<NoMatchInput> = {}): NoMatchInput => ({ phase: 'ASK_BREATHING', episode: 1, now: 1000, speaking: false, ...over });

describe('decideNoMatch', () => {
  it('replies to unmatched speech while a question is open', () => {
    expect(decideNoMatch(q(), NO_MATCH_MEMORY_START).reply).toBe(true);
    expect(decideNoMatch(q({ phase: 'ASK_RESPONSIVE' }), NO_MATCH_MEMORY_START).reply).toBe(true);
  });

  it('replies once per question, not again for the same one', () => {
    const first = decideNoMatch(q(), NO_MATCH_MEMORY_START);
    expect(decideNoMatch(q({ now: 9000 }), first.memory).reply).toBe(false);
    // the next question gets its own reply
    expect(decideNoMatch(q({ phase: 'ASK_RESPONSIVE', episode: 2, now: 9500 }), first.memory).reply).toBe(true);
  });

  it('during CPR, replies at most once per gap', () => {
    const a = decideNoMatch(q({ phase: 'CPR', episode: 3, now: 50_000 }), NO_MATCH_MEMORY_START);
    expect(a.reply).toBe(true);
    const b = decideNoMatch(q({ phase: 'CPR', episode: 3, now: 50_000 + NO_MATCH_CPR_GAP_MS - 1 }), a.memory);
    expect(b.reply).toBe(false);
    expect(decideNoMatch(q({ phase: 'CPR', episode: 3, now: 50_000 + NO_MATCH_CPR_GAP_MS }), b.memory).reply).toBe(true);
  });

  it('CPR confirm questions use the CPR gap too', () => {
    const a = decideNoMatch(q({ phase: 'CONFIRM_BREATHING', episode: 4, now: 60_000 }), NO_MATCH_MEMORY_START);
    expect(a.reply).toBe(true);
    expect(decideNoMatch(q({ phase: 'CONFIRM_AMBULANCE', episode: 5, now: 61_000 }), a.memory).reply).toBe(false);
  });

  it('stays quiet when Naadi is already speaking, without using up the reply', () => {
    const quiet = decideNoMatch(q({ speaking: true }), NO_MATCH_MEMORY_START);
    expect(quiet.reply).toBe(false);
    expect(decideNoMatch(q({ now: 2000 }), quiet.memory).reply).toBe(true);
  });

  it('never replies outside questions and CPR', () => {
    for (const phase of ['IDLE', 'LISTEN', 'CONSCIOUS', 'POSITION', 'RECOVERY', 'HANDOVER'] as const)
      expect(decideNoMatch(q({ phase }), NO_MATCH_MEMORY_START).reply).toBe(false);
  });

  it('does not mutate the memory it is given', () => {
    const m = { ...NO_MATCH_MEMORY_START };
    decideNoMatch(q(), m);
    expect(m).toEqual(NO_MATCH_MEMORY_START);
  });
});

describe('NO_MATCH line', () => {
  it('is written in every language and is short', () => {
    for (const l of LANGS) {
      const t = LINES[l].NO_MATCH;
      expect(t.length).toBeGreaterThan(10);
      expect(t.length).toBeLessThan(90);
    }
  });
});
