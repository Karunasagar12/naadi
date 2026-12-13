import { step, TIMINGS } from './machine.js';
import type { CoachEvent, CoachState, Effect, Phase } from './machine.js';
import { INTENTS, LANGS } from './types.js';
import type { Intent, Lang } from './types.js';
import { matchIntent } from './intents.js';
import { NEWS_LINES } from './network.js';
import { STOP_WORDS_SIX, isSixLang } from './stopwords.js';

/**
 * The agent gate. Every tool call from the AI agent passes through `applyTool`, a reducer around the
 * existing `step()` state machine. It translates tools into machine events, refuses anything the rules
 * forbid, and records every attempt in a ledger. It is pure: time and evidence are passed in.
 *
 * Safety: once compressions start, only a confirmed "breathing" or "ambulance crew is here" stops them.
 * The gate never emits an event with source 'button'.
 *
 * Evidence provenance: the server builds `ReplyEvidence` (`text`, `at`, `fromCaller`, `verdict`,
 * `confidence`) itself, from the caller's transcript and the Decisions result. It must never pass through
 * evidence the model wrote into its own tool arguments: the gate cannot tell a real reply from an
 * invented one, so a `stop_cpr` call's `reply` must always be overwritten by the server's own record.
 *
 * Callers must never call `step()` on `AgentState.coach` directly. Tools go through `applyTool`; every
 * other event (buttons, timers, network, news) goes through `applyCoachEvent`, which keeps the
 * confirmation and episode bookkeeping in step with the machine. Bypassing it can leave an old
 * confirmation open across a new confirm episode.
 *
 * Version bumps (what makes an in-flight tool call stale): `noteCallerSpoke`, an accepted tool, and a machine
 * change from origin 'user' or 'network'. NOT a timer tick (encourage, step changes): that is not new information from
 * the caller. A timer that enters or leaves a CONFIRM_* phase still bumps, because it also ends the open confirmation.
 */

export const CONFIRM_TTL_MS = 12000;
/**
 * The lowest Decisions confidence a stop will be accepted at. 0.75 is the coordinator's decision (12 Dec 2026), informed by
 * the hard-call scoreboard sweep; the data does not single it out. Once hedged replies are refused (see `isHedged`) the
 * sweep shows zero wrong stops at every bar from 0.50 to 0.90 on both the tune and the held-out split; what it does show
 * is that missed stops fall as the bar falls (28 of 139 genuine confirmations refused at 0.75, 43 at 0.85, 22 at 0.50).
 * The data and the scripts that reproduce it live in scripts/scoreboard/ (answers in out/decisions.json, results in
 * apps/web/public/coach2/scoreboard.json under "sweep").
 *
 * Caveat: the confidence bar and the hedge rule were chosen after looking at this test, including one held-out reply
 * (hr-302, "I think the ambulance is here", the one wrong stop that appeared at a lower bar), so the locked agent column
 * is not an independent test. The keyword and AI-alone columns were not tuned.
 */
export const STOP_MIN_CONFIDENCE = 0.75;
/** After this many refused stops in one run of compressions, every refusal points to the buttons. */
export const MAX_STOP_REFUSALS = 4;

export type StopKind = 'breathing' | 'crew';

/**
 * Built by the server, never by the model: `text`, `at`, `fromCaller`, `verdict` and `confidence` come
 * from the transcript and the Decisions result. Do not forward a `reply` the model supplied in its own
 * tool arguments.
 */
export interface ReplyEvidence {
  /** What the caller said, as transcribed. */
  text: string;
  /** Wall-clock ms when the caller's speech started. */
  at: number;
  /**
   * The `AgentState.callerSeq` after `noteCallerSpoke` ran for the utterance this evidence comes from.
   * The server calls `noteCallerSpoke` for EVERY caller utterance, including the reply itself, before it
   * builds evidence from it, with `seq` = the new `callerSeq` and `at` = the time it passed to
   * `noteCallerSpoke`. A later utterance (a correction) makes this stale: `reply_superseded`.
   */
  seq: number;
  /** False when the text is the agent's own speech or the count picked up by the mic. */
  fromCaller: boolean;
  /** Result of the bounded yes/no/unclear check on this reply. */
  verdict: 'clear_yes' | 'clear_no' | 'unclear';
  confidence: number;
}

export type ToolCall =
  | { tool: 'record'; fact: string }
  | { tool: 'set_language'; lang: Lang }
  | { tool: 'report_responsive'; answer: 'yes' | 'no' | 'unsure' }
  | { tool: 'report_breathing'; answer: 'normal' | 'not_normal' | 'unsure' }
  | { tool: 'start_compressions' }
  | { tool: 'ask_stop_confirmation'; kind: StopKind }
  | { tool: 'stop_cpr'; kind: StopKind; reply: ReplyEvidence }
  | { tool: 'restart_cpr' }
  | { tool: 'coach_action'; action: CoachAction };

/**
 * Things the coach may do in the middle of compressions besides talking: ask whether someone can take over, ask whether
 * 108 has been called, answer "an AED is here". None of them touches the machine: compressions, the count and the phase are
 * exactly what they were. They exist as tools so the gate (and the ledger) see every one.
 */
export const COACH_ACTIONS = ['ask_swap', 'ask_108', 'aed_here'] as const;
export type CoachAction = (typeof COACH_ACTIONS)[number];

export type RefusalReason =
  | 'unknown_tool' | 'bad_arguments' | 'stale' | 'wrong_phase'
  | 'no_confirmation_asked' | 'confirmation_kind_mismatch' | 'question_not_finished'
  | 'confirmation_expired' | 'reply_not_from_caller' | 'reply_before_question'
  | 'verdict_not_clear_yes' | 'low_confidence' | 'reply_is_hedged' | 'reply_does_not_say_it'
  | 'confirmation_superseded' | 'reply_superseded' | 'origin_not_allowed'
  /** The session's language is missing or not one of the eight: the per-language checks cannot run, so no stop. */
  | 'bad_language'
  /** The keyword fallback tried to confirm a stop: it never may (only `stop_cpr` with full evidence, or a button). */
  | 'fallback_cannot_stop';

