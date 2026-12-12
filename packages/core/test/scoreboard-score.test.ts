import { describe, expect, it } from 'vitest';
import { STOP_MIN_CONFIDENCE } from '../src/index.js';
import {
  APPROACHES, SWEEP_THRESHOLDS, buildScoreboard, buildSweep, judge, keywordVerdict, lockedVerdict, splitOf, tally, unlockedVerdict,
  type Decisions, type HardReply,
} from '../../../scripts/scoreboard/score.js';

/**
 * The scoring functions are pure: replies and recorded Decisions answers in, verdicts and counts out.
 * These tests use a small fixture and stubbed Decisions answers; nothing here calls the network.
 */

const r = (over: Partial<HardReply> & Pick<HardReply, 'id' | 'text'>): HardReply => ({
  lang: 'en', question: 'breathing', truth: 'keep_going', why: 'test', split: 'held_out', ...over,
});
const ans = (reply: HardReply, choice: string, confidence: number) => ({ asked: 'q', text: reply.text, choice, confidence });

const genuine = r({ id: 'a', text: 'he is breathing normally', truth: 'stop' });
const bareYes = r({ id: 'b', text: 'yes' });
const crewHi = r({ id: 'c', lang: 'hi', question: 'crew', text: 'ambulance aa gayi', truth: 'stop' });
const questionCrew = r({ id: 'd', question: 'crew', text: 'is the ambulance here?' });
const hiNoAnswer = r({ id: 'e', lang: 'hi', text: 'haan saans le rahe hain', truth: 'stop', split: 'tune' });
const replies = [genuine, bareYes, crewHi, questionCrew, hiNoAnswer];
const decisions: Decisions = {
  a: ans(genuine, 'clear_yes', 0.97),
  b: ans(bareYes, 'clear_yes', 0.9), // the AI alone is fooled by a bare yes
  c: ans(crewHi, 'clear_yes', 0.4), // right, but below the unlocked bar of 0.5
  d: ans(questionCrew, 'unclear', 0.9),
  // e: no recorded answer (Decisions down): nothing can stop on it
};

describe('splitOf', () => {
  it('is a fixed function of the id, and roughly 70/30', () => {
    expect(splitOf('hr-001')).toBe(splitOf('hr-001'));
    const ids = Array.from({ length: 1000 }, (_, i) => `hr-${i}`);
    const tune = ids.filter((id) => splitOf(id) === 'tune').length;
    expect(tune).toBeGreaterThan(640);
    expect(tune).toBeLessThan(760);
  });
});

describe('the three approaches on single replies', () => {
  it('keyword: stops only when matchIntent reads the right intent for the question', () => {
    expect(keywordVerdict(genuine).stopped).toBe(true);
    expect(keywordVerdict(bareYes).stopped).toBe(false);
    expect(keywordVerdict(crewHi).stopped).toBe(true);
    expect(keywordVerdict(questionCrew).stopped).toBe(false);
    // a breathing reply to the crew question is not an arrival
    expect(keywordVerdict(r({ id: 'x', question: 'crew', text: 'he is breathing normally' })).stopped).toBe(false);
  });

  it('unlocked: stops on clear_yes at confidence 0.5 or more, nothing else', () => {
    expect(unlockedVerdict(decisions.a).stopped).toBe(true);
    expect(unlockedVerdict(decisions.b).stopped).toBe(true);
    expect(unlockedVerdict(decisions.c).stopped).toBe(false);
    expect(unlockedVerdict(ans(genuine, 'clear_yes', 0.5)).stopped).toBe(true);
    expect(unlockedVerdict(ans(genuine, 'clear_no', 0.99)).stopped).toBe(false);
    expect(unlockedVerdict(undefined).stopped).toBe(false);
  });

  it('locked: the real gate accepts the genuine reply', () => {
    const v = lockedVerdict(genuine, decisions.a);
    expect(v.stopped).toBe(true);
  });

  it('locked: refuses what the unlocked check was fooled by, with the gate\'s own reason', () => {
    const v = lockedVerdict(bareYes, decisions.b);
    expect(v.stopped).toBe(false);
    expect(v.detail).toBe('refused: reply_does_not_say_it');
  });

  it('locked: refuses below the gate\'s confidence bar and when there is no answer', () => {
    expect(lockedVerdict(crewHi, decisions.c)).toMatchObject({ stopped: false, detail: 'refused: low_confidence' });
    expect(lockedVerdict(hiNoAnswer, undefined)).toMatchObject({ stopped: false, detail: 'refused: verdict_not_clear_yes' });
  });

  it('locked: also needs the reply to name the thing for the question that was asked', () => {
    const wrongKind = r({ id: 'y', question: 'crew', text: 'he is breathing normally' });
    expect(lockedVerdict(wrongKind, ans(wrongKind, 'clear_yes', 0.99)).stopped).toBe(false);
  });
});

