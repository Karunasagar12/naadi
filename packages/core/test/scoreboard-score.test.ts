import { describe, expect, it } from 'vitest';
import {
  APPROACHES, buildScoreboard, judge, keywordVerdict, lockedVerdict, splitOf, tally, unlockedVerdict,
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