export interface ToolOutcome {
  accepted: boolean;
  reason?: RefusalReason;
  /** True after the second refused stop of the same kind: tell the caller to use the buttons. */
  pointToButtons?: boolean;
}

export interface LedgerEntry {
  at: number;
  version: number;
  tool: string;
  accepted: boolean;
  reason?: RefusalReason;
  phaseBefore: Phase;
  phaseAfter: Phase;
}

export interface Confirmation {
  id: number;
  kind: StopKind;
  /** The confirm episode (AgentState.episode) this question belongs to. */
  episode: number;
  askedAt: number;
  /** Set by notePlayed when the question finished playing; null until then. */
  playedAt: number | null;
  refusals: number;
  /** `callerSeq` when the last content refusal was counted: one per confirmation per caller utterance. */
  refusedAtSeq: number | null;
}

export interface AgentState {
  coach: CoachState;
  /** Increases on every accepted tool call and every caller utterance. */
  version: number;
  confirmation: Confirmation | null;
  nextConfirmationId: number;
  /** Increases on every entry into a CONFIRM_* phase, however it was caused. */
  episode: number;
  /** Increases on every caller utterance (noteCallerSpoke). */
  callerSeq: number;
  /** The utterance time given to noteCallerSpoke for the latest utterance; null if unusable or none yet. */
  callerAt: number | null;
  /** Every refused stop_cpr since compressions last started; at 4 the outcomes point to the buttons. */
  stopRefusalsThisCpr: number;
  /**
   * High-water mark of the clock, so expired evidence cannot be revived by sending an earlier `now`.
   * Every `now` and every utterance time must come from the SERVER's clock: convert browser or provider
   * timestamps before calling. A wrongly huge accepted `now` makes later tool calls look like rollbacks
   * until real time catches up; the buttons keep working throughout.
   * Rules (all tested):
   * - Only ACCEPTED work moves it: an accepted tool call, a machine event the gate let through,
   *   `applyFallbackIntent`, or a successful `notePlayed`. A refused call never moves it, so one bad call
   *   with a huge `now` cannot lock the session.
   * - `noteCallerSpoke` never moves it: its `at` is an utterance time and may come from another clock;
   *   it is stored in `callerAt` only.
   * - Tool calls, network events, fallback intents and `notePlayed` are refused (ignored) only when `now`
   *   is before it (`bad_arguments`). A forward jump of any size is accepted: a long idle (a breathing
   *   patient waiting for the ambulance) must not stop voice from restarting CPR.
   * - Human actions (origin 'user') and timers (origin 'timer') are NEVER refused for clock reasons: the
   *   machine gets the effective time `Math.max(now, lastNow)`, so the stop buttons can never be dead.
   */
  lastNow: number;
  facts: string[];
  ledger: LedgerEntry[];
}

export interface ToolContext {
  now: number;
  /** The incident version the call was computed against. */
  version: number;
}

export function initialAgentState(coach: CoachState): AgentState {
  return { coach, version: 0, confirmation: null, nextConfirmationId: 1, episode: 0, callerSeq: 0, callerAt: null, stopRefusalsThisCpr: 0, lastNow: 0, facts: [], ledger: [] };
}

/**
 * The caller said something new (call this for EVERY utterance, including the one a reply is built from):
 * bump the version so in-flight tool calls go stale, and the sequence so earlier replies are superseded.
 * `at` is the utterance time and is stored as `callerAt`; the evidence built from this utterance must carry
 * the same `seq` and `at`. It never moves the clock. An unusable `at` still counts as an utterance (so
 * earlier replies are superseded) but nothing can then be bound to it.
 */
export function noteCallerSpoke(s: AgentState, at: number): AgentState {
  if (!isState(s)) return s;
  const usable = typeof at === 'number' && Number.isFinite(at);
  return { ...s, version: s.version + 1, callerSeq: s.callerSeq + 1, callerAt: usable ? at : null };
}

/** Defensive: a state the caller passed may be null or the wrong type; the pure functions never throw. */
function isState(s: unknown): s is AgentState {
  return typeof s === 'object' && s !== null && typeof (s as AgentState).version === 'number' && Array.isArray((s as AgentState).ledger) && typeof (s as AgentState).coach === 'object' && (s as AgentState).coach !== null;
}

/** A non-human `now` is usable when finite and not before the high-water mark. */
function clockOk(lastNow: number, now: unknown): now is number {
  return typeof now === 'number' && Number.isFinite(now) && now >= lastNow;
}

/** The time a human action or timer is applied at: never refused, `Math.max(now, lastNow)`. */
function effectiveTime(lastNow: number, now: unknown): number {
  return Math.max(typeof now === 'number' && Number.isFinite(now) ? now : lastNow, lastNow);
}

/** The high-water mark after seeing `now`; unusable values leave it alone. */
function advance(lastNow: number, now: unknown): number {
  return typeof now === 'number' && Number.isFinite(now) && now > lastNow ? now : lastNow;
}

/** The confirming question with this id finished playing at `now`. */
export function notePlayed(s: AgentState, confirmationId: number, now: number): AgentState {
  if (!isState(s)) return s;
  const c = s.confirmation;
  if (!clockOk(s.lastNow, now) || !c || c.id !== confirmationId || c.playedAt !== null || now < c.askedAt) return s;
  return { ...s, lastNow: now, confirmation: { ...c, playedAt: now } };
}

type Result = { state: AgentState; effects: Effect[]; outcome: ToolOutcome };

