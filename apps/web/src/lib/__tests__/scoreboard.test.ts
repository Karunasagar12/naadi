import { describe, expect, it } from 'vitest';
import real from '../../../public/coach2/scoreboard.json';
import { countText, dateText, isScoreboard, loadScoreboard, scoreboardView, sweepView, type ScoreboardData, type SweepData } from '../scoreboard';

const cell = (wn: number, wof: number, mn: number, mof: number) => ({ wrongStops: { n: wn, of: wof }, missedStops: { n: mn, of: mof } });
const group = (en: ReturnType<typeof cell>, hi: ReturnType<typeof cell>) => ({
  en, hi, all: cell(en.wrongStops.n + hi.wrongStops.n, en.wrongStops.of + hi.wrongStops.of, en.missedStops.n + hi.missedStops.n, en.missedStops.of + hi.missedStops.of),
});
const data: ScoreboardData = {
  date: '2026-12-12',
  model: 'gpt-6-luna',
  replies: 40,
  heldOutReplies: 12,
  addedAfterRuleReplies: 6,
  whatItIs: 'Text only.',
  caveats: ['The confidence bar and the hedge rule were chosen after looking at this test.', 'Second caveat.'],
  approaches: [
    {
      key: 'keyword', label: 'Keyword coach',
      heldOut: group(cell(1, 5, 2, 4), cell(0, 3, 1, 2)), whole: group(cell(2, 15, 3, 10), cell(1, 9, 2, 6)), addedAfterRule: group(cell(2, 3, 0, 2), cell(1, 1, 0, 0)),
      wrongStops: [{ id: 'x1', lang: 'en', question: 'breathing', text: 'he opened his eyes', why: 'w', split: 'held_out', did: 'stopped compressions' }],
      missedStops: [],
    },
    {
      key: 'unlocked', label: 'AI alone',
      heldOut: group(cell(3, 5, 0, 4), cell(2, 3, 0, 2)), whole: group(cell(5, 15, 0, 10), cell(4, 9, 0, 6)), addedAfterRule: group(cell(3, 3, 0, 2), cell(1, 1, 0, 0)),
      wrongStops: [], missedStops: [],
    },
    {
      key: 'locked', label: 'Locked agent',
      heldOut: group(cell(0, 5, 3, 4), cell(0, 3, 2, 2)), whole: group(cell(0, 15, 6, 10), cell(0, 9, 4, 6)), addedAfterRule: group(cell(0, 3, 1, 2), cell(0, 1, 0, 0)),
      wrongStops: [],
      missedStops: [{ id: 'm1', lang: 'hi', question: 'crew', text: 'ambulance aa gayi', why: 'w', split: 'tune', did: 'refused: low_confidence' }],
    },
  ],
};

describe('formatting', () => {
  it('writes counts as "n of N"', () => {
    expect(countText({ n: 0, of: 18 })).toBe('0 of 18');
    expect(countText({ n: 4, of: 67 })).toBe('4 of 67');
  });
  it('writes the date without a timezone shift', () => {
    expect(dateText('2026-12-12')).toBe('12 Dec 2026');
    expect(dateText('2026-01-03')).toBe('3 Jan 2026');
    expect(dateText('nonsense')).toBe('nonsense');
  });
});

