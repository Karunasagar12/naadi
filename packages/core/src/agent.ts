import { step, TIMINGS } from './machine.js';
import type { CoachEvent, CoachState, Effect, Phase } from './machine.js';
import { LANGS } from './types.js';
import type { Intent, Lang } from './types.js';
import { matchIntent } from './intents.js';

/**
 * The agent gate. Every tool call from the AI agent passes through `applyTool`, a reducer around the
 * existing `step()` state machine. It translates tools into machine events, refuses anything the rules
 * forbid, and records every attempt in a ledger. It is pure: time and evidence are passed in.
 *
 * Safety: once compressions start, only a confirmed "breathing" or "ambulance crew is here" stops them.
 * The gate never emits an event with source 'button'.
 *
 * Callers must never call `step()` on `AgentState.coach` directly. Tools go through `applyTool`; every
 * other event (buttons, timers, network, news) goes through `applyCoachEvent`, which keeps the
 * confirmation and episode bookkeeping in step with the machine. Bypassing it can leave an old
 * confirmation open across a new confirm episode.
 */

export const CONFIRM_TTL_MS = 12000;
export const STOP_MIN_CONFIDENCE = 0.85;

export type StopKind = 'breathing' | 'crew';

export interface ReplyEvidence {
  /** What the caller said, as transcribed. */
  text: string;
  /** Wall-clock ms when the caller's speech started. */
  at: number;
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
  | { tool: 'restart_cpr' };

export type RefusalReason =
  | 'unknown_tool' | 'bad_arguments' | 'stale' | 'wrong_phase'
  | 'no_confirmation_asked' | 'confirmation_kind_mismatch' | 'question_not_finished'
  | 'confirmation_expired' | 'reply_not_from_caller' | 'reply_before_question'
  | 'verdict_not_clear_yes' | 'low_confidence' | 'reply_does_not_say_it'
  | 'confirmation_superseded';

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
}

export interface AgentState {
  coach: CoachState;
  /** Increases on every accepted tool call and every caller utterance. */
  version: number;
  confirmation: Confirmation | null;
  nextConfirmationId: number;
  /** Increases on every entry into a CONFIRM_* phase, however it was caused. */
  episode: number;
  facts: string[];
  ledger: LedgerEntry[];
}

export interface ToolContext {
  now: number;
  /** The incident version the call was computed against. */
  version: number;
}

export function initialAgentState(coach: CoachState): AgentState {
  return { coach, version: 0, confirmation: null, nextConfirmationId: 1, episode: 0, facts: [], ledger: [] };
}

/** The caller said something new: bump the version so in-flight tool calls go stale. */
export function noteCallerSpoke(s: AgentState): AgentState {
  return { ...s, version: s.version + 1 };
}

/** The confirming question with this id finished playing at `now`. */
export function notePlayed(s: AgentState, confirmationId: number, now: number): AgentState {
  const c = s.confirmation;
  if (!Number.isFinite(now) || !c || c.id !== confirmationId || c.playedAt !== null || now < c.askedAt) return s;
  return { ...s, confirmation: { ...c, playedAt: now } };
}

type Result = { state: AgentState; effects: Effect[]; outcome: ToolOutcome };

const KNOWN_TOOLS = [
  'record', 'set_language', 'report_responsive', 'report_breathing',
  'start_compressions', 'ask_stop_confirmation', 'stop_cpr', 'restart_cpr',
] as const;

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

function validReply(r: unknown): r is ReplyEvidence {
  return (
    isObj(r) &&
    typeof r.text === 'string' &&
    typeof r.at === 'number' && Number.isFinite(r.at) &&
    typeof r.fromCaller === 'boolean' &&
    (r.verdict === 'clear_yes' || r.verdict === 'clear_no' || r.verdict === 'unclear') &&
    typeof r.confidence === 'number' && Number.isFinite(r.confidence)
  );
}

