/**
 * Pure model for the hard-call scoreboard: the recorded file in, the numbers and lists a screen shows out.
 * The file is written by scripts/scoreboard/run.mjs (apps/web/public/coach2/scoreboard.json).
 */

export interface Count { n: number; of: number }
export interface Cell { wrongStops: Count; missedStops: Count }
export interface Group { en: Cell; hi: Cell; all: Cell }
export interface Mistake {
  id: string;
  lang: 'en' | 'hi';
  question: 'breathing' | 'crew';
  text: string;
  why: string;
  split: 'tune' | 'held_out' | 'added_after_rule';
  did: string;
  debatable?: true;
}
export type ApproachKey = 'keyword' | 'unlocked' | 'locked';
export interface Approach {
  key: ApproachKey;
  label: string;
  heldOut: Group;
  whole: Group;
  /** The replies written after the hedge rule, on their own. */
  addedAfterRule: Group;
  wrongStops: Mistake[];
  missedStops: Mistake[];
}
export interface SweepRow { threshold: number; tune: Group; heldOut: Group; whole: Group; added?: Group }
export interface ReasonCount { en: number; hi: number; all: number; examples: string[] }
export interface SweepWrongStop {
  id: string;
  text: string;
  lang: 'en' | 'hi';
  question: 'breathing' | 'crew';
  truth: string;
  split: 'tune' | 'held_out' | 'added_after_rule';
  choice: string;
  confidence: number;
  thresholds: number[];
}
export interface SweepData {
  defaultThreshold: number;
  thresholds: SweepRow[];
  refusedAtDefault: { total: number; byReason: Record<'low_confidence' | 'verdict_not_clear_yes' | 'reply_is_hedged' | 'reply_does_not_say_it' | 'other', ReasonCount> };
  wrongStopsBelowDefault: SweepWrongStop[];
  zeroWrongBothSplits: { threshold: number | null; missedStopsWholeSet: number | null; statement: string };
}
export interface ScoreboardData {
  date: string;
  model: string;
  replies: number;
  heldOutReplies: number;
  /** Replies written after the hedge rule: shown separately, never counted in the numbers above. */
  addedAfterRuleReplies: number;
  whatItIs: string;
  /** What the numbers must not be read as. Shown wherever they are. */
  caveats: string[];
  approaches: Approach[];
  /** How the lock's confidence bar trades wrong stops for missed stops (locked approach only). */
  sweep?: SweepData;
}

export const SCOREBOARD_URL = '/coach2/scoreboard.json';

const isCount = (x: unknown): x is Count => !!x && typeof (x as Count).n === 'number' && typeof (x as Count).of === 'number';
const isCell = (x: unknown): x is Cell => !!x && isCount((x as Cell).wrongStops) && isCount((x as Cell).missedStops);
const isGroup = (x: unknown): x is Group => !!x && isCell((x as Group).en) && isCell((x as Group).hi) && isCell((x as Group).all);

export function isScoreboard(x: unknown): x is ScoreboardData {
  const d = x as ScoreboardData | null;
  if (!d || typeof d !== 'object') return false;
  if (typeof d.date !== 'string' || typeof d.model !== 'string' || typeof d.replies !== 'number' || typeof d.heldOutReplies !== 'number') return false;
  if (!Array.isArray(d.approaches) || d.approaches.length !== 3) return false;
  if (!Array.isArray(d.caveats) || typeof d.addedAfterRuleReplies !== 'number') return false;
  return d.approaches.every((a) => a && typeof a.label === 'string' && isGroup(a.heldOut) && isGroup(a.whole) && isGroup(a.addedAfterRule) && Array.isArray(a.wrongStops) && Array.isArray(a.missedStops));
}

/** The recorded scoreboard, or null when the file is missing or not a scoreboard (the page then says so). */
export async function loadScoreboard(f: typeof fetch = fetch): Promise<ScoreboardData | null> {
  try {
    const res = await f(SCOREBOARD_URL, { cache: 'no-cache' });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return isScoreboard(body) ? body : null;
  } catch {
    return null;
  }
}