describe('scoreboardView', () => {
  const v = scoreboardView(data);

  it('has three columns in the fixed order', () => {
    expect(v.columns.map((c) => c.label)).toEqual(['Keyword coach', 'AI alone', 'Locked agent']);
  });

  it('has two rows per language in each column: wrong stops, then missed stops', () => {
    for (const c of v.columns) {
      expect(c.rows.map((r) => `${r.langLabel}/${r.metric}`)).toEqual(['English/Wrong stops', 'English/Missed stops', 'Hindi/Wrong stops', 'Hindi/Missed stops']);
    }
  });

  it('shows the held-out number first and the whole-set number beside it', () => {
    const keyword = v.columns[0]!;
    expect(keyword.rows[0]).toMatchObject({ held: '1 of 5', whole: '2 of 15' });
    expect(keyword.rows[1]).toMatchObject({ held: '2 of 4', whole: '3 of 10' });
    expect(keyword.rows[2]).toMatchObject({ held: '0 of 3', whole: '1 of 9' });
    const locked = v.columns[2]!;
    expect(locked.rows[0]).toMatchObject({ held: '0 of 5', whole: '0 of 15', bad: false });
    expect(locked.rows[1]).toMatchObject({ held: '3 of 4', whole: '6 of 10' });
  });

  it('flags a wrong-stop row as bad when any wrong stop is in the held-out numbers', () => {
    expect(v.columns[0]!.rows[0]!.bad).toBe(true);
    expect(v.columns[1]!.rows[2]!.bad).toBe(true);
    expect(v.columns[2]!.rows[0]!.bad).toBe(false);
  });

  it('carries each approach\'s mistakes for the expandable lists, with a readable question', () => {
    expect(v.columns[0]!.wrongStops).toEqual([
      { id: 'x1', text: 'he opened his eyes', langLabel: 'English', questionLabel: 'breathing question', heldOut: true, splitLabel: 'held-out', did: 'stopped compressions' },
    ]);
    expect(v.columns[2]!.missedStops[0]).toMatchObject({ id: 'm1', langLabel: 'Hindi', questionLabel: 'ambulance question', heldOut: false, splitLabel: 'tuning set', did: 'refused: low_confidence' });
  });

  it('carries the caveats to show wherever the numbers are', () => {
    expect(v.caveats).toEqual(data.caveats);
  });

  it('shows the replies added after the hedge rule on their own, all languages, never mixed into the main rows', () => {
    expect(v.columns[0]!.added).toEqual({ wrong: '3 of 4', missed: '0 of 2', wrongBad: true });
    expect(v.columns[2]!.added).toEqual({ wrong: '0 of 4', missed: '1 of 2', wrongBad: false });
    expect(v.addedLabel).toBe('Added after the hedge rule (6 replies, not in the numbers above)');
    expect(v.columns[0]!.rows[0]).toMatchObject({ held: '1 of 5', whole: '2 of 15' });
  });

  it('says in one line what the test is and when it was run', () => {
    expect(v.line).toContain('12 Dec 2026');
    expect(v.line).toContain('gpt-6-luna');
    expect(v.line).toContain('40 written replies');
    expect(v.line).toContain('plus 6 more added after the hedge rule');
    expect(v.line).toContain('12 held out');
    expect(v.line).not.toContain('NaN');
    expect(v.line.toLowerCase()).toContain('text only');
  });
});

describe('the recorded file', () => {
  it('is a valid scoreboard and maps to three full columns', () => {
    expect(isScoreboard(real)).toBe(true);
    const v = scoreboardView(real as unknown as ScoreboardData);
    expect(v.columns).toHaveLength(3);
    for (const c of v.columns) expect(c.rows).toHaveLength(4);
  });
  it('rejects things that are not a scoreboard', () => {
    expect(isScoreboard(null)).toBe(false);
    expect(isScoreboard({})).toBe(false);
    expect(isScoreboard({ ...data, approaches: data.approaches.slice(0, 2) })).toBe(false);
  });
});

