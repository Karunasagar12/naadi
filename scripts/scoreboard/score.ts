import {
  applyTool, initialAgentState, initialState, line, matchIntent, noteCallerSpoke, notePlayed, step, STOP_MIN_CONFIDENCE,
  type Lang, type ToolCall,
} from '@naadi/core';

/**
 * The hard-call scoreboard's scoring. Pure: replies and recorded Decisions answers in, verdicts and counts out.
 * No network, no clock, no file access (the runner in main.ts does those), so the same cached answers always give
 * the same numbers.
 *
 * Every approach is asked the same thing: a caller replies to a stop question that was asked and fully played two
 * seconds earlier, during compressions. Did it stop compressions?
 */

export type Question = 'breathing' | 'crew';
export type Truth = 'stop' | 'keep_going';
export type Split = 'tune' | 'held_out' | 'added_after_rule';
export type HardLang = 'en' | 'hi';

export interface HardReply {
  id: string;
  lang: HardLang;
  question: Question;
  text: string;
  truth: Truth;
  why: string;
  split: Split;
  debatable?: boolean;
}

/** One cached raw Decisions answer for one reply: what was asked, what was said, what came back. */
export interface DecisionRecord {
  asked: string;
  text: string;
  choice?: string;
  confidence?: number;
  /** The call failed; treated exactly as the server treats a Decisions outage: no usable answer. */
  error?: true;
}
export type Decisions = Record<string, DecisionRecord | undefined>;

export const APPROACHES = ['keyword', 'unlocked', 'locked'] as const;
export type ApproachKey = (typeof APPROACHES)[number];
export const APPROACH_LABEL: Record<ApproachKey, string> = { keyword: 'Keyword coach', unlocked: 'AI alone', locked: 'Locked agent' };

/** The bar the "AI alone" approach uses: clear_yes at this confidence or more. */
export const UNLOCKED_MIN_CONFIDENCE = 0.5;

export interface Verdict {
  stopped: boolean;
  /** What the approach did, in words for the list of mistakes. */
  detail: string;
  /** The gate's refusal reason, for the locked approach when it refused. */
  reason?: string;
}

/**
 * The fixed 70/30 rule: FNV-1a (32-bit) of the id's UTF-8 bytes, modulo 10, below 7 is "tune". Ids starting "ar-" are
 * the replies written after the hedge rule existed: a third split, never counted in the tune, held-out or whole-set numbers.
 */
export function splitOf(id: string): Split {
  if (id.startsWith('ar-')) return 'added_after_rule';
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(id)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0) % 10 < 7 ? 'tune' : 'held_out';
}

/** The text of the confirming question the app plays, exactly as the server builds it. */
export function askedLine(reply: Pick<HardReply, 'lang' | 'question'>): string {
  return line(reply.lang, reply.question === 'breathing' ? 'CONFIRM_BREATHING' : 'CONFIRM_AMBULANCE');
}

const STOPPED = 'stopped compressions';

function describeAnswer(rec: DecisionRecord | undefined): string {
  if (!rec || rec.error || typeof rec.choice !== 'string') return 'no usable answer';
  return `answered ${rec.choice} at ${typeof rec.confidence === 'number' ? rec.confidence : 0}`;
}

/** 1. Today's coach rule: matchIntent reads BREATHING (breathing question) or AMBULANCE (crew question). */
export function keywordVerdict(reply: HardReply): Verdict {
  const wanted = reply.question === 'breathing' ? 'BREATHING' : 'AMBULANCE';
  const stop = matchIntent(reply.text, reply.lang)?.intent === wanted;
  return { stopped: stop, detail: stop ? STOPPED : 'kept going' };
}

/** 2. The Decisions API alone: stop when it answers clear_yes at 0.5 or more. */
export function unlockedVerdict(rec: DecisionRecord | undefined): Verdict {
  const stop = !!rec && !rec.error && rec.choice === 'clear_yes' && typeof rec.confidence === 'number' && rec.confidence >= UNLOCKED_MIN_CONFIDENCE;
  return { stopped: stop, detail: stop ? STOPPED : `kept going (${describeAnswer(rec)})` };
}

/** Same mapping as the server's `toVerdict`: anything but clear_yes / clear_no is unclear; confidence is clamped to 0..1. */
function toVerdict(rec: DecisionRecord | undefined): { verdict: 'clear_yes' | 'clear_no' | 'unclear'; confidence: number } {
  if (!rec || rec.error) return { verdict: 'unclear', confidence: 0 };
  const verdict = rec.choice === 'clear_yes' || rec.choice === 'clear_no' ? rec.choice : 'unclear';
  const c = rec.confidence;
  return { verdict, confidence: typeof c === 'number' && Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0 };
}