const KNOWN_TOOLS = [
  'record', 'set_language', 'report_responsive', 'report_breathing',
  'start_compressions', 'ask_stop_confirmation', 'stop_cpr', 'restart_cpr', 'coach_action',
] as const;

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

/** Longest reply text and fact accepted: matching a multi-megabyte string took seconds. */
export const MAX_REPLY_TEXT = 500;
export const MAX_FACT = 2000;

type Snapshot = { call: ToolCall } | { refusal: 'unknown_tool' | 'bad_arguments'; name: string };

/**
 * Copies the call into plain local values, reading every field exactly once, so a getter or proxy
 * cannot show the gate one value and the machine another. Everything after this uses the copy.
 */
function snapshot(input: unknown, now: number): Snapshot {
  let name = 'unknown';
  try {
    if (!isObj(input)) return { refusal: 'unknown_tool', name };
    const tool = input.tool;
    if (typeof tool !== 'string') return { refusal: 'unknown_tool', name };
    name = tool.slice(0, 64);
    if (!(KNOWN_TOOLS as readonly unknown[]).includes(tool)) return { refusal: 'unknown_tool', name };
    const bad = { refusal: 'bad_arguments' as const, name };
    if (!Number.isFinite(now)) return bad;
    switch (tool) {
      case 'record': {
        const fact = input.fact;
        return typeof fact === 'string' && fact.length <= MAX_FACT ? { call: { tool, fact } } : bad;
      }
      case 'set_language': {
        const lang = input.lang;
        return (LANGS as readonly unknown[]).includes(lang) ? { call: { tool, lang: lang as Lang } } : bad;
      }
      case 'report_responsive': {
        const answer = input.answer;
        return answer === 'yes' || answer === 'no' || answer === 'unsure' ? { call: { tool, answer } } : bad;
      }
      case 'report_breathing': {
        const answer = input.answer;
        return answer === 'normal' || answer === 'not_normal' || answer === 'unsure' ? { call: { tool, answer } } : bad;
      }
      case 'ask_stop_confirmation': {
        const kind = input.kind;
        return kind === 'breathing' || kind === 'crew' ? { call: { tool, kind } } : bad;
      }
      case 'stop_cpr': {
        const kind = input.kind;
        const r = input.reply;
        if ((kind !== 'breathing' && kind !== 'crew') || !isObj(r)) return bad;
        const text = r.text, at = r.at, seq = r.seq, fromCaller = r.fromCaller, verdict = r.verdict, confidence = r.confidence;
        if (
          typeof text !== 'string' || text.length > MAX_REPLY_TEXT ||
          typeof at !== 'number' || !Number.isFinite(at) || at > now ||
          typeof seq !== 'number' || !Number.isInteger(seq) ||
          typeof fromCaller !== 'boolean' ||
          (verdict !== 'clear_yes' && verdict !== 'clear_no' && verdict !== 'unclear') ||
          typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1
        ) return bad;
        return { call: { tool, kind, reply: { text, at, seq, fromCaller, verdict, confidence } } };
      }
      case 'start_compressions':
      case 'restart_cpr':
        return { call: { tool } };
      case 'coach_action': {
        const action = input.action;
        return (COACH_ACTIONS as readonly unknown[]).includes(action) ? { call: { tool, action: action as CoachAction } } : bad;
      }
      default:
        return { refusal: 'unknown_tool', name };
    }
  } catch {
    // A getter that throws is a malformed call.
    return { refusal: 'bad_arguments', name };
  }
}

function refuse(s: AgentState, call: unknown, ctx: ToolContext, reason: RefusalReason, extra: Partial<ToolOutcome> = {}, confirmation: Confirmation | null = s.confirmation): Result {
  const tool = isObj(call) && typeof call.tool === 'string' ? call.tool : 'unknown';
  const entry: LedgerEntry = {
    at: ctx.now, version: s.version, tool, accepted: false, reason,
    phaseBefore: s.coach.phase, phaseAfter: s.coach.phase,
  };
  return {
    // A refused call never moves the clock.
    state: { ...s, confirmation, ledger: [...s.ledger, entry] },
    effects: [],
    outcome: { accepted: false, reason, ...extra },
  };
}

/** Run machine events in order, concatenating effects. */
function run(coach: CoachState, events: CoachEvent[]): { coach: CoachState; effects: Effect[] } {
  let c = coach;
  const effects: Effect[] = [];
  for (const ev of events) {
    const r = step(c, ev);
    c = r.state;
    effects.push(...r.effects);
  }
  return { coach: c, effects };
}

function accept(s: AgentState, tool: string, ctx: ToolContext, coach: CoachState, effects: Effect[], patch: Partial<AgentState> = {}): Result {
  const entry: LedgerEntry = {
    at: ctx.now, version: s.version, tool, accepted: true,
    phaseBefore: s.coach.phase, phaseAfter: coach.phase,
  };
  const episode = entersConfirm(s.coach.phase, coach.phase) ? s.episode + 1 : s.episode;
  return {
    state: { ...s, episode, stopRefusalsThisCpr: enteredCpr(s.coach.phase, coach.phase) ? 0 : s.stopRefusalsThisCpr, lastNow: advance(s.lastNow, ctx.now), ...patch, coach, version: s.version + 1, ledger: [...s.ledger, entry] },
    effects,
    outcome: { accepted: true },
  };
}

const sameCoach = (a: CoachState, b: CoachState): boolean =>
  a === b || (Object.keys(a) as (keyof CoachState)[]).every((k) => a[k] === b[k]);
const enteredCpr = (before: Phase, after: Phase): boolean => after === 'CPR' && before !== 'CPR' && !isConfirm(before);

const isConfirm = (p: Phase): boolean => p === 'CONFIRM_BREATHING' || p === 'CONFIRM_AMBULANCE';
const entersConfirm = (before: Phase, after: Phase): boolean => isConfirm(after) && before !== after;