export const countText = (c: Count): string => `${c.n} of ${c.of}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-12" -> "12 Dec 2026", read as written (no timezone). Anything else is shown as given. */
export function dateText(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

export interface RowView {
  langLabel: string;
  metric: 'Wrong stops' | 'Missed stops';
  /** Held-out number, shown big. */
  held: string;
  /** Whole-set number, shown small. */
  whole: string;
  /** A wrong stop in the held-out numbers: shown in the warning colour. */
  bad: boolean;
}
export interface MistakeView {
  id: string;
  text: string;
  langLabel: string;
  questionLabel: string;
  heldOut: boolean;
  /** Which split the reply is in, in words. */
  splitLabel: string;
  did: string;
}
export interface ColumnView {
  key: ApproachKey;
  label: string;
  rows: RowView[];
  /** The replies added after the hedge rule, all languages, on their own. */
  added: SweepNumbers;
  wrongStops: MistakeView[];
  missedStops: MistakeView[];
}
export interface ScoreboardView {
  line: string;
  caveats: string[];
  addedLabel: string;
  columns: ColumnView[];
}

const LANGS = [['en', 'English'], ['hi', 'Hindi']] as const;

const mistakeView = (m: Mistake): MistakeView => ({
  id: m.id,
  text: m.text,
  langLabel: m.lang === 'en' ? 'English' : 'Hindi',
  questionLabel: m.question === 'breathing' ? 'breathing question' : 'ambulance question',
  heldOut: m.split === 'held_out',
  splitLabel: m.split === 'held_out' ? 'held-out' : m.split === 'tune' ? 'tuning set' : 'added after the hedge rule',
  did: m.did,
});

export function scoreboardView(d: ScoreboardData): ScoreboardView {
  return {
    line:
      `${d.replies} written replies to a stop question during CPR (${d.heldOutReplies} held out and shown first), ` +
      `plus ${d.addedAfterRuleReplies} more added after the hedge rule and shown separately, ` +
      `run on ${dateText(d.date)} with ${d.model} and the real stop gate. Text only: no audio, no real callers.`,
    caveats: d.caveats,
    addedLabel: `Added after the hedge rule (${d.addedAfterRuleReplies} replies, not in the numbers above)`,
    columns: d.approaches.map((a): ColumnView => ({
      key: a.key,
      label: a.label,
      rows: LANGS.flatMap(([lang, langLabel]): RowView[] => [
        { langLabel, metric: 'Wrong stops', held: countText(a.heldOut[lang].wrongStops), whole: countText(a.whole[lang].wrongStops), bad: a.heldOut[lang].wrongStops.n > 0 },
        { langLabel, metric: 'Missed stops', held: countText(a.heldOut[lang].missedStops), whole: countText(a.whole[lang].missedStops), bad: false },
      ]),
      added: numbers(a.addedAfterRule, 'all'),
      wrongStops: a.wrongStops.map(mistakeView),
      missedStops: a.missedStops.map(mistakeView),
    })),
  };
}

export type SweepLang = 'all' | 'en' | 'hi';
export interface SweepNumbers { wrong: string; missed: string; wrongBad: boolean }
export interface SweepRowView { label: string; isDefault: boolean; heldOut: SweepNumbers; tune: SweepNumbers; whole: SweepNumbers }
export interface SweepView {
  rows: SweepRowView[];
  /** The plain statement of which threshold, if any, gives zero wrong stops on both splits. */
  statement: string;
  reasons: Array<{ label: string; count: string; examples: string[] }>;
  lowerBarWrongStops: Array<{ id: string; text: string; detail: string }>;
}

const REASON_LABEL = {
  low_confidence: 'Confidence under the bar',
  verdict_not_clear_yes: 'Decisions did not say clear yes',
  reply_is_hedged: 'Reply sounded unsure (a doubt word)',
  reply_does_not_say_it: 'Reply does not name breathing or the crew',
  other: 'Another check',
} as const;

const numbers = (g: Group, lang: SweepLang): SweepNumbers => ({
  wrong: countText(g[lang].wrongStops),
  missed: countText(g[lang].missedStops),
  wrongBad: g[lang].wrongStops.n > 0,
});

export function sweepView(d: SweepData, lang: SweepLang = 'all'): SweepView {
  return {
    rows: d.thresholds.map((t) => ({
      label: t.threshold.toFixed(2),
      isDefault: t.threshold === d.defaultThreshold,
      heldOut: numbers(t.heldOut, lang),
      tune: numbers(t.tune, lang),
      whole: numbers(t.whole, lang),
    })),
    statement: d.zeroWrongBothSplits.statement,
    reasons: (Object.keys(REASON_LABEL) as Array<keyof typeof REASON_LABEL>)
      .filter((k) => d.refusedAtDefault.byReason[k].all > 0)
      .map((k) => {
        const c = d.refusedAtDefault.byReason[k];
        return { label: REASON_LABEL[k], count: `${c.all} (English ${c.en}, Hindi ${c.hi})`, examples: c.examples };
      }),
    lowerBarWrongStops: d.wrongStopsBelowDefault.map((w) => {
      const lo = Math.min(...w.thresholds), hi = Math.max(...w.thresholds);
      return {
        id: w.id,
        text: w.text,
        detail:
          `${w.lang === 'en' ? 'English' : 'Hindi'}, ${w.question === 'breathing' ? 'breathing' : 'ambulance'} question, ${w.split === 'held_out' ? 'held-out' : 'tuning set'}; ` +
          `label: ${w.truth === 'keep_going' ? 'keep going' : 'stop'}; Decisions said ${w.choice} at ${w.confidence}; stops at ${lo === hi ? lo : `${lo} to ${hi}`}`,
      };
    }),
  };
}