/** Null when the arguments are well formed. */
function badArguments(c: Record<string, unknown>, now: number): boolean {
  if (!Number.isFinite(now)) return true;
  switch (c.tool) {
    case 'record':
      return typeof c.fact !== 'string';
    case 'set_language':
      return !(LANGS as readonly unknown[]).includes(c.lang);
    case 'report_responsive':
      return !['yes', 'no', 'unsure'].includes(c.answer as string);
    case 'report_breathing':
      return !['normal', 'not_normal', 'unsure'].includes(c.answer as string);
    case 'ask_stop_confirmation':
      return c.kind !== 'breathing' && c.kind !== 'crew';
    case 'stop_cpr':
      return (
        (c.kind !== 'breathing' && c.kind !== 'crew') || !validReply(c.reply) ||
        c.reply.confidence < 0 || c.reply.confidence > 1 || c.reply.at > now
      );
    default:
      return false;
  }
}

function refuse(s: AgentState, call: unknown, ctx: ToolContext, reason: RefusalReason, extra: Partial<ToolOutcome> = {}, confirmation: Confirmation | null = s.confirmation): Result {
  const tool = isObj(call) && typeof call.tool === 'string' ? call.tool : 'unknown';
  const entry: LedgerEntry = {
    at: ctx.now, version: s.version, tool, accepted: false, reason,
    phaseBefore: s.coach.phase, phaseAfter: s.coach.phase,
  };
  return {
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
    state: { ...s, episode, ...patch, coach, version: s.version + 1, ledger: [...s.ledger, entry] },
    effects,
    outcome: { accepted: true },
  };
}

const isConfirm = (p: Phase): boolean => p === 'CONFIRM_BREATHING' || p === 'CONFIRM_AMBULANCE';
const entersConfirm = (before: Phase, after: Phase): boolean => isConfirm(after) && before !== after;

/**
 * Every event that is not an agent tool call (a button, a timer, the network, news) goes through here.
 * Voice-sourced INTENT events are ignored here: speech only counts through `applyTool`.
 * It runs the machine, bumps the version, and ends any open confirmation whenever the phase enters or
 * leaves a CONFIRM_* phase, so a reply that answered an earlier question can never answer a new one.
 */
export function applyCoachEvent(s: AgentState, e: CoachEvent): { state: AgentState; effects: Effect[] } {
  // What the caller says reaches the machine only as a tool call, never as a raw voice event.
  if (e.type === 'INTENT' && e.source === 'voice') return { state: s, effects: [] };
  const r = step(s.coach, e);
  const before = s.coach.phase;
  const after = r.state.phase;
  const crossed = before !== after && (isConfirm(before) || isConfirm(after));
  return {
    state: {
      ...s,
      coach: r.state,
      version: s.version + 1,
      episode: entersConfirm(before, after) ? s.episode + 1 : s.episode,
      confirmation: crossed ? null : s.confirmation,
    },
    effects: r.effects,
  };
}

const intentEv = (intent: Intent, now: number): CoachEvent => ({ type: 'INTENT', intent, source: 'voice', now });