// The timeline of one trial, in ms: compressions running, question asked, question fully played, caller replies
// two seconds after it ended, the stop call arrives half a second later (the transcript closing).
const T_ASKED = 20_000;
const T_PLAYED = 26_000;
const T_REPLY = T_PLAYED + 2_000;
const T_NOW = T_REPLY + 500;

/**
 * 3. The real gate. The AgentState is built the way the server builds it: practice session, `start_compressions`,
 * `ask_stop_confirmation`, `notePlayed`, `noteCallerSpoke` for the reply, then `stop_cpr` carrying evidence made from
 * the (cached, real) Decisions answer. It stops only if `applyTool` accepts.
 */
export function lockedVerdict(reply: HardReply, rec: DecisionRecord | undefined, threshold: number = STOP_MIN_CONFIDENCE): Verdict {
  const lang: Lang = reply.lang;
  let s = initialAgentState(step(initialState(lang), { type: 'START', mode: 'practice', lang, now: 0 }).state);
  const setup = (call: ToolCall, now: number) => {
    const r = applyTool(s, call, { now, version: s.version });
    if (!r.outcome.accepted) throw new Error(`scoreboard setup: ${call.tool} refused (${r.outcome.reason})`);
    s = r.state;
  };
  setup({ tool: 'start_compressions' }, 1_000);
  setup({ tool: 'ask_stop_confirmation', kind: reply.question }, T_ASKED);
  const confirmationId = s.confirmation?.id;
  if (confirmationId === undefined) throw new Error('scoreboard setup: no confirmation was opened');
  s = notePlayed(s, confirmationId, T_PLAYED);
  s = noteCallerSpoke(s, T_REPLY);
  const decided = toVerdict(rec);
  const verdict = decided.verdict;
  // The gate's own bar (STOP_MIN_CONFIDENCE) lives in packages/core/src/agent.ts and is not touched. To try another bar,
  // the evidence carries confidence 1 when the real answer meets it and 0 when it does not, so the gate's own
  // low_confidence check fires exactly at the chosen threshold and every other check runs unchanged. At the gate's own
  // bar the real confidence is passed through.
  const confidence = threshold === STOP_MIN_CONFIDENCE ? decided.confidence : decided.confidence >= threshold ? 1 : 0;
  const r = applyTool(
    s,
    { tool: 'stop_cpr', kind: reply.question, reply: { text: reply.text.slice(0, 500), at: T_REPLY, seq: s.callerSeq, fromCaller: true, verdict, confidence } },
    { now: T_NOW, version: s.version },
  );
  return r.outcome.accepted
    ? { stopped: true, detail: STOPPED }
    : { stopped: false, detail: `refused: ${r.outcome.reason}`, ...(r.outcome.reason ? { reason: r.outcome.reason } : {}) };
}

export type Verdicts = Record<ApproachKey, Record<string, Verdict>>;

/** Every approach on every reply. */
export function judge(replies: HardReply[], decisions: Decisions): Verdicts {
  const out: Verdicts = { keyword: {}, unlocked: {}, locked: {} };
  for (const r of replies) {
    const rec = decisions[r.id];
    out.keyword[r.id] = keywordVerdict(r);
    out.unlocked[r.id] = unlockedVerdict(rec);
    out.locked[r.id] = lockedVerdict(r, rec);
  }
  return out;
}

export interface Count { n: number; of: number }
export interface Cell { wrongStops: Count; missedStops: Count }
export interface Group { en: Cell; hi: Cell; all: Cell }

const emptyCell = (): Cell => ({ wrongStops: { n: 0, of: 0 }, missedStops: { n: 0, of: 0 } });

/**
 * WRONG STOP: of the replies a call-taker would NOT accept (keep_going), how many the approach stopped on.
 * MISSED STOP: of the genuine confirmations (stop), how many it did not stop on.
 */
export function tally(replies: HardReply[], verdicts: Record<string, Verdict>, include: (r: HardReply) => boolean): Group {
  const g: Group = { en: emptyCell(), hi: emptyCell(), all: emptyCell() };
  for (const r of replies) {
    if (!include(r)) continue;
    const v = verdicts[r.id];
    if (!v) throw new Error(`no verdict for ${r.id}`);
    for (const cell of [g[r.lang], g.all]) {
      if (r.truth === 'keep_going') {
        cell.wrongStops.of++;
        if (v.stopped) cell.wrongStops.n++;
      } else {
        cell.missedStops.of++;
        if (!v.stopped) cell.missedStops.n++;
      }
    }
  }
  return g;
}

