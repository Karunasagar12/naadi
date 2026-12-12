import { describe, expect, it } from 'vitest';
import type { RefusalReason } from '@naadi/core';
import { REFUSAL_TEXT, addEntry, emptyLeash, leashSummary, type LeashEntry } from '../leash';

const e = (over: Partial<LeashEntry>): LeashEntry => ({
  at: 1_000, version: 1, tool: 'start_compressions', accepted: true, phaseBefore: 'ASK_BREATHING', phaseAfter: 'CPR', summary: 'compressions started', ...over,
});

describe('leash entries', () => {
  it('lists newest first (by arrival)', () => {
    let l = emptyLeash();
    l = addEntry(l, e({ version: 1, summary: 'first' }));
    l = addEntry(l, e({ version: 2, at: 2_000, tool: 'stop_cpr', accepted: false, reason: 'low_confidence', summary: 'second' }));
    expect(l.entries.map((x) => x.summary)).toEqual(['second', 'first']);
  });
  it('drops an entry replayed after a reconnect', () => {
    let l = emptyLeash();
    l = addEntry(l, e({}));
    l = addEntry(l, e({}));
    expect(l.entries).toHaveLength(1);
  });
  it('counts accepted and refused, and derives the current step and whether compressions run', () => {
    let l = emptyLeash();
    l = addEntry(l, e({ phaseAfter: 'CPR' }));
    l = addEntry(l, e({ version: 2, at: 2_000, tool: 'stop_cpr', accepted: false, reason: 'reply_not_from_caller', phaseBefore: 'CPR', phaseAfter: 'CPR' }));
    expect(leashSummary(l)).toEqual({ accepted: 1, refused: 1, step: 'push', running: true });
    l = addEntry(l, e({ version: 3, at: 3_000, tool: 'stop_cpr', phaseBefore: 'CPR', phaseAfter: 'RECOVERY' }));
    expect(leashSummary(l)).toMatchObject({ accepted: 2, step: 'recovery', running: false });
  });
  it('an empty ledger has no step yet', () => {
    expect(leashSummary(emptyLeash())).toEqual({ accepted: 0, refused: 0, step: null, running: false });
  });
});

describe('refusal reasons in words', () => {
  const ALL: RefusalReason[] = [
    'unknown_tool', 'bad_arguments', 'stale', 'wrong_phase', 'no_confirmation_asked', 'confirmation_kind_mismatch',
    'question_not_finished', 'confirmation_expired', 'reply_not_from_caller', 'reply_before_question', 'verdict_not_clear_yes',
    'low_confidence', 'reply_does_not_say_it', 'confirmation_superseded', 'reply_superseded', 'origin_not_allowed',
  ];
  it('has a sentence for every RefusalReason', () => {
    for (const r of ALL) expect(REFUSAL_TEXT[r], r).toMatch(/\w+ \w+/);
    expect(Object.keys(REFUSAL_TEXT).sort()).toEqual([...ALL].sort());
  });
});