const CONFIRM_PHASES: Phase[] = ['CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];
const phaseForKind = (k: StopKind): Phase => (k === 'breathing' ? 'CONFIRM_BREATHING' : 'CONFIRM_AMBULANCE');

export function applyTool(s: AgentState, call: ToolCall, ctx: ToolContext): Result {
  const c: unknown = call;
  if (!isObj(c) || !(KNOWN_TOOLS as readonly unknown[]).includes(c.tool)) return refuse(s, c, ctx, 'unknown_tool');
  if (badArguments(c, ctx.now)) return refuse(s, c, ctx, 'bad_arguments');
  if (ctx.version !== s.version) return refuse(s, c, ctx, 'stale');

  const now = ctx.now;
  const phase = s.coach.phase;
  const t = call;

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
      return accept(s, t.tool, ctx, coach, effects);
    }

    case 'restart_cpr': {
      if (phase !== 'RECOVERY') return refuse(s, c, ctx, 'wrong_phase');
      const r = run(s.coach, [intentEv('NOT_BREATHING', now)]);
      return accept(s, t.tool, ctx, r.coach, r.effects);
    }

    case 'ask_stop_confirmation': {
      const conf = s.confirmation;
      const inConfirm = isConfirm(phase);
      const retry = inConfirm && conf !== null && conf.refusals === 1;
      if (phase !== 'CPR' && !retry) return refuse(s, c, ctx, 'wrong_phase');
      if (retry && conf!.kind !== t.kind) return refuse(s, c, ctx, 'confirmation_kind_mismatch');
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
        episode: retry ? s.episode : s.episode + 1,
        refusals: retry ? conf!.refusals : 0,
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
  'ambul', 'embul', 'ambal', 'ambil', 'paramedic', 'crew', '108',
  'बुलेंस', 'बुलैंस', 'बुलेन्स', 'बुलैन्स', 'बुलन्स', 'बूलेंस', 'बुलांस', 'ம்புலன்', 'ம்புலென்', 'ம்புலேன்', 'బులెన్స', 'బులేన్స', 'బులన్స',
  'एम्बुलेंस', 'एंबुलेंस',
];

function namesTheThing(text: string, kind: StopKind): boolean {
  const t = text.normalize('NFC').toLowerCase();
  return (kind === 'breathing' ? BREATH_WORDS : CREW_WORDS).some((w) => t.includes(w));
}

/** Refusals about what the reply said count towards the one retry; procedural ones do not. */
const CONTENT_REASONS: RefusalReason[] = ['verdict_not_clear_yes', 'low_confidence', 'reply_does_not_say_it'];

function stopCpr(s: AgentState, t: Extract<ToolCall, { tool: 'stop_cpr' }>, ctx: ToolContext): Result {
  const conf = s.confirmation;
  const { reply } = t;
  const fail = (reason: RefusalReason): Result => {
    if (!conf || !CONTENT_REASONS.includes(reason)) return refuse(s, t, ctx, reason);
    const refusals = conf.refusals + 1;
    return refuse(s, t, ctx, reason, refusals >= 2 ? { pointToButtons: true } : {}, { ...conf, refusals });
  };

  if (!isConfirm(s.coach.phase)) return refuse(s, t, ctx, 'wrong_phase');
  if (!conf) return refuse(s, t, ctx, 'no_confirmation_asked');
  if (conf.kind !== t.kind || phaseForKind(conf.kind) !== s.coach.phase) return fail('confirmation_kind_mismatch');
  if (conf.episode !== s.episode) return fail('confirmation_superseded');
  if (conf.playedAt === null) return fail('question_not_finished');
  if (!(ctx.now >= conf.playedAt && conf.playedAt >= conf.askedAt)) return fail('bad_arguments');
  if (ctx.now - conf.playedAt > CONFIRM_TTL_MS) return fail('confirmation_expired');
  if (reply.fromCaller !== true) return fail('reply_not_from_caller');
  if (reply.at < conf.playedAt) return fail('reply_before_question');
  if (reply.verdict !== 'clear_yes') return fail('verdict_not_clear_yes');
  if (reply.confidence < STOP_MIN_CONFIDENCE) return fail('low_confidence');

  const matched = matchIntent(reply.text, s.coach.lang)?.intent;
  // The machine only accepts BREATHING for the breathing question and AMBULANCE for the crew
  // question; a bare "they're here" (ARRIVED) confirms nothing there, so it is not enough here either.
  const wanted: Intent = t.kind === 'breathing' ? 'BREATHING' : 'AMBULANCE';
  // matchIntent alone is not enough: "yes he opened his eyes" reads as BREATHING. The reply must also
  // name the thing it confirms.
  if (matched !== wanted || !namesTheThing(reply.text, t.kind)) return fail('reply_does_not_say_it');

  const r = run(s.coach, [intentEv(wanted, ctx.now)]);
  return accept(s, t.tool, ctx, r.coach, r.effects, { confirmation: null });
}
