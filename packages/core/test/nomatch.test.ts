import { describe, expect, it } from 'vitest';
import { LANGS, LINES, NO_MATCH_CPR_GAP_MS, NO_MATCH_MEMORY_START, decideNoMatch, type NoMatchInput } from '../src/index.js';

const q = (over: Partial<NoMatchInput> = {}): NoMatchInput => ({ phase: 'ASK_BREATHING', episode: 1, stretch: 1, now: 1000, speaking: false, questionSpoken: true, ...over });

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

  it('during CPR, replies at most twice per stretch, at least the gap apart', () => {
    const c = (now: number, over: Partial<NoMatchInput> = {}) => q({ phase: 'CPR', episode: 3, now, ...over });
    const a = decideNoMatch(c(50_000), NO_MATCH_MEMORY_START);
    expect(a.reply).toBe(true);
    const b = decideNoMatch(c(50_000 + NO_MATCH_CPR_GAP_MS - 1), a.memory);
    expect(b.reply).toBe(false);
    const t2 = 50_000 + NO_MATCH_CPR_GAP_MS;
    const second = decideNoMatch(c(t2), b.memory);
    expect(second.reply).toBe(true);
    // the cap: no third reply however long it has been
    expect(decideNoMatch(c(t2 + 10 * NO_MATCH_CPR_GAP_MS), second.memory).reply).toBe(false);
  });

  it('a new CPR stretch (restart after recovery) gets its allowance back', () => {
    let m = NO_MATCH_MEMORY_START;
    for (let i = 0; i < 2; i++) m = decideNoMatch(q({ phase: 'CPR', episode: 3, now: 50_000 + i * NO_MATCH_CPR_GAP_MS }), m).memory;
    expect(decideNoMatch(q({ phase: 'CPR', episode: 3, now: 500_000 }), m).reply).toBe(false);
    expect(decideNoMatch(q({ phase: 'CPR', episode: 9, stretch: 2, now: 500_000 }), m).reply).toBe(true);
  });

  it('never replies in the stop-confirmation questions, and does not use up the allowance there', () => {
    for (const phase of ['CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'] as const) expect(decideNoMatch(q({ phase }), NO_MATCH_MEMORY_START).reply).toBe(false);
    const m = decideNoMatch(q({ phase: 'CONFIRM_BREATHING' }), NO_MATCH_MEMORY_START).memory;
    expect(decideNoMatch(q({ phase: 'CPR', episode: 4, now: 2000 }), m).reply).toBe(true);
  });

  it('waits until the question has been spoken in full, without using up its reply', () => {
    const early = decideNoMatch(q({ questionSpoken: false }), NO_MATCH_MEMORY_START);
    expect(early.reply).toBe(false);
    expect(decideNoMatch(q({ now: 3000 }), early.memory).reply).toBe(true);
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