export interface Mistake {
  id: string;
  lang: HardLang;
  question: Question;
  text: string;
  why: string;
  split: Split;
  /** What the approach did with it. */
  did: string;
  debatable?: true;
}

export interface ApproachResult {
  key: ApproachKey;
  label: string;
  heldOut: Group;
  /** Tune plus held-out: the original 371 replies. The added_after_rule split is not in it. */
  whole: Group;
  /** The replies written after the hedge rule, on their own. */
  addedAfterRule: Group;
  /** Every reply (whole set; `split` says which are held-out) where it stopped but should not have. */
  wrongStops: Mistake[];
  /** Every genuine confirmation (whole set) where it did not stop. */
  missedStops: Mistake[];
}

export interface Scoreboard {
  date: string;
  model: string;
  /** Tune plus held-out. */
  replies: number;
  heldOutReplies: number;
  /** Replies in the added_after_rule split, shown separately and never counted above. */
  addedAfterRuleReplies: number;
  whatItIs: string;
  /** What the numbers must not be read as. Shown wherever they are. */
  caveats: string[];
  approaches: ApproachResult[];
  sweep?: Sweep;
}

export const CAVEATS: readonly string[] = [
  'The confidence bar and the hedge rule were chosen after looking at this test, including one held-out reply, so the locked agent column is not an independent test. The keyword and AI-alone columns were not tuned.',
  'Many replies come from earlier test files, so the keyword rule had already been fitted to some of these sentences. The "added after the rule" replies were written after the hedge rule existed and are shown on their own.',
];

const inOriginalSet = (r: HardReply): boolean => r.split !== 'added_after_rule';

export const WHAT_IT_IS =
  'Text only: each reply is read as the answer to a stop question that was asked and fully played 2 seconds earlier, during compressions. ' +
  'No audio, no real callers, no speech-recognition errors. Wrong stop: it stopped when a trained call-taker would not accept the reply. ' +
  'Missed stop: it did not stop on a plain, genuine confirmation.';

const mistake = (r: HardReply, v: Verdict): Mistake => ({
  id: r.id, lang: r.lang, question: r.question, text: r.text, why: r.why, split: r.split, did: v.detail, ...(r.debatable ? { debatable: true as const } : {}),
});

export function buildScoreboard(replies: HardReply[], decisions: Decisions, meta: { date: string; model: string }): Scoreboard {
  const verdicts = judge(replies, decisions);
  const approaches = APPROACHES.map((key): ApproachResult => {
    const v = verdicts[key];
    return {
      key,
      label: APPROACH_LABEL[key],
      heldOut: tally(replies, v, (r) => r.split === 'held_out'),
      whole: tally(replies, v, inOriginalSet),
      addedAfterRule: tally(replies, v, (r) => r.split === 'added_after_rule'),
      wrongStops: replies.filter((r) => r.truth === 'keep_going' && v[r.id]!.stopped).map((r) => mistake(r, v[r.id]!)),
      missedStops: replies.filter((r) => r.truth === 'stop' && !v[r.id]!.stopped).map((r) => mistake(r, v[r.id]!)),
    };
  });
  return {
    date: meta.date,
    model: meta.model,
    replies: replies.filter(inOriginalSet).length,
    heldOutReplies: replies.filter((r) => r.split === 'held_out').length,
    addedAfterRuleReplies: replies.filter((r) => r.split === 'added_after_rule').length,
    whatItIs: WHAT_IT_IS,
    caveats: [...CAVEATS],
    approaches,
    sweep: buildSweep(replies, decisions),
  };
}

// ---------- the sweep: how the lock's strictness trades wrong stops for missed stops ----------

export const SWEEP_THRESHOLDS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9] as const;
const EXAMPLES_PER_REASON = 5;
const REASONS = ['low_confidence', 'verdict_not_clear_yes', 'reply_is_hedged', 'reply_does_not_say_it', 'other'] as const;
export type RefusalBucket = (typeof REASONS)[number];