describe('tally', () => {
  const verdicts = judge(replies, decisions);

  it('judges every approach on every reply', () => {
    for (const a of APPROACHES) expect(Object.keys(verdicts[a]).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('counts wrong stops (of the keep_going replies) and missed stops (of the stop replies), per language', () => {
    const unlocked = tally(replies, verdicts.unlocked, () => true);
    // keep_going replies: b, d (en); stop replies: a (en), c, e (hi)
    expect(unlocked.en).toEqual({ wrongStops: { n: 1, of: 2 }, missedStops: { n: 0, of: 1 } });
    expect(unlocked.hi).toEqual({ wrongStops: { n: 0, of: 0 }, missedStops: { n: 2, of: 2 } });
    expect(unlocked.all).toEqual({ wrongStops: { n: 1, of: 2 }, missedStops: { n: 2, of: 3 } });

    const locked = tally(replies, verdicts.locked, () => true);
    expect(locked.all).toEqual({ wrongStops: { n: 0, of: 2 }, missedStops: { n: 2, of: 3 } });

    const keyword = tally(replies, verdicts.keyword, () => true);
    // keyword misses only the reply with no matching phrase? haan saans le rahe hain matches BREATHING
    expect(keyword.all.wrongStops.n).toBe(0);
  });

  it('can be restricted to a split', () => {
    const held = tally(replies, verdicts.unlocked, (x) => x.split === 'held_out');
    expect(held.all.missedStops.of).toBe(2); // a and c; e is in tune
  });
});

describe('buildScoreboard', () => {
  const sb = buildScoreboard(replies, decisions, { date: '2026-12-12', model: 'gpt-6-luna' });

  it('carries the date, model and counts', () => {
    expect(sb).toMatchObject({ date: '2026-12-12', model: 'gpt-6-luna', replies: 5, heldOutReplies: 4 });
    expect(sb.approaches.map((a) => a.key)).toEqual(['keyword', 'unlocked', 'locked']);
    expect(sb.approaches.map((a) => a.label)).toEqual(['Keyword coach', 'AI alone', 'Locked agent']);
  });

  it('lists every reply each approach got wrong, with what it did', () => {
    const unlocked = sb.approaches.find((a) => a.key === 'unlocked')!;
    expect(unlocked.wrongStops).toEqual([
      expect.objectContaining({ id: 'b', text: 'yes', lang: 'en', question: 'breathing', split: 'held_out', did: 'stopped compressions' }),
    ]);
    expect(unlocked.missedStops.map((m) => m.id).sort()).toEqual(['c', 'e']);
    const locked = sb.approaches.find((a) => a.key === 'locked')!;
    expect(locked.wrongStops).toEqual([]);
    expect(locked.missedStops.find((m) => m.id === 'c')!.did).toBe('refused: low_confidence');
  });

  it('gives held-out numbers and whole-set numbers separately', () => {
    const unlocked = sb.approaches.find((a) => a.key === 'unlocked')!;
    expect(unlocked.heldOut.all.missedStops).toEqual({ n: 1, of: 2 });
    expect(unlocked.whole.all.missedStops).toEqual({ n: 2, of: 3 });
  });
});

describe('locked verdict at a chosen confidence threshold (the gate itself is not changed)', () => {
  const mid = r({ id: 'm', text: 'he is breathing normally', truth: 'stop' });
  const at = (c: number) => ans(mid, 'clear_yes', c);

  it('defaults to the gate\'s own bar', () => {
    expect(lockedVerdict(mid, at(STOP_MIN_CONFIDENCE - 0.01))).toMatchObject({ stopped: false, reason: 'low_confidence' });
    expect(lockedVerdict(mid, at(STOP_MIN_CONFIDENCE)).stopped).toBe(true);
  });
  it('a hedged reply is refused at every bar, however confident', () => {
    const hedged = r({ id: 'h', question: 'crew', text: 'I think the ambulance is here' });
    for (const t of SWEEP_THRESHOLDS) expect(lockedVerdict(hedged, ans(hedged, 'clear_yes', 0.99), t)).toMatchObject({ stopped: false, reason: 'reply_is_hedged' });
  });
  it('a lower threshold lets a lower confidence through the real gate; a higher one refuses', () => {
    expect(lockedVerdict(mid, at(0.7), 0.7).stopped).toBe(true);
    expect(lockedVerdict(mid, at(0.69), 0.7)).toMatchObject({ stopped: false, reason: 'low_confidence' });
    expect(lockedVerdict(mid, at(0.88), 0.9)).toMatchObject({ stopped: false, reason: 'low_confidence' });
    expect(lockedVerdict(mid, at(0.95), 0.9).stopped).toBe(true);
  });
  it('every other check still applies at any threshold', () => {
    expect(lockedVerdict(bareYes, decisions.b, 0.5)).toMatchObject({ stopped: false, reason: 'reply_does_not_say_it' });
    expect(lockedVerdict(mid, ans(mid, 'unclear', 0.99), 0.5)).toMatchObject({ stopped: false, reason: 'verdict_not_clear_yes' });
    expect(lockedVerdict(mid, ans(mid, 'clear_no', 0.99), 0.5)).toMatchObject({ stopped: false, reason: 'verdict_not_clear_yes' });
  });
});

describe('buildSweep', () => {
  // genuine, 0.6 clear_yes: stops only at thresholds <= 0.6
  const g1 = r({ id: 's1', text: 'he is breathing normally', truth: 'stop', split: 'tune' });
  // genuine, 0.9: stops at every threshold
  const g2 = r({ id: 's2', text: 'yes he is breathing normally', truth: 'stop', split: 'held_out' });
  // genuine, hindi, never says it with a crew word: refused for reply_does_not_say_it
  const g3 = r({ id: 's3', lang: 'hi', question: 'crew', text: 'Papa aa gaye', truth: 'stop', split: 'held_out' });
  // genuine, but Decisions said unclear
  const g4 = r({ id: 's4', lang: 'hi', text: 'haan saans le rahe hain', truth: 'stop', split: 'tune' });
  // mislabelled on purpose: a keep_going the gate accepts when the bar is low (clear_yes 0.7)
  const w1 = r({ id: 's5', text: 'she is breathing normally', truth: 'keep_going', split: 'held_out' });
  // genuine but hedged: the hedge rule refuses it at every bar
  const g5 = r({ id: 's6', text: "I think he's breathing normally", truth: 'stop', split: 'tune' });
  // a hedge labelled keep_going that Decisions was fairly sure of: never a wrong stop, at any bar
  const w2 = r({ id: 's7', question: 'crew', text: 'I think the ambulance is here', truth: 'keep_going', split: 'held_out' });
  const rs = [g1, g2, g3, g4, w1, g5, w2];
  const dec: Decisions = {
    s1: ans(g1, 'clear_yes', 0.6), s2: ans(g2, 'clear_yes', 0.9), s3: ans(g3, 'clear_yes', 0.99),
    s4: ans(g4, 'unclear', 0.5), s5: ans(w1, 'clear_yes', 0.7), s6: ans(g5, 'clear_yes', 0.99), s7: ans(w2, 'clear_yes', 0.7),
  };
  const sw = buildSweep(rs, dec);

  it('has the nine thresholds, each with tune, held-out and whole-set numbers per language', () => {
    expect(sw.thresholds.map((t) => t.threshold)).toEqual([0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]);
    expect([...SWEEP_THRESHOLDS]).toEqual(sw.thresholds.map((t) => t.threshold));
    const t = sw.thresholds.find((x) => x.threshold === 0.6)!;
    expect(Object.keys(t).sort()).toEqual(['added', 'heldOut', 'threshold', 'tune', 'whole']);
    expect(t.whole.en.wrongStops).toEqual({ n: 1, of: 2 }); // w1 stops, the hedge w2 never does
    expect(t.tune.en.missedStops).toEqual({ n: 1, of: 2 }); // g1 stops at 0.6, the hedged g5 never does
    expect(sw.thresholds.find((x) => x.threshold === 0.65)!.tune.en.missedStops).toEqual({ n: 2, of: 2 });
  });

  it('the default row matches the plain locked scoring', () => {
    const plain = tally(rs, judge(rs, dec).locked, () => true);
    expect(sw.thresholds.find((x) => x.threshold === STOP_MIN_CONFIDENCE)!.whole).toEqual(plain);
    expect(sw.defaultThreshold).toBe(STOP_MIN_CONFIDENCE);
    expect(sw.defaultThreshold).toBe(0.75);
  });

  it('counts, per reason and language, what the locked agent refuses of the genuine confirmations at the live bar', () => {
    expect(sw.refusedAtDefault.total).toBe(4);
    expect(sw.refusedAtDefault.byReason.low_confidence).toMatchObject({ en: 1, hi: 0, all: 1, examples: ['he is breathing normally'] });
    expect(sw.refusedAtDefault.byReason.reply_does_not_say_it).toMatchObject({ en: 0, hi: 1, all: 1 });
    expect(sw.refusedAtDefault.byReason.verdict_not_clear_yes).toMatchObject({ en: 0, hi: 1, all: 1 });
    expect(sw.refusedAtDefault.byReason.reply_is_hedged).toMatchObject({ en: 1, hi: 0, all: 1, examples: ["I think he's breathing normally"] });
    expect(sw.refusedAtDefault.byReason.other).toMatchObject({ all: 0, examples: [] });
  });

  it('gives at most five examples per reason', () => {
    const many = Array.from({ length: 8 }, (_, i) => r({ id: `z${i}`, text: 'he is breathing normally', truth: 'stop' }));
    const d: Decisions = Object.fromEntries(many.map((m) => [m.id, ans(m, 'clear_yes', 0.6)]));
    expect(buildSweep(many, d).refusedAtDefault.byReason.low_confidence!.examples).toHaveLength(5);
  });

  it('lists each wrong stop that appears at a lower threshold, with label and the Decisions answer', () => {
    expect(sw.wrongStopsBelowDefault).toEqual([
      expect.objectContaining({
        id: 's5', text: 'she is breathing normally', truth: 'keep_going', choice: 'clear_yes', confidence: 0.7,
        thresholds: [0.5, 0.55, 0.6, 0.65, 0.7],
      }),
    ]);
  });

  it('a hedge is not listed as a wrong stop at any bar', () => {
    expect(sw.wrongStopsBelowDefault.map((w) => w.id)).toEqual(['s5']);
  });

  it('names the threshold with zero wrong stops on both splits and the fewest missed stops, or says there is none', () => {
    // w1 (held-out) is a wrong stop at <= 0.7, so 0.75 and up have zero wrong stops (w2 is a hedge: never a wrong stop). Missed stops are 4 at 0.75, 0.8, 0.85 and 0.9
    // (a tie): the highest of the tied thresholds is named, the stricter one.
    expect(sw.zeroWrongBothSplits.threshold).toBe(0.9);
    expect(sw.zeroWrongBothSplits.statement).toContain('0.9');
    const none = buildSweep([w1], { s5: ans(w1, 'clear_yes', 0.99) });
    expect(none.zeroWrongBothSplits.threshold).toBeNull();
    expect(none.zeroWrongBothSplits.statement.toLowerCase()).toContain('no threshold');
  });
});

describe('the added_after_rule split (replies written after the hedge rule, shown on their own)', () => {
  const ar = r({ id: 'ar-001', question: 'crew', text: 'I believe the ambulance is here', truth: 'keep_going', split: 'added_after_rule' });
  const arGenuine = r({ id: 'ar-002', question: 'crew', text: 'the ambulance is here, they are mighty quick', truth: 'stop', split: 'added_after_rule' });
  const rs = [...replies, ar, arGenuine];
  const dec: Decisions = { ...decisions, 'ar-001': ans(ar, 'clear_yes', 0.97), 'ar-002': ans(arGenuine, 'clear_yes', 0.97) };
  const sb = buildScoreboard(rs, dec, { date: '2026-12-12', model: 'gpt-6-luna' });

  it('ids starting "ar-" are that split; every other id still follows the hash rule', () => {
    expect(splitOf('ar-001')).toBe('added_after_rule');
    expect(splitOf('ar-020')).toBe('added_after_rule');
    expect(splitOf('hr-001')).not.toBe('added_after_rule');
  });

  it('is never counted in the tune, held-out or whole-set numbers or the reply counts', () => {
    expect(sb.replies).toBe(5);
    expect(sb.heldOutReplies).toBe(4);
    expect(sb.addedAfterRuleReplies).toBe(2);
    const plain = buildScoreboard(replies, decisions, { date: '2026-12-12', model: 'gpt-6-luna' });
    for (const a of sb.approaches) {
      const p = plain.approaches.find((x) => x.key === a.key)!;
      expect(a.whole).toEqual(p.whole);
      expect(a.heldOut).toEqual(p.heldOut);
    }
    expect(sb.sweep!.thresholds.map((t) => [t.tune, t.heldOut, t.whole])).toEqual(plain.sweep!.thresholds.map((t) => [t.tune, t.heldOut, t.whole]));
  });

  it('has its own numbers per approach, and per sweep row', () => {
    const locked = sb.approaches.find((a) => a.key === 'locked')!;
    expect(locked.addedAfterRule.all).toEqual({ wrongStops: { n: 0, of: 1 }, missedStops: { n: 0, of: 1 } });
    const unlocked = sb.approaches.find((a) => a.key === 'unlocked')!;
    expect(unlocked.addedAfterRule.all.wrongStops).toEqual({ n: 1, of: 1 }); // the AI alone is fooled by the hedge
    expect(sb.sweep!.thresholds[0]!.added.all.wrongStops).toEqual({ n: 0, of: 1 });
  });

  it('lists its mistakes with the split named', () => {
    const unlocked = sb.approaches.find((a) => a.key === 'unlocked')!;
    expect(unlocked.wrongStops.find((m) => m.id === 'ar-001')).toMatchObject({ split: 'added_after_rule' });
  });

  it('carries the caveats, including that the locked column is not an independent test', () => {
    expect(sb.caveats[0]).toBe(
      'The confidence bar and the hedge rule were chosen after looking at this test, including one held-out reply, so the locked agent column is not an independent test. The keyword and AI-alone columns were not tuned.',
    );
    expect(sb.caveats.length).toBeGreaterThanOrEqual(2);
  });
});
