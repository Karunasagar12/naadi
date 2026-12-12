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
  split: 'tune' | 'held_out';
  did: string;
  debatable?: true;
}
export type ApproachKey = 'keyword' | 'unlocked' | 'locked';
export interface Approach {
  key: ApproachKey;
  label: string;
  heldOut: Group;
  whole: Group;
  wrongStops: Mistake[];
  missedStops: Mistake[];
}
export interface ScoreboardData {
  date: string;
  model: string;
  replies: number;
  heldOutReplies: number;
  whatItIs: string;
  approaches: Approach[];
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
  return d.approaches.every((a) => a && typeof a.label === 'string' && isGroup(a.heldOut) && isGroup(a.whole) && Array.isArray(a.wrongStops) && Array.isArray(a.missedStops));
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
  did: string;
}
export interface ColumnView {
  key: ApproachKey;
  label: string;
  rows: RowView[];
  wrongStops: MistakeView[];
  missedStops: MistakeView[];
}
export interface ScoreboardView {
  line: string;
  columns: ColumnView[];
}

const LANGS = [['en', 'English'], ['hi', 'Hindi']] as const;

const mistakeView = (m: Mistake): MistakeView => ({
  id: m.id,
  text: m.text,
  langLabel: m.lang === 'en' ? 'English' : 'Hindi',
  questionLabel: m.question === 'breathing' ? 'breathing question' : 'ambulance question',
  heldOut: m.split === 'held_out',
  did: m.did,
});

export function scoreboardView(d: ScoreboardData): ScoreboardView {
  return {
    line:
      `${d.replies} written replies to a stop question during CPR (${d.heldOutReplies} held out and shown first), ` +
      `run on ${dateText(d.date)} with ${d.model} and the real stop gate. Text only: no audio, no real callers.`,
    columns: d.approaches.map((a): ColumnView => ({
      key: a.key,
      label: a.label,
      rows: LANGS.flatMap(([lang, langLabel]): RowView[] => [
        { langLabel, metric: 'Wrong stops', held: countText(a.heldOut[lang].wrongStops), whole: countText(a.whole[lang].wrongStops), bad: a.heldOut[lang].wrongStops.n > 0 },
        { langLabel, metric: 'Missed stops', held: countText(a.heldOut[lang].missedStops), whole: countText(a.whole[lang].missedStops), bad: false },
      ]),
      wrongStops: a.wrongStops.map(mistakeView),
      missedStops: a.missedStops.map(mistakeView),
    })),
  };
}