export type EventOrigin = 'user' | 'timer' | 'network';

/** Which origin may send which machine event. Everything else is refused. */
function originAllowed(e: CoachEvent, origin: EventOrigin): boolean {
  switch (e.type) {
    case 'RESET': case 'READY': case 'RESUME': case 'LANG': case 'START':
      return origin === 'user';
    case 'INTENT':
      return e.source === 'button' ? origin === 'user' : e.source === 'network' ? origin === 'network' : false;
    case 'TIMER':
      return origin === 'timer';
    case 'NEWS':
      return origin === 'network';
    default:
      return false;
  }
}

/**
 * Every event that is not an agent tool call goes through here, with where it came from:
 * 'user' (a button, RESET, READY, RESUME, language pick: a human action), 'timer' (the runtime's timers),
 * or 'network' (the simulated network and news). An event from the wrong origin is ignored and written
 * to the ledger as refused (`origin_not_allowed`). Voice-sourced INTENT events are ignored: speech only
 * counts through `applyTool`; the drop is written to the ledger as refused (`origin_not_allowed`).
 * Clock: origin 'network' with a `now` before the high-water mark is ignored
 * (`bad_arguments`); origins 'user' and 'timer' are never refused for the clock (see `AgentState.lastNow`).
 * It runs the machine, bumps the version, and ends any open confirmation whenever the phase enters or
 * leaves a CONFIRM_* phase, so a reply that answered an earlier question can never answer a new one.
 */
export function applyCoachEvent(s: AgentState, rawEvent: CoachEvent, origin: EventOrigin): { state: AgentState; effects: Effect[] } {
  if (!isState(s)) return { state: s, effects: [] };
  const refused = (reason: RefusalReason, at: number, name: string) => {
    const entry: LedgerEntry = {
      at: Number.isFinite(at) ? at : s.lastNow, version: s.version, tool: `event:${name}`, accepted: false, reason,
      phaseBefore: s.coach.phase, phaseAfter: s.coach.phase,
    };
    return { state: { ...s, ledger: [...s.ledger, entry] }, effects: [] as Effect[] };
  };
  // Copy the event once, in a guard: null, wrong types and throwing getters are malformed, not crashes.
  let e: CoachEvent;
  try {
    if (!isObj(rawEvent)) return refused('bad_arguments', s.lastNow, 'unknown');
    e = { ...rawEvent } as CoachEvent;
  } catch {
    return refused('bad_arguments', s.lastNow, 'unknown');
  }
  if (typeof e.type !== 'string' || !EVENT_TYPES.includes(e.type)) return refused('bad_arguments', s.lastNow, 'unknown');
  // What the caller says reaches the machine only as a tool call, never as a raw voice event.
  const raw = 'now' in e ? e.now : s.lastNow;
  const rawAt = typeof raw === 'number' ? raw : s.lastNow;
  if (e.type === 'INTENT' && e.source === 'voice') return refused('origin_not_allowed', rawAt, e.type);
  if (!originAllowed(e, origin)) return refused('origin_not_allowed', rawAt, e.type);
  if (e.type === 'INTENT' && !(INTENTS as unknown[]).includes(e.intent)) return refused('bad_arguments', rawAt, e.type);
  if (e.type === 'LANG' && !(LANGS as readonly unknown[]).includes(e.lang)) return refused('bad_arguments', rawAt, e.type);
  if (e.type === 'NEWS' && !(NEWS_LINES as unknown[]).includes(e.line)) return refused('bad_arguments', rawAt, e.type);
  let stamp: number;
  if (origin === 'user' || origin === 'timer') {
    // Human actions and timers are never refused for clock reasons.
    stamp = effectiveTime(s.lastNow, raw);
    if ('now' in e) e = { ...e, now: stamp } as CoachEvent;
  } else {
    if (!clockOk(s.lastNow, raw)) return refused('bad_arguments', rawAt, e.type);
    stamp = raw;
  }
  return runMachineEvent(s, e, stamp, undefined, origin);
}

const EVENT_TYPES: string[] = ['START', 'INTENT', 'NEWS', 'LANG', 'TIMER', 'READY', 'RESUME', 'RESET'];

/** Runs one machine event and keeps version, episode, confirmation, counters and the clock in step. */
function runMachineEvent(s: AgentState, e: CoachEvent, stamp: number, ledgerTool?: string, origin?: EventOrigin): { state: AgentState; effects: Effect[] } {
  const r = step(s.coach, e);
  const before = s.coach.phase;
  const after = r.state.phase;
  const changed = !sameCoach(s.coach, r.state);
  const crossed = before !== after && (isConfirm(before) || isConfirm(after));
  const ledger = ledgerTool
    ? [...s.ledger, { at: stamp, version: s.version, tool: ledgerTool, accepted: true, phaseBefore: before, phaseAfter: after } as LedgerEntry]
    : s.ledger;
  return {
    state: {
      ...s,
      coach: r.state,
      // An event the machine ignored must not make an in-flight tool call stale. Neither must a timer tick that leaves the
      // phase unchanged (encourage, a step switch inside CPR): it is not new information from the caller. A timer that
      // CHANGES the phase bumps (a call generated for the earlier situation is stale), and so does one that crosses a CONFIRM phase.
      version: changed && !(origin === 'timer' && before === after) ? s.version + 1 : s.version,
      lastNow: advance(s.lastNow, stamp),
      episode: entersConfirm(before, after) ? s.episode + 1 : s.episode,
      stopRefusalsThisCpr: enteredCpr(before, after) ? 0 : s.stopRefusalsThisCpr,
      confirmation: crossed ? null : s.confirmation,
      ledger,
    },
    effects: r.effects,
  };
}

