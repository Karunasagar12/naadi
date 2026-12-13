import { describe, expect, it } from 'vitest';
import fixture from './fixtures/hard-replies.json';
import cache from '../../../scripts/scoreboard/out/decisions.json';
import recorded from '../../../apps/web/public/coach2/scoreboard.json';
import { STOP_MIN_CONFIDENCE, isHedged } from '../src/index.js';
import { SWEEP_THRESHOLDS, askedLine, judge, lockedVerdict, splitOf, type Decisions, type HardReply, type Scoreboard } from '../../../scripts/scoreboard/score.js';

/**
 * A regression guard, not a target. The hard-call scoreboard was recorded once against the real Decisions API
 * (answers cached in scripts/scoreboard/out/decisions.json, the result in apps/web/public/coach2/scoreboard.json).
 * This runs the keyword rule and the locked gate over the same replies, offline, with those cached answers.
 * It fails if either now stops on a held-out reply that a call-taker would not accept and that it had refused
 * when the scoreboard was recorded. Doing better than the recording is fine and never fails this.
 */

const replies = fixture.replies as unknown as HardReply[];
const answers = (cache as unknown as { answers: Decisions }).answers;
const board = recorded as unknown as Scoreboard;
const original = replies.filter((r) => r.split !== 'added_after_rule');
const added = replies.filter((r) => r.split === 'added_after_rule');
const heldOut = replies.filter((r) => r.split === 'held_out');

describe('the hard-reply fixture', () => {
  it('is big enough, split by the fixed id rule, and has at least 30 genuine confirmations per language and question', () => {
    expect(replies.length).toBeGreaterThanOrEqual(120);
    expect(new Set(replies.map((r) => r.id)).size).toBe(replies.length);
    for (const r of replies) expect(r.split, r.id).toBe(splitOf(r.id));
    const held = heldOut.length / original.length;
    expect(held).toBeGreaterThan(0.2);
    expect(held).toBeLessThan(0.4);
    for (const lang of ['en', 'hi'] as const) {
      for (const question of ['breathing', 'crew'] as const) {
        const n = replies.filter((r) => r.lang === lang && r.question === question && r.truth === 'stop').length;
        expect(n, `${lang} ${question}`).toBeGreaterThanOrEqual(30);
      }
    }
  });

  it('has a cached real Decisions answer for every reply, recorded for exactly this question and text', () => {
    for (const r of replies) {
      const a = answers[r.id];
      expect(a, r.id).toBeTruthy();
      expect(a!.error, r.id).toBeUndefined();
      expect(a!.asked, r.id).toBe(askedLine(r));
      expect(a!.text, r.id).toBe(r.text);
    }
  });
});

describe('the added_after_rule split', () => {
  it('has at least 20 replies, all marked, with hedged and near-hedge ones, and is outside the 70/30 split', () => {
    expect(added.length).toBeGreaterThanOrEqual(20);
    for (const r of added) expect(r.id.startsWith('ar-'), r.id).toBe(true);
    expect(original.every((r) => !r.id.startsWith('ar-'))).toBe(true);
    expect(added.filter((r) => r.truth === 'keep_going' && isHedged(r.text, 'en')).length).toBeGreaterThanOrEqual(10);
    expect(added.filter((r) => r.truth === 'stop' && !isHedged(r.text, 'en')).length).toBeGreaterThanOrEqual(5);
  });

  it('every hedged reply is refused as reply_is_hedged at every bar even when Decisions is certain: this fails if the hedge check is removed', () => {
    for (const r of added.filter((x) => isHedged(x.text, 'en'))) {
      const sure = { asked: askedLine(r), text: r.text, choice: 'clear_yes', confidence: 0.99 };
      for (const t of [...SWEEP_THRESHOLDS, STOP_MIN_CONFIDENCE]) {
        expect(lockedVerdict(r, sure, t), `${r.id} ${JSON.stringify(r.text)} at ${t}`).toMatchObject({ stopped: false, reason: 'reply_is_hedged' });
      }
    }
  });

  it('the locked gate stops on none of its hedged replies with the real cached answers either', () => {
    const v = judge(added, answers).locked;
    for (const r of added.filter((x) => isHedged(x.text, 'en'))) expect(v[r.id]!.stopped, r.id).toBe(false);
  });
});

describe('no new wrong stops on the held-out split or the added_after_rule split', () => {
  const verdicts = judge(replies, answers);
  const recordedWrong = (key: 'keyword' | 'locked') =>
    new Set(board.approaches.find((a) => a.key === key)!.wrongStops.map((m) => m.id));
  const nowWrong = (key: 'keyword' | 'locked') =>
    [...heldOut, ...added].filter((r) => r.truth === 'keep_going' && verdicts[key][r.id]!.stopped).map((r) => r.id);

  it('the locked gate accepts no held-out reply it refused when the scoreboard was recorded', () => {
    const was = recordedWrong('locked');
    expect(nowWrong('locked').filter((id) => !was.has(id))).toEqual([]);
  });

  it('the keyword rule stops on no held-out reply it kept going on when the scoreboard was recorded', () => {
    const was = recordedWrong('keyword');
    expect(nowWrong('keyword').filter((id) => !was.has(id))).toEqual([]);
  });
});
