import { describe, expect, it } from 'vitest';
import type { RefusalReason } from '@naadi/core';
import { REFUSAL_TEXT, reasonText, addEntry, emptyLeash, leashSummary, type LeashEntry } from '../leash';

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
    'low_confidence', 'reply_is_hedged', 'reply_does_not_say_it', 'confirmation_superseded', 'reply_superseded', 'origin_not_allowed', 'bad_language', 'fallback_cannot_stop',
  ];
  it('has a sentence for every RefusalReason', () => {
    for (const r of ALL) expect(REFUSAL_TEXT[r], r).toMatch(/\w+ \w+/);
    expect(Object.keys(REFUSAL_TEXT).sort()).toEqual([...ALL].sort());
  });
  it('says a hedged reply sounded unsure', () => {
    expect(REFUSAL_TEXT.reply_is_hedged).toBe('The reply sounded unsure.');
  });
});

describe('reasonText (server-side reasons and unknown values)', () => {
  const entry = (over: Partial<LeashEntry>): LeashEntry => ({ at: 1, version: 1, tool: 'stop_cpr', accepted: false, phaseBefore: 'CPR', phaseAfter: 'CPR', summary: 's', ...over });
  it('has plain English for the reasons only the server adds', () => {
    expect(reasonText(entry({ reason: 'caller_still_speaking' as never }))).toMatch(/still (talking|speaking)/i);
    expect(reasonText(entry({ reason: 'handled_by_fallback' as never }))).toMatch(/keyword coach/i);
    expect(reasonText(entry({ reason: 'not_floor_holder' as never }))).toMatch(/not in charge/i);
  });
  it('a voice_guard entry says the voice was muted, with or without a reason', () => {
    expect(reasonText(entry({ tool: 'voice_guard' }))).toMatch(/muted/i);
    expect(reasonText(entry({ tool: 'voice_guard', reason: 'whatever' as never }))).toMatch(/muted/i);
  });
  it('an unknown reason shows the raw value, never blank', () => {
    expect(reasonText(entry({ reason: 'brand_new_reason' as never }))).toBe('brand_new_reason');
  });
  it('known core reasons still use their sentence; no reason gives an empty string', () => {
    expect(reasonText(entry({ reason: 'low_confidence' }))).toBe(REFUSAL_TEXT.low_confidence);
    expect(reasonText(entry({ reason: undefined }))).toBe('');
  });
});