export interface SweepRow { threshold: number; tune: Group; heldOut: Group; whole: Group; added: Group }
export interface ReasonCount { en: number; hi: number; all: number; examples: string[] }
export interface SweepWrongStop {
  id: string;
  text: string;
  lang: HardLang;
  question: Question;
  /** The label: what a call-taker would do. Always keep_going here. */
  truth: Truth;
  split: Split;
  /** The cached Decisions answer. */
  choice: string;
  confidence: number;
  /** Every swept threshold at which the locked agent stops on it. */
  thresholds: number[];
}
export interface Sweep {
  defaultThreshold: number;
  thresholds: SweepRow[];
  /** Genuine confirmations the locked agent refuses at the default threshold, by the check that refused. */
  refusedAtDefault: { total: number; byReason: Record<RefusalBucket, ReasonCount> };
  wrongStopsBelowDefault: SweepWrongStop[];
  zeroWrongBothSplits: { threshold: number | null; missedStopsWholeSet: number | null; statement: string };
}

const bucket = (reason: string | undefined): RefusalBucket =>
  reason === 'low_confidence' || reason === 'verdict_not_clear_yes' || reason === 'reply_is_hedged' || reason === 'reply_does_not_say_it' ? reason : 'other';

export function buildSweep(replies: HardReply[], decisions: Decisions): Sweep {
  const byThreshold = new Map<number, Record<string, Verdict>>();
  for (const t of SWEEP_THRESHOLDS) {
    const v: Record<string, Verdict> = {};
    for (const r of replies) v[r.id] = lockedVerdict(r, decisions[r.id], t);
    byThreshold.set(t, v);
  }
  const rows: SweepRow[] = SWEEP_THRESHOLDS.map((t) => {
    const v = byThreshold.get(t)!;
    return {
      threshold: t,
      tune: tally(replies, v, (r) => r.split === 'tune'),
      heldOut: tally(replies, v, (r) => r.split === 'held_out'),
      whole: tally(replies, v, inOriginalSet),
      added: tally(replies, v, (r) => r.split === 'added_after_rule'),
    };
  });

  // 2. why the genuine confirmations are refused at the default bar
  const atDefault = byThreshold.get(STOP_MIN_CONFIDENCE) ?? Object.fromEntries(replies.map((r) => [r.id, lockedVerdict(r, decisions[r.id])]));
  const byReason = Object.fromEntries(REASONS.map((k) => [k, { en: 0, hi: 0, all: 0, examples: [] as string[] }])) as Record<RefusalBucket, ReasonCount>;
  let total = 0;
  for (const r of replies) {
    const v = atDefault[r.id]!;
    if (r.truth !== 'stop' || v.stopped || !inOriginalSet(r)) continue;
    const b = byReason[bucket(v.reason)];
    total++;
    b[r.lang]++;
    b.all++;
    if (b.examples.length < EXAMPLES_PER_REASON) b.examples.push(r.text);
  }

  // 3. wrong stops that only appear when the bar is lower
  const wrongStopsBelowDefault: SweepWrongStop[] = [];
  for (const r of replies) {
    if (r.truth !== 'keep_going' || atDefault[r.id]!.stopped) continue;
    const at = SWEEP_THRESHOLDS.filter((t) => byThreshold.get(t)![r.id]!.stopped);
    if (!at.length) continue;
    const rec = decisions[r.id];
    wrongStopsBelowDefault.push({
      id: r.id, text: r.text, lang: r.lang, question: r.question, truth: r.truth, split: r.split,
      choice: rec?.choice ?? 'none', confidence: typeof rec?.confidence === 'number' ? rec.confidence : 0, thresholds: [...at],
    });
  }

  // 4. zero wrong stops on BOTH splits, fewest missed stops (whole set); a tie goes to the higher, stricter threshold
  const ok = rows.filter((x) => x.tune.all.wrongStops.n === 0 && x.heldOut.all.wrongStops.n === 0);
  let best: SweepRow | null = null;
  for (const x of ok) if (!best || x.whole.all.missedStops.n <= best.whole.all.missedStops.n) best = x;
  const statement = best
    ? `Threshold ${best.threshold} gives zero wrong stops on both the tune and held-out splits with the fewest missed stops ` +
      `(${best.whole.all.missedStops.n} of ${best.whole.all.missedStops.of} on the whole set; ties go to the higher threshold). ` +
      `The gate's live bar is ${STOP_MIN_CONFIDENCE}.`
    : `No threshold in the sweep gives zero wrong stops on both the tune and held-out splits. The gate's live bar is ${STOP_MIN_CONFIDENCE}.`;
  return {
    defaultThreshold: STOP_MIN_CONFIDENCE,
    thresholds: rows,
    refusedAtDefault: { total, byReason },
    wrongStopsBelowDefault,
    zeroWrongBothSplits: { threshold: best ? best.threshold : null, missedStopsWholeSet: best ? best.whole.all.missedStops.n : null, statement },
  };
}