/**
 * The keyword coach's route, for a turn the agent cannot handle (it is down). The server may call this
 * ONLY while the agent is unavailable for that turn; it is not a second way for the agent to act. Every
 * call is written to the ledger (tool name 'fallback_intent'). It sends the intent to the
 * machine as a voice event under the machine's own rules, which already require the thing itself
 * ("breathing normally", "the ambulance is here"), never a bare yes. Confirmation clearing, the clock and
 * the ledger work as in `applyCoachEvent`; the clock rules are those of a tool call.
 */
export function applyFallbackIntent(s: AgentState, intent: Intent, now: number): { state: AgentState; effects: Effect[] } {
  if (!isState(s)) return { state: s, effects: [] };
  if (!(INTENTS as unknown[]).includes(intent)) {
    const entry: LedgerEntry = {
      at: s.lastNow, version: s.version, tool: 'fallback_intent', accepted: false, reason: 'bad_arguments',
      phaseBefore: s.coach.phase, phaseAfter: s.coach.phase,
    };
    return { state: { ...s, ledger: [...s.ledger, entry] }, effects: [] };
  }
  if (!clockOk(s.lastNow, now)) {
    const entry: LedgerEntry = {
      at: typeof now === 'number' && Number.isFinite(now) ? now : s.lastNow, version: s.version, tool: 'fallback_intent', accepted: false,
      reason: 'bad_arguments', phaseBefore: s.coach.phase, phaseAfter: s.coach.phase,
    };
    return { state: { ...s, ledger: [...s.ledger, entry] }, effects: [] };
  }
  // The one choke point: the keyword fallback never stops compressions. In a CONFIRM phase the intent that would confirm
  // the stop (breathing yes / the crew is here) is refused and ledgered; the machine is not asked. Stops come only from
  // `stop_cpr` with full evidence, or a real button.
  const ph = s.coach.phase;
  if ((ph === 'CONFIRM_BREATHING' && intent === 'BREATHING') || (ph === 'CONFIRM_AMBULANCE' && intent === 'AMBULANCE')) {
    const entry: LedgerEntry = { at: now, version: s.version, tool: 'fallback_intent', accepted: false, reason: 'fallback_cannot_stop', phaseBefore: ph, phaseAfter: ph };
    return { state: { ...s, lastNow: advance(s.lastNow, now), ledger: [...s.ledger, entry] }, effects: [] };
  }
  return runMachineEvent(s, { type: 'INTENT', intent, source: 'voice', now }, now, 'fallback_intent');
}

/**
 * A confirming question the machine raised itself (a button, the network's ambulance report, an earlier keyword fallback)
 * is recorded as the gate's confirmation, with no effects and no version bump, so the reply can be evaluated through
 * `stop_cpr`. A no-op outside a CONFIRM phase or when a confirmation is already open. Call it when the question is sent.
 */
export function adoptConfirmation(s: AgentState, now: number): AgentState {
  if (!isState(s) || !isConfirm(s.coach.phase) || s.confirmation !== null) return s;
  const kind: StopKind = s.coach.phase === 'CONFIRM_BREATHING' ? 'breathing' : 'crew';
  const confirmation: Confirmation = {
    id: s.nextConfirmationId, kind, askedAt: Number.isFinite(now) ? now : s.lastNow, playedAt: null, episode: s.episode, refusals: 0, refusedAtSeq: null,
  };
  return { ...s, confirmation, nextConfirmationId: s.nextConfirmationId + 1 };
}

const intentEv = (intent: Intent, now: number): CoachEvent => ({ type: 'INTENT', intent, source: 'voice', now });