describe('loadScoreboard', () => {
  it('returns the data when the file is there and valid', async () => {
    const f = (async () => new Response(JSON.stringify(data), { status: 200 })) as unknown as typeof fetch;
    expect(await loadScoreboard(f)).toEqual(data);
  });
  it('returns null on a missing file, a bad body or a network failure', async () => {
    expect(await loadScoreboard((async () => new Response('', { status: 404 })) as unknown as typeof fetch)).toBeNull();
    expect(await loadScoreboard((async () => new Response('{"a":1}', { status: 200 })) as unknown as typeof fetch)).toBeNull();
    expect(await loadScoreboard((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
  });
});

const sweepData: SweepData = {
  defaultThreshold: 0.85, // any bar works for the mapping
  thresholds: [
    { threshold: 0.7, tune: group(cell(0, 5, 2, 4), cell(0, 3, 1, 2)), heldOut: group(cell(1, 5, 1, 4), cell(0, 3, 0, 2)), whole: group(cell(1, 10, 3, 8), cell(0, 6, 1, 4)) },
    { threshold: 0.85, tune: group(cell(0, 5, 3, 4), cell(0, 3, 2, 2)), heldOut: group(cell(0, 5, 2, 4), cell(0, 3, 1, 2)), whole: group(cell(0, 10, 5, 8), cell(0, 6, 3, 4)) },
  ],
  refusedAtDefault: {
    total: 9,
    byReason: {
      low_confidence: { en: 3, hi: 2, all: 5, examples: ['yes, breathing normally'] },
      verdict_not_clear_yes: { en: 0, hi: 1, all: 1, examples: ['haan'] },
      reply_is_hedged: { en: 1, hi: 0, all: 1, examples: ["I think he's breathing normally"] },
      reply_does_not_say_it: { en: 2, hi: 0, all: 2, examples: ['the medics are here'] },
      other: { en: 0, hi: 0, all: 0, examples: [] },
    },
  },
  wrongStopsBelowDefault: [{ id: 'w', text: 'I think the ambulance is here', lang: 'en', question: 'crew', truth: 'keep_going', split: 'held_out', choice: 'clear_yes', confidence: 0.7, thresholds: [0.5, 0.7] }],
  zeroWrongBothSplits: { threshold: 0.75, missedStopsWholeSet: 4, statement: 'Threshold 0.75 gives zero wrong stops.' },
};

describe('sweepView', () => {
  it('has one row per threshold with held-out, tune and whole-set numbers, all languages by default', () => {
    const v = sweepView(sweepData);
    expect(v.rows.map((r) => r.label)).toEqual(['0.70', '0.85']);
    expect(v.rows[0]).toMatchObject({
      isDefault: false,
      heldOut: { wrong: '1 of 8', missed: '1 of 6', wrongBad: true },
      tune: { wrong: '0 of 8', missed: '3 of 6', wrongBad: false },
      whole: { wrong: '1 of 16', missed: '4 of 12' },
    });
    expect(v.rows[1]!.isDefault).toBe(true);
  });
  it('can show one language', () => {
    const hi = sweepView(sweepData, 'hi');
    expect(hi.rows[0]!.heldOut).toMatchObject({ wrong: '0 of 3', missed: '0 of 2' });
  });
  it('carries the plain statement, the refusal reasons and the lower-bar wrong stops', () => {
    const v = sweepView(sweepData);
    expect(v.statement).toBe('Threshold 0.75 gives zero wrong stops.');
    expect(v.reasons.map((x) => [x.label, x.count])).toEqual([
      ['Confidence under the bar', '5 (English 3, Hindi 2)'],
      ['Decisions did not say clear yes', '1 (English 0, Hindi 1)'],
      ['Reply sounded unsure (a doubt word)', '1 (English 1, Hindi 0)'],
      ['Reply does not name breathing or the crew', '2 (English 2, Hindi 0)'],
    ]); // "other" is left out while it is empty
    expect(v.reasons[0]!.examples).toEqual(['yes, breathing normally']);
    expect(v.lowerBarWrongStops).toEqual([
      { id: 'w', text: 'I think the ambulance is here', detail: 'English, ambulance question, held-out; label: keep going; Decisions said clear_yes at 0.7; stops at 0.5 to 0.7' },
    ]);
  });
  it('the real file has a sweep that maps to nine rows', () => {
    const v = sweepView((real as unknown as ScoreboardData).sweep!);
    expect(v.rows).toHaveLength(9);
    expect(v.rows.filter((r) => r.isDefault)).toHaveLength(1);
  });
});