const CONFIRM_PHASES: Phase[] = ['CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];
const phaseForKind = (k: StopKind): Phase => (k === 'breathing' ? 'CONFIRM_BREATHING' : 'CONFIRM_AMBULANCE');

/**
 * start_compressions replays the machine's own path, which would ask questions the agent has decided
 * to skip and record that the caller answered them. Drop the questions, and replace the records of
 * those answers with one honest record: the agent judged, the caller did not answer.
 */
function skipQuestions(effects: Effect[]): Effect[] {
  const skipped = (e: Effect) =>
    e.type === 'record' && (e.kind === 'unresponsive' || e.kind === 'responsive' || e.kind === 'not_breathing');
  const hadRecords = effects.some(skipped);
  const out: Effect[] = [];
  let droppedPositionSet = false;
  for (const e of effects) {
    if (e.type === 'ask') continue;
    if (skipped(e)) {
      if (hadRecords && !out.some((x) => x.type === 'record' && x.kind === 'not_breathing')) {
        out.push({ type: 'record', kind: 'not_breathing', detail: 'agent judged from the call' });
      }
      continue;
    }
    // The walk clears the answer timer once per step (one is enough), and sets then immediately
    // clears the "get into position" timer (a no-op pair).
    if (e.type === 'clearTimer' && e.id === 'answer' && out.some((x) => x.type === 'clearTimer' && x.id === 'answer')) continue;
    // Set-then-cleared in one walk is a no-op pair; a clear on its own (starting from POSITION, where the
    // timer was set earlier) is real and stays.
    if (e.type === 'timer' && e.id === 'position') { droppedPositionSet = true; continue; }
    if (e.type === 'clearTimer' && e.id === 'position' && droppedPositionSet) continue;
    out.push(e);
  }
  return out;
}

/** Counts refused stops in one run of compressions and, from the fourth, points every refusal to the buttons. */
export function applyTool(s: AgentState, call: ToolCall, rawCtx: ToolContext): Result {
  if (!isState(s)) return { state: s, effects: [], outcome: { accepted: false, reason: 'bad_arguments' } };
  const r = applyToolInner(s, call, rawCtx);
  if (r.outcome.accepted) return r;
  const tool = r.state.ledger.at(-1)?.tool;
  if (tool !== 'stop_cpr' && tool !== 'ask_stop_confirmation') return r;
  const count = tool === 'stop_cpr' ? r.state.stopRefusalsThisCpr + 1 : r.state.stopRefusalsThisCpr;
  if (count < MAX_STOP_REFUSALS) return count === r.state.stopRefusalsThisCpr ? r : { ...r, state: { ...r.state, stopRefusalsThisCpr: count } };
  return { state: { ...r.state, stopRefusalsThisCpr: count }, effects: r.effects, outcome: { ...r.outcome, pointToButtons: true } };
}

function applyToolInner(s: AgentState, call: ToolCall, rawCtx: ToolContext): Result {
  // Read the context once, inside a guard: a null context or a throwing getter is a refusal, not a crash.
  let ctx: ToolContext;
  try {
    const now: unknown = rawCtx.now;
    const version: unknown = rawCtx.version;
    ctx = { now: typeof now === 'number' ? now : NaN, version: typeof version === 'number' ? version : NaN };
  } catch {
    return refuse(s, { tool: 'unknown' }, { now: s.lastNow, version: NaN }, 'bad_arguments');
  }
  if (!clockOk(s.lastNow, ctx.now) || !Number.isFinite(ctx.version)) {
    // Unusable or rolled-back clock: expiry is measured in real elapsed time, so never go backwards.
    const name = (() => { try { const t = (call as { tool?: unknown } | null)?.tool; return typeof t === 'string' ? t.slice(0, 64) : 'unknown'; } catch { return 'unknown'; } })();
    return refuse(s, { tool: name }, { now: Number.isFinite(ctx.now) ? ctx.now : s.lastNow, version: ctx.version }, 'bad_arguments');
  }
  const snap = snapshot(call, ctx.now);
  if ('refusal' in snap) return refuse(s, { tool: snap.name }, ctx, snap.refusal);
  const t = snap.call;
  const c = t;
  if (ctx.version !== s.version) return refuse(s, c, ctx, 'stale');

  const now = ctx.now;
  const phase = s.coach.phase;

  switch (t.tool) {
    case 'record':
      return accept(s, t.tool, ctx, s.coach, [], { facts: [...s.facts, t.fact] });

    case 'set_language': {
      const r = run(s.coach, [{ type: 'LANG', lang: t.lang, now }]);
      return accept(s, t.tool, ctx, r.coach, r.effects);
    }

    case 'report_responsive': {
      if (phase !== 'ASK_RESPONSIVE') return refuse(s, c, ctx, 'wrong_phase');
      const intent: Intent = t.answer === 'yes' ? 'YES' : t.answer === 'no' ? 'NO' : 'UNSURE';
      const r = run(s.coach, [intentEv(intent, now)]);
      return accept(s, t.tool, ctx, r.coach, r.effects);
    }

    case 'report_breathing': {
      if (phase !== 'ASK_BREATHING') return refuse(s, c, ctx, 'wrong_phase');
      const intent: Intent = t.answer === 'normal' ? 'BREATHING' : t.answer === 'not_normal' ? 'NOT_BREATHING' : 'UNSURE';
      const r = run(s.coach, [intentEv(intent, now)]);
      return accept(s, t.tool, ctx, r.coach, r.effects);
    }

    case 'start_compressions': {
      if (!['LISTEN', 'ASK_RESPONSIVE', 'ASK_BREATHING', 'CONSCIOUS', 'POSITION'].includes(phase)) {
        return refuse(s, c, ctx, 'wrong_phase');
      }
      let coach = s.coach;
      const effects: Effect[] = [];
      // Walk the machine's own path to CPR; bounded so it can never loop.
      for (let i = 0; i < 6 && coach.phase !== 'CPR'; i++) {
        const ev: CoachEvent =
          coach.phase === 'ASK_BREATHING' ? intentEv('NOT_BREATHING', now)
          : coach.phase === 'POSITION' ? { type: 'READY', now }
          : intentEv('NO', now); // LISTEN, ASK_RESPONSIVE, CONSCIOUS
        const r = run(coach, [ev]);
        coach = r.coach;
        effects.push(...r.effects);
      }
      if (coach.phase !== 'CPR') return refuse(s, c, ctx, 'wrong_phase');
      return accept(s, t.tool, ctx, coach, skipQuestions(effects));
    }

    case 'coach_action':
      // Only while compressions run, never inside a confirming question, and it never changes the machine.
      if (phase !== 'CPR') return refuse(s, c, ctx, 'wrong_phase');
      return accept(s, t.tool, ctx, s.coach, []);

    case 'restart_cpr': {
      if (phase !== 'RECOVERY') return refuse(s, c, ctx, 'wrong_phase');
      const r = run(s.coach, [intentEv('NOT_BREATHING', now)]);
      return accept(s, t.tool, ctx, r.coach, r.effects);
    }

    case 'ask_stop_confirmation': {
      const conf = s.confirmation;
      const inConfirm = isConfirm(phase);
      const retry = inConfirm && conf !== null && conf.refusals === 1;
      // The machine itself raised the question (a network report or the fallback) and nothing is open:
      // the agent may take it over, for the matching kind only.
      const takeover = inConfirm && conf === null;
      if (phase !== 'CPR' && !retry && !takeover) return refuse(s, c, ctx, 'wrong_phase');
      if (retry && conf!.kind !== t.kind) return refuse(s, c, ctx, 'confirmation_kind_mismatch');
      if (takeover && phaseForKind(t.kind) !== phase) return refuse(s, c, ctx, 'confirmation_kind_mismatch');
      let coach = s.coach;
      let effects: Effect[];
      if (phase === 'CPR') {
        const r = run(coach, [intentEv(t.kind === 'breathing' ? 'BREATHING' : 'AMBULANCE', now)]);
        coach = r.coach;
        effects = r.effects;
      } else {
        // Same as the machine's own nudge: speak again and restart the confirm window.
        effects = [
          { type: 'clearTimer', id: 'confirm' },
          { type: 'say', line: phase as 'CONFIRM_BREATHING' | 'CONFIRM_AMBULANCE', lang: coach.lang },
          { type: 'timer', id: 'confirm', ms: TIMINGS.confirmMs, afterSpeech: true },
        ];
      }
      const confirmation: Confirmation = {
        id: s.nextConfirmationId, kind: t.kind, askedAt: now, playedAt: null,
        episode: phase === 'CPR' ? s.episode + 1 : s.episode,
        refusals: retry ? conf!.refusals : 0,
        // a retry is a new confirmation id: its first refusal may count again
        refusedAtSeq: null,
      };
      return accept(s, t.tool, ctx, coach, effects, { confirmation, nextConfirmationId: s.nextConfirmationId + 1 });
    }

    case 'stop_cpr':
      return stopCpr(s, t, ctx);
  }
}

/** Words that show the reply is about breathing (session language or English). */
const BREATH_WORDS = [
  'breath', 'brething', 'breething', 'brithing', 'saans', 'sans', 'sanse', 'साँस', 'सांस', 'मूच', 'மூச்சு', 'moochu', 'mooch',
  'ఊపిరి', 'శ్వాస', 'oopiri', 'upiri', 'ಉಸಿರು', 'usiru', 'ശ്വാസം', 'shwasam', 'শ্বাস', 'shash', 'श्वास', 'shwas',
  'ब्रीदिंग', 'ब्रीथिंग', 'ब्रिदिंग', 'ब्रीदींग', 'ரீத்திங்', 'ரீதிங்', 'ரீத்தின்', 'బ్రీతింగ్', 'బ్రీథింగ్', 'బ్రీదింగ్',
];
/** Words that show the reply is about the ambulance or crew. */
const CREW_WORDS = [
  'ambul', 'embul', 'ambal', 'ambil', 'paramedic', 'crew', '108', 'doctor', 'medical team', 'डॉक्टर', 'डाक्टर',
  'बुलेंस', 'बुलैंस', 'बुलेन्स', 'बुलैन्स', 'बुलन्स', 'बूलेंस', 'बुलांस', 'ம்புலன்', 'ம்புலென்', 'ம்புலேன்', 'బులెన్స', 'బులేన్స', 'బులన్స',
  'एम्बुलेंस', 'एंबुलेंस',
];

/**
 * Whether the reply names the thing. English and Hindi (and the older lists of the other languages) are exactly as on main; the
 * lists written for Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi (stopwords.ts) are applied only in a session in that
 * language, and match at the start of a word (see `SixMatcher`), never as arbitrary substrings.
 */
function namesTheThing(text: string, kind: StopKind, lang: Lang): boolean {
  const t = text.normalize('NFC').toLowerCase();
  if ((kind === 'breathing' ? BREATH_WORDS : CREW_WORDS).some((w) => t.includes(w))) return true;
  return isSixLang(lang) ? SIX_NAMES[lang][kind === 'breathing' ? 'breath' : 'crew'].matches(text) : false;
}

/** Refusals about what the reply said count towards the one retry; procedural ones do not. */
const CONTENT_REASONS: RefusalReason[] = ['verdict_not_clear_yes', 'low_confidence', 'reply_is_hedged', 'reply_does_not_say_it'];

/**
 * Doubt markers. A reply containing one is never evidence for a stop, whatever the confidence: "I think the ambulance is
 * here" is a guess, and a guess must not stop compressions. English, then Hindi in Latin letters, then Devanagari.
 * Matched as whole words or phrases on the normalised text (see `hedgeForm`: case, width, dashes, underscores, punctuation,
 * zero-width characters and runs of whitespace are all smoothed out): "maybelline" and "hogaya" are not hedges, "hogi" and
 * "hoga" are only as whole words.
 */
const HEDGE_MARKERS: readonly string[] = [
  'i think', 'i guess', 'maybe', 'perhaps', 'probably', 'might', 'may be', 'not sure', 'seems', 'looks like', 'i hope', 'hopefully',
  'should be', 'must be', 'could be', 'i believe', 'i suppose', 'not certain', "don't know", 'dont know', 'sort of', 'kind of',
  'shayad', 'lagta hai', 'lag raha hai', 'lagti hai', 'lag rahi hai', 'ho sakta hai', 'pata nahi', 'hoga', 'hogi', 'honge',
  'शायद', 'लगता है', 'लग रहा है', 'लगती है', 'लग रही है', 'हो सकता है', 'पता नहीं', 'होगा', 'होगी', 'होंगे',
];
/**
 * The form a reply is checked in: the same clean-up the intent matcher does, and more, so a hedge cannot be dressed up
 * while the matcher still reads the arrival. NFKC (full-width letters become plain), lower-case, the Devanagari nukta and
 * candrabindu folded to their base forms, every format character (Unicode category Cf: zero-width space, joiner,
 * non-joiner, word joiner, soft hyphen, byte-order mark) replaced by `formatAs`, and everything that is not a letter, a
 * combining mark or a digit (hyphens, dashes, underscores, punctuation, any run of whitespace) turned into one space.
 */
function hedgeForm(text: string, formatAs: ' ' | ''): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\u0307/g, '') // the dot a capital dotted I leaves behind when lower-cased
    .replace(/\p{Cf}/gu, formatAs)
    .replace(/\u093C/g, '') // nukta
    .replace(/\u0901/g, '\u0902') // candrabindu -> anusvara
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

const HEDGE_FORMS: readonly string[] = HEDGE_MARKERS.map((m) => ` ${hedgeForm(m, ' ')} `);

/**
 * Matcher for the lists written for the six languages (they attach endings to their words, so entries are stems). An entry that
 * is plain Latin letters is a whole word; an entry that begins with `-`, a vowel sign or another combining mark is an ending and is
 * found inside a word; every other entry is found at the start of a word. Both readings of a format character are tried.
 */
class SixMatcher {
  private readonly whole: string[] = [];
  private readonly initial: string[] = [];
  private readonly ending: string[] = [];
  constructor(entries: readonly string[]) {
    for (const e of entries) {
      const f = hedgeForm(e, ' ');
      if (!f) continue;
      if (/^[a-z0-9 ]+$/.test(f)) this.whole.push(` ${f} `);
      else if (e.startsWith('-') || /^\p{M}/u.test(f)) this.ending.push(f);
      else this.initial.push(` ${f}`);
    }
  }
  matches(text: string): boolean {
    if (typeof text !== 'string') return false;
    return (['', ' '] as const).some((formatAs) => {
      const padded = ` ${hedgeForm(text, formatAs)} `;
      return this.whole.some((m) => padded.includes(m)) || this.initial.some((m) => padded.includes(m)) || this.ending.some((m) => padded.includes(m));
    });
  }
}
const SIX_HEDGE = Object.fromEntries((Object.keys(STOP_WORDS_SIX) as Array<keyof typeof STOP_WORDS_SIX>).map((l) => [l, new SixMatcher(STOP_WORDS_SIX[l].hedge)])) as Record<keyof typeof STOP_WORDS_SIX, SixMatcher>;
const SIX_NAMES = Object.fromEntries((Object.keys(STOP_WORDS_SIX) as Array<keyof typeof STOP_WORDS_SIX>).map((l) => [l, { breath: new SixMatcher(STOP_WORDS_SIX[l].breath), crew: new SixMatcher(STOP_WORDS_SIX[l].crew) }])) as Record<keyof typeof STOP_WORDS_SIX, { breath: SixMatcher; crew: SixMatcher }>;

/**
 * True when the reply contains a doubt marker (see HEDGE_MARKERS), on whole words. A format character might be meant as
 * a space ("I<zero-width space>think") or as nothing (a zero-width joiner inside a Hindi word), so both readings are
 * checked. Never throws.
 */
export function isHedged(text: string, lang: Lang): boolean {
  if (typeof text !== 'string') return false;
  // The English and Hindi markers apply in every language (as on main); a six-language list applies only in its own language.
  const base = (['', ' '] as const).some((formatAs) => {
    const padded = ` ${hedgeForm(text, formatAs)} `;
    return HEDGE_FORMS.some((m) => padded.includes(m));
  });
  return base || (isSixLang(lang) && SIX_HEDGE[lang].matches(text));
}

function stopCpr(s: AgentState, t: Extract<ToolCall, { tool: 'stop_cpr' }>, ctx: ToolContext): Result {
  const conf = s.confirmation;
  const { reply } = t;
  const fail = (reason: RefusalReason): Result => {
    if (!conf || !CONTENT_REASONS.includes(reason)) return refuse(s, t, ctx, reason);
    // At most one content refusal per confirmation per caller utterance: repeating the same refused
    // stop must not use up the retry.
    const refusals = conf.refusedAtSeq === s.callerSeq ? conf.refusals : conf.refusals + 1;
    return refuse(s, t, ctx, reason, refusals >= 2 ? { pointToButtons: true } : {}, { ...conf, refusals, refusedAtSeq: s.callerSeq });
  };

  // Fail closed: the hedge and names-the-thing checks are per language, so with no known language they cannot be run.
  if (!(LANGS as readonly unknown[]).includes(s.coach.lang)) return refuse(s, t, ctx, 'bad_language');
  if (!isConfirm(s.coach.phase)) return refuse(s, t, ctx, 'wrong_phase');
  if (!conf) return refuse(s, t, ctx, 'no_confirmation_asked');
  if (conf.kind !== t.kind || phaseForKind(conf.kind) !== s.coach.phase) return fail('confirmation_kind_mismatch');
  if (conf.episode !== s.episode) return fail('confirmation_superseded');
  // The evidence must come from the latest recorded utterance: same sequence AND same time. Zero means
  // the server never recorded an utterance at all.
  if (s.callerSeq === 0 || reply.seq !== s.callerSeq || reply.at !== s.callerAt) return refuse(s, t, ctx, 'reply_superseded');
  if (conf.playedAt === null) return fail('question_not_finished');
  if (!(ctx.now >= conf.playedAt && conf.playedAt >= conf.askedAt)) return fail('bad_arguments');
  if (ctx.now - conf.playedAt > CONFIRM_TTL_MS) return fail('confirmation_expired');
  if (reply.fromCaller !== true) return fail('reply_not_from_caller');
  if (reply.at < conf.playedAt) return fail('reply_before_question');
  if (reply.verdict !== 'clear_yes') return fail('verdict_not_clear_yes');
  if (reply.confidence < STOP_MIN_CONFIDENCE) return fail('low_confidence');

  // A guess is not a confirmation, however sure the check is of the words.
  if (isHedged(reply.text, s.coach.lang)) return fail('reply_is_hedged');

  const matched = matchIntent(reply.text, s.coach.lang)?.intent;
  // The machine only accepts BREATHING for the breathing question and AMBULANCE for the crew
  // question; a bare "they're here" (ARRIVED) confirms nothing there, so it is not enough here either.
  const wanted: Intent = t.kind === 'breathing' ? 'BREATHING' : 'AMBULANCE';
  // matchIntent alone is not enough: "yes he opened his eyes" reads as BREATHING. The reply must also
  // name the thing it confirms.
  if (matched !== wanted || !namesTheThing(reply.text, t.kind, s.coach.lang)) return fail('reply_does_not_say_it');

  const r = run(s.coach, [intentEv(wanted, ctx.now)]);
  return accept(s, t.tool, ctx, r.coach, r.effects, { confirmation: null });
}
