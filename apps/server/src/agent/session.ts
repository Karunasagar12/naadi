import { randomBytes } from 'node:crypto';
import {
  adoptConfirmation,
  applyCoachEvent,
  applyFallbackIntent,
  applyTool,
  buildHandover,
  cprElapsedMs,
  guardSpeech,
  guardedPhase,
  initialAgentState,
  initialState,
  line as lineText,
  isHedged,
  matchIntent,
  noteCallerSpoke,
  notePlayed,
  TIMINGS,
  CONFIRM_TTL_MS,
  type AgentState,
  type CoachEvent,
  type Effect,
  type HandoverEvent,
  type Lang,
  type LedgerEntry,
  type LineId,
  type Phase,
  type RefusalReason,
  type StopKind,
  type TimerId,
  type ToolCall,
} from '@naadi/core';
import type { Store } from '../store.js';
import type { LiveSideband, OpenAIClient } from './openai.js';
import { RELEASE_INSTRUCTION, SILENT_INSTRUCTION, STOP_NOW_INSTRUCTION, buildSessionConfig, readExactly, replyQuestion, situationQuestion, thinkingFor, callHint } from './prompts.js';
import { guardClaims, guardComfort } from './claims.js';
import { convoText, type ConvoLine } from './convo-log.js';
import { describeMemory, emptyMemory, memoryDiff, noteMemory, type Memory } from './caller-memory.js';
import { ASK_108_AFTER_SECS, dueFlowAction, emptyFacts, noteCallerWords, signOfLife, type FlowAction, type SceneFacts } from './session-facts.js';
import { ECHO_WINDOW_MS, TRANSCRIPT_LAG_MS, Utterances, isEcho, words, type Utterance } from './utterances.js';
import type { IncidentEventBody } from '../store.js';
import { operatorLines } from '../call/operator-lines.js';
import { OWN_WORDS_GRACE_MS, type AgentTransport, type Floor, type OperatorHooks } from './transport.js';
import type { TextBrain } from './text-transport.js';
import { MicGate, type GateNote } from './mic-gate.js';
import type { UtteranceMeta } from './text-path.js';

/**
 * One live coaching session for one incident. It turns Live events into calls on the agent gate
 * (`packages/core/src/agent.ts`), runs the machine's timers on the server's clock, and pushes a small
 * event stream to the browser. It never calls `step()`: only `applyTool`, `applyCoachEvent`,
 * `applyFallbackIntent`, `noteCallerSpoke` and `notePlayed`.
 *
 * Time: every `now` and every utterance time given to the gate comes from the injected server clock.
 * Evidence for `stop_cpr` is built here from the caller's transcript and the Decisions answer; nothing the
 * model puts in its own arguments is forwarded.
 */

/** How long the agent has to answer a caller utterance before the keyword coach takes the turn (AGENT_TIMEOUT_MS). The reasoning model takes 2.5 to 4 s. */
export const AGENT_TIMEOUT_MS = 5000;
/** The confirm window waits (1.5 s at a time, up to 4 times) for a reply being said or evaluated. */
/** Live splits a sentence into utterances when its transcript stalls: two caller utterances this close are read together for the stop question. */
const ASK_JOIN_MS = 3000;
const CONFIRM_HOLD_MS = 1500;
const FLOW_TICK_MS = 4000;
/** The written instruction clips (alert, position, start): once compressions run, only one plays, and the next waits this long after any clip ended. */
const INSTRUCTION_CLIPS: readonly LineId[] = ['ALERT', 'ALERT_PRACTICE', 'POSITION', 'START'];
export const SPOKEN_COUNT_ALONE_MS = 8000;
/** Before compressions every completed caller utterance gets a spoken reply: Live first, a recorded guiding line if Live has not spoken within this. */
export const REPLY_WITHIN_MS = 3000;
/** A call whose audio is never transcribed: a caller who was heard but has produced no transcript this long is treated as needing the steps. */
/** The situation verdict a call acts on to start coaching or to redirect (a collapse, another emergency, a child). */
export const CALL_START_MIN_CONFIDENCE = 0.6;
/** The kinds the Live voice may report before compressions on a call. */
const REPORT_KINDS = ['adult_collapse', 'awake_or_breathing', 'other_emergency', 'child', 'not_emergency', 'cannot_tell'];
/** After a redirect with no further word from the caller or the voice, the call ends this long later. */
export const REDIRECT_END_MS = 25_000;
export const NO_TRANSCRIPT_START_MS = 8000;
/** After the direct question, this long with still no transcript: the operator says it cannot hear the caller. */
export const NO_TRANSCRIPT_GIVE_UP_MS = 15_000;
/** On a call a timer-driven re-ask waits while the caller is speaking and this long after. */
export const CALL_REASK_QUIET_MS = 2000;
/** A bare, clear yes. */
const isDirectYes = (t: string): boolean => /^\s*(?:(?:yes|yeah|yep|yup|yes please|haan|han|ha|हाँ|हां|जी हाँ|जी)\b[\s,.!]*){1,3}$/i.test(t.trim()) || /^\s*(?:yes|yeah|हाँ|हां)[,.!]?\s+(?:he|she|someone|my|they|वो|वह|कोई)\b/i.test(t.trim());
/** The operator's last words asked whether someone has collapsed or is hurt. */
const askedAboutCollapse = (t: string): boolean => /collaps|hurt|fallen|fell|unconscious|not (?:waking|responding)|गिर|घायल|बेहोश/i.test(t) && /\?\s*$/.test(t.trim());
/** Clips that ask or prompt again (never a correction, never a confirming question) wait while the Live voice is talking, up to this long. */
/** Words that must be in what the Live voice said for it to count as the confirming question (compared after NFC normalisation and lower-casing; any one word of each group). */
const REQUIRED_WORDS: Record<'en' | 'hi', Record<StopKind, string[][]>> = {
  en: { breathing: [['breathing'], ['normally', 'normal']], crew: [['ambulance'], ['here']] },
  hi: { breathing: [['साँस', 'सांस'], ['ठीक', 'सामान्य']], crew: [['एम्बुलेंस', 'एंबुलेंस', 'बचाव'], ['आ', 'पहुँच', 'पहुंच', 'यहाँ', 'यहां']] },
};
const normSpoken = (t: string): string[] => t.normalize('NFC').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
export function hasRequiredWords(transcript: string, lang: 'en' | 'hi', kind: StopKind): boolean {
  const toks = new Set(normSpoken(transcript));
  return REQUIRED_WORDS[lang][kind].every((group) => group.some((w) => toks.has(w)));
}
/** A voice-asked confirming question: speech already in progress at the ask is ignored until a gap of this long in the voice's words; it is played when the voice has then been quiet this long. */
export const VOICE_ASK_GAP_MS = 300;
export const VOICE_ASK_QUIET_MS = 700;
/** Not said within this long of the ask: asked once more (a fresh collection), then the recorded clip. */
export const VOICE_ASK_GIVE_UP_MS = 6000;
export const VOICE_ASK_MAX_TRIES = 2;

/** Before compressions the voice is given ONE short question, never the long line (talk less, leave room to listen). */
const SHORT_Q: Record<'en' | 'hi', Record<string, string>> = {
  en: { ASK_RESPONSIVE: 'Are they responding?', ASK_BREATHING: 'Are they breathing normally?' },
  hi: { ASK_RESPONSIVE: 'क्या वे जवाब दे रहे हैं?', ASK_BREATHING: 'क्या वे ठीक से साँस ले रहे हैं?' },
};
/** The one re-ask, worded differently from the first. (Hindi not yet reviewed by a native speaker.) */
const REASK_Q: Record<'en' | 'hi', Record<string, string>> = {
  en: { ASK_RESPONSIVE: 'Can you tell me: do they wake up?', ASK_BREATHING: 'Can you tell me: is their chest moving?' },
  hi: { ASK_RESPONSIVE: 'मुझे बताइए: क्या वे जाग रहे हैं?', ASK_BREATHING: 'मुझे बताइए: क्या उनकी छाती चल रही है?' },
};
/** A question is followed by at least this much real silence (since the end of coach audio) before it is asked again. */
export const REASK_AFTER_SILENCE_MS = 10_000;
const NOT_SURE_RE = /not sure|don'?t know|do not know|unsure|gasp|snor|खर्राटे|हाँफ|हांफ|पता नहीं|पक्का नहीं|pata nahi/i;
const PROMPT_CLIPS: readonly LineId[] = ['ASK_RESPONSIVE', 'ASK_BREATHING', 'GUIDE_RESPONSIVE', 'GUIDE_BREATHING', 'NO_MATCH', 'NO_VOICE', 'CONSCIOUS'];
const VOICE_WAIT_MAX_MS = 6000;
/** Guiding and re-ask clips belong to the questions before compressions: once they run, or inside a confirm window, they are dropped. */
const REASK_CLIPS: readonly LineId[] = ['GUIDE_RESPONSIVE', 'GUIDE_BREATHING', 'ASK_RESPONSIVE', 'ASK_BREATHING'];
/**
 * A text session's confirm window (the machine's is 7 s, counted from when the question's clip ends). The caller's reply is
 * only seen once Scribe has finalised it, about 0.8 s after they stop; in the Tamil run a 3.3 s reply that began 2 s after the
 * question ended was final 6.1 s after it, and a slower one missed 7 s. 10 s covers that and still ends 2 s before the
 * confirmation's own time-to-live (CONFIRM_TTL_MS, 12 s from the clip's end), so the window can never outlive the evidence.
 */
/** Speech heard this close to the end of a confirming question (or straddling it) means the caller may be mid-sentence. */
export const MID_SENTENCE_MS = 3000;
export const TEXT_CONFIRM_MS = Math.min(10_000, CONFIRM_TTL_MS - 2000);
const MAX_CONFIRM_HOLDS = 4;
/** Words of the confirming question heard back as the caller: refused as a reply if its speech began less than this after the clip ended. */
export const QUESTION_ECHO_GUARD_MS = 1000;
/** Transcript deltas needed before the provider's own speech timestamps are trusted to be mapped to the server clock. */
const CLOCK_SAMPLES = 3;
const CLOCK_DISAGREE_MS = 1500;
/** The Decisions "situation" answer must be at least this sure before the server acts on it. */
export const SITUATION_MIN_CONFIDENCE = 0.8;
/** A rough length for a confirming clip, for how long the voice is kept quiet around it. */
export const CONFIRM_CLIP_ESTIMATE_MS = 4000;
const PRE_CPR: readonly Phase[] = ['LISTEN', 'ASK_RESPONSIVE', 'ASK_BREATHING', 'CONSCIOUS', 'POSITION'];
export const GUARD_MUTE_MS = 2500;
/** Speech that began later than a coach line's end plus this is the caller, whatever its words. */
export const ECHO_END_SLACK_MS = 300;
/** Mute the Live voice for this long when its sideband is lost: nothing is checking what it says. */
export const LOST_MUTE_MS = 600_000;
/** Without a spoken-line-finished event, a live-mode question counts as played this long after its last word. */
export const LIVE_PLAYED_GAP_MS = 2500;
/** If the browser never reports a clip ended, carry on after this long so nothing waits forever. */
export const CLIP_FALLBACK_MS = 15_000;
/** A rough length for a line the voice speaks itself, for timers that start after speech. */
export const SPOKEN_ESTIMATE_MS = 4000;
/** A session is closed after this long, whatever is happening (AGENT_SESSION_MAX_MINUTES). */
export const DEFAULT_MAX_MS = 30 * 60_000;
/**
 * While a web session waits to take the floor from a call, the browser's Live voice is kept silent: a mute of this
 * length is repeated every PENDING_MUTE_EVERY_MS. (A browser keeps the longest mute, so a long one could not be
 * lifted when the floor passes; this way the voice is audible at most PENDING_MUTE_MS after it does.)
 */
export const PENDING_MUTE_MS = 4000;
export const PENDING_MUTE_EVERY_MS = 3000;
/** A session with no caller words and no compressions running is closed after this long. */
export const IDLE_MS = 3 * 60_000;
export const MAX_LEDGER_ENTRIES = 2000;
export const MAX_HANDLED_CALLS = 5000;
export const MAX_FACTS = 200;
/** A voice sentence is finished and checked at this length even without punctuation. */
export const MAX_SENTENCE_CHARS = 400;
/** A stop that arrives while the reply is still open waits at most this long for it to close. */
export const STOP_WAIT_MS = 2000;
const MAX_DELEGATIONS = 200;
/** How long a half-finished voice sentence may sit before it is checked anyway. */
const SENTENCE_QUIET_MS = 900;

export type Step = 'start' | 'shout' | 'breathing' | 'hands' | 'push' | 'recovery' | 'handover';
export type ListeningStatus = 'on' | 'off' | 'agent_down';
export type ButtonAction = 'breathing' | 'crew' | 'not_breathing' | 'ready' | 'resume' | 'reset' | 'yes' | 'no';
/** Reasons the session itself adds to the gate's `RefusalReason`s. */
export type SessionRefusal = 'caller_still_speaking' | 'handled_by_fallback' | 'not_floor_holder' | 'link_limit' | 'send_failed';
type AnyRefusal = RefusalReason | SessionRefusal;
export type LedgerView = Omit<LedgerEntry, 'reason'> & { reason?: RefusalReason | SessionRefusal; summary: string };

/** The contract with the browser (plan 2, "The contract between server and browser"). */
export type AgentStreamEvent =
  | { event: 'state'; data: { phase: Phase; step: Step; counting: boolean; version: number; cprMs: number } }
  | { event: 'play'; data: { line: LineId; lang: Lang; confirmationId?: number } }
  | { event: 'mute'; data: { ms: number } }
  /** The mute the confirming question started ends now: the stop was accepted, the voice may guide recovery. */
  | { event: 'unmute'; data: Record<string, never> }
  | { event: 'listening'; data: { status: ListeningStatus } }
  /** Who holds the floor: the phone call, or the screen. The browser's Live voice is unmuted only by `web`. */
  | { event: 'floor'; data: { holder: 'call' | 'web' } }
  | { event: 'ledger'; data: LedgerView }
  | { event: 'ended'; data: { reason: string } };

export interface AgentTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface AgentSessionDeps {
  /** False runs the recorded-lines coach even while Live is connected (tests of the fallback coach). Default: the Live voice says everything. */
  liveVoice?: boolean;
  incidentId: string;
  /** English or Hindi for a Live session; any of the six other languages for a text session (`startText`). */
  lang: Lang;
  openai: OpenAIClient;
  store: Store;
  emit: (ev: AgentStreamEvent) => void;
  now: () => number;
  timers: AgentTimers;
  fixedLines: 'clip' | 'live';
  /** The reasoning model for Responses delegation. */
  brainModel?: string;
  /** Hard length of the Live session in ms. */
  maxMs?: number;
  /** How long the agent has to answer an utterance before the keyword coach takes it (default AGENT_TIMEOUT_MS). */
  agentTimeoutMs?: number;
  /** Opt-in debug hook (AGENT_TRACE=1): every Live event, with the server clock. Off in production. */
  trace?: (line: Record<string, unknown>) => void;
  /** One INFO line per event worth counting in production (never a transcript). */
  log?: (line: Record<string, unknown>) => void;
  /** Opt-in conversation log (AGENT_CONVERSATION_LOG=1): words and clips, one event per call. Absent in production unless switched on. */
  convo?: (line: ConvoLine) => void;
}

/** The agent coach's own stop questions: shorter than the machine's CONFIRM_* lines (which the old coach keeps using). */
export const askLine = (kind: StopKind): LineId => (kind === 'breathing' ? 'ASK_STOP_BREATHING' : 'ASK_STOP_CREW');

export const DEFAULT_BRAIN_MODEL = 'gpt-6.3-astra';

/** Lines played as clips (or read exactly), not worded by the voice. */
export const FIXED_LINES: readonly LineId[] = [
  'POSITION', 'START', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE', 'ASK_STOP_BREATHING', 'ASK_STOP_CREW', 'KEEP_GOING', 'RECOVERY', 'RESTART', 'HANDOVER', 'ALERT_PRACTICE',
];

const KNOWN_TOOLS = new Set([
  'record', 'set_language', 'report_responsive', 'report_breathing', 'start_compressions',
  'ask_stop_confirmation', 'stop_cpr', 'restart_cpr', 'fallback_intent', 'voice_guard', 'voice_claim', 'server_check',
  'floor', 'call', 'send_link', 'end_call', 'report_situation', 'mic_gate', 'coach_action', 'session_facts',
]);

/**
 * The leash page is public. A tool name the model made up could carry a caller's name or address, so
 * anything that is not one of ours becomes "unknown" before it reaches the ledger or the stream.
 */
export function safeToolName(name: string): string {
  if (KNOWN_TOOLS.has(name)) return name;
  if (/^button:(breathing|crew|not_breathing|ready|resume|reset)$/.test(name)) return name;
  if (/^event:(START|INTENT|NEWS|LANG|TIMER|READY|RESUME|RESET|unknown)$/.test(name)) return name;
  return 'unknown';
}

export const MAX_SUMMARY_CHARS = 120;

const COUNT_WORDS = [
  'one', 'two', 'three', 'four', 'एक', 'दो', 'तीन', 'चार',
  // The six other languages: a caller counting along with the pushes is not replying to a question.
  'ஒன்று', 'இரண்டு', 'மூன்று', 'நான்கு', 'ఒకటి', 'రెండు', 'మూడు', 'నాలుగు', 'ಒಂದು', 'ಎರಡು', 'ಮೂರು', 'ನಾಲ್ಕು',
  'ഒന്ന്', 'രണ്ട്', 'മൂന്ന്', 'നാല്', 'এক', 'দুই', 'তিন', 'চার', 'दोन', 'तीन', 'चार',
];

export function stepOfPhase(p: Phase): Step {
  switch (p) {
    case 'IDLE': case 'LISTEN': return 'start';
    case 'ASK_RESPONSIVE': case 'CONSCIOUS': return 'shout';
    case 'ASK_BREATHING': return 'breathing';
    case 'POSITION': return 'hands';
    case 'CPR': case 'CONFIRM_BREATHING': case 'CONFIRM_AMBULANCE': return 'push';
    case 'RECOVERY': return 'recovery';
    case 'HANDOVER': return 'handover';
  }
}

const REASON_TEXT: Record<RefusalReason, string> = {
  unknown_tool: 'not a tool the app knows',
  bad_arguments: 'the call was malformed',
  stale: 'the situation had moved on',
  wrong_phase: 'not allowed at this point',
  no_confirmation_asked: 'no confirming question had been asked',
  confirmation_kind_mismatch: 'the question was about something else',
  question_not_finished: 'the question had not finished playing',
  confirmation_expired: 'the question was too long ago',
  reply_not_from_caller: 'what was heard was the coach, not the caller',
  reply_before_question: 'the reply came before the question ended',
  verdict_not_clear_yes: 'reply unclear',
  low_confidence: 'reply not certain enough',
  reply_is_hedged: 'the reply sounded unsure',
  reply_does_not_say_it: 'the reply did not say it in words',
  confirmation_superseded: 'a newer question replaced it',
  reply_superseded: 'the caller spoke again',
  origin_not_allowed: 'not allowed from that source',
  bad_language: 'the session language is not known',
  fallback_cannot_stop: 'the keyword fallback may never stop compressions',
};

const TOOL_LABEL: Record<string, string> = {
  stop_cpr: 'stop',
  ask_stop_confirmation: 'stop question',
  start_compressions: 'start compressions',
  restart_cpr: 'restart compressions',
  report_responsive: 'responsive report',
  report_breathing: 'breathing report',
  record: 'note',
  fallback_intent: 'keyword fallback',
  voice_guard: 'voice guard',
  voice_claim: 'voice claim',
  server_check: 'server check',
  floor: 'floor holder',
  call: 'phone call',
  send_link: 'text message',
  end_call: 'end call',
  report_situation: 'situation report',
  coach_action: 'coach action',
};

const ACCEPTED_TEXT: Record<string, string> = {
  stop_cpr: 'stop accepted: the caller confirmed it',
  ask_stop_confirmation: 'confirming question asked, compressions continue',
  start_compressions: 'compressions started',
  restart_cpr: 'compressions restarted',
  record: 'noted what the caller said',
  report_responsive: 'responsiveness noted',
  report_breathing: 'breathing noted',
  fallback_intent: 'keyword fallback acted on what was heard',
  coach_action: 'coach spoke in the middle of compressions, which carry on',
};

export function summaryOf(e: Pick<LedgerEntry, 'tool' | 'accepted' | 'reason'>, fallbackIntent?: string): string {
  if (e.tool === 'fallback_intent' && e.accepted && fallbackIntent) return `keyword fallback: ${fallbackIntent}`;
  const label = TOOL_LABEL[e.tool] ?? e.tool.replace(/^event:/, '').replace(/_/g, ' ');
  if (e.accepted) return ACCEPTED_TEXT[e.tool] ?? `${label} accepted`;
  return `${label} refused: ${e.reason ? REASON_TEXT[e.reason] : 'refused'}`;
}

const BUTTON_TEXT: Record<ButtonAction, string> = {
  breathing: 'they are breathing',
  crew: 'the ambulance crew is here',
  not_breathing: 'they stopped breathing',
  ready: 'my hands are ready',
  resume: 'start CPR again',
  reset: 'start over',
  yes: 'yes (awake, or breathing normally)',
  no: 'no (no response, or not breathing or not sure)',
};

type Answer = { choice: string; confidence: number };
type StopOutcome = { accepted: boolean; reason?: RefusalReason; pointToButtons?: boolean };

export class AgentSession {
  readonly ledgerLog: LedgerView[] = [];

  private agent: AgentState;
  /** The language of the machine's lines. A call's operator may switch it (set_language). */
  private lang: Lang;
  private sb: LiveSideband | null = null;
  private started = false;
  private closed = false;
  private expectedClose = false;
  private sbUp = false;
  private sbLost = false;
  /** Set by `startText`: this session listens through text utterances, and its brain only chooses tools. */
  private textBrain: TextBrain | null = null;
  /** A text session's gate on the caller's microphone while a confirming question plays (see mic-gate.ts). */
  private gate: MicGate | null = null;
  /** The caller was heard speaking in the last seconds of a confirming question: the next words after it are not a reply. */
  private midSentence: { qEnd: number | null } | null = null;
  /** The question was already asked again once in this stop attempt (see `askAgainAfterMidSentence`). */
  private reAsked = false;
  /** True while the re-ask itself closes and reopens the confirmation (that is not the end of a stop attempt). */
  private reAsking = false;
  /** The Live session ended (limit, idle). The machine, timers and buttons carry on: buttons-only mode. */
  private liveEnded = false;
  private openaiClosed = false;
  /** Stops waiting for an open utterance to close. */
  private waiters: Array<(closed: boolean) => void> = [];
  /** Text of each confirming question by id, and the one most recently played (its tail can be heard as the caller). */
  private readonly confirmText = new Map<number, string>();
  private lastConfirm: { text: string; at: number } | null = null;
  /** Lines the server asked the voice to read exactly: never guard-checked. */
  private exactTexts: Array<{ text: string; at: number }> = [];
  private sessionId: string | null = null;
  private listening: ListeningStatus = 'on';

  private utter = new Utterances();
  private flushH: unknown = null;
  private lastUtt: { text: string; at: number; seq: number; versionAtNote: number; fromCaller: boolean; echoOfQuestion?: boolean; eventId?: string } | null = null;
  private readonly answers = new Map<string, Answer>();
  /** Decisions "situation" answers by the transcript delta they were given for. */
  private readonly situations = new Map<string, Answer>();
  /** Caller utterances whose stop has been evaluated (by the server or by the model's call): one evaluation each. */
  private readonly stopEvals = new Map<number, Promise<StopOutcome | null>>();
  /** The voice is being kept quiet around a confirming question until this time (server ms). */
  private silenceUntil = 0;
  private prevUtt: { text: string; doneAt: number } | null = null;
  /** What the caller has told us about the scene (see session-facts.ts); the voice and the reasoning model are given it. */
  private scene: SceneFacts = emptyFacts();
  private sharedScene = '';
  private asked108 = false;
  /** A call opened this incident: emergency services are on their way (the demonstration dispatch), so the web coach never asks about 108. */
  private hadCall = false;
  /** A direct /coach2 session: whether an ambulance is on the way, from the one early check (null until answered). */
  private helpOnWay: boolean | null = null;
  private ambCheckH: unknown = null;
  private ambAdviceGiven = false;
  private lastReassureAt = 0;
  private lastSwapAskAt: number | null = null;
  private aedAnswered = false;
  private flowH: unknown = null;
  private lastVoiceAt = 0;
  private lastCallerDoneAt = 0;
  /** True while the opening START is applied: the first question is then a recorded clip (Live cannot speak first). */
  private clipOpening = false;
  /** An instruction clip has played since compressions started, and when the last clip of any kind ended. */
  private instrThisCpr = false;
  private readonly askCount = new Map<string, number>();
  private guidanceGiven = false;
  /**
   * The confirming question the Live voice was asked to say. One ask is one collection of the voice's own words (never joined across asks).
   * This trusts the server's view of what the voice said and when it stopped, not proof that the caller's speaker played it.
   */
  private voiceAsk: { id: number; kind: StopKind; lang: 'en' | 'hi'; askAt: number; collecting: boolean; text: string; tries: number; quietH: unknown; giveUpH: unknown; entry: { text: string; at: number; end: number | null } } | null = null;
  /** Confirming-question ids for which the server really sent a clip: a /played for any other id is refused. */
  private readonly confirmClipSent = new Set<number>();
  /** Live is connected but has said nothing: the recorded coach paces the session until the voice speaks (and for good after two misses in a row). */
  private liveSilent = false;
  private fallbackForever = false;
  private silentMisses = 0;
  /** What this caller has told us (server-built, for the life of the session only: no learning across callers). */
  private mem: Memory = emptyMemory();
  private memRecent: string[] = [];
  private memPrev: { text: string; at: number } | null = null;
  private goalNow: string | null = null;
  /** Until when the voice may still be saying a question hint for the phase it was asked in. */
  private questionHintUntil = 0;
  private voiceFloorOpen = false;
  private voiceFloorH: unknown = null;
  /** When the server itself last started compressions: the model's own late tool calls after it are "superseded", not refused. */
  private serverStartAt: number | null = null;
  private lastClipEndAt = 0;
  private pacingH: unknown = null;
  /** A correction clip (keep going) that was held back because a confirming question was playing or its window was open. */
  private heldCorrection = false;
  /** Caller utterances before compressions: when each ended and how it was answered (for the log and the 3 s rule). */
  private utts = new Map<number, { phase: Phase; endedAt: number; chars: number; durMs: number; via?: 'live' | 'clip'; ms?: number; logged: boolean }>();
  private lastAnswerMs = 0;
  /** The latest from-caller utterances before compressions, with the verdict on each (null until ITS verdict arrives). */
  private recentUtts: Array<{ seq: number; chars: number; unclear: boolean | null }> = [];
  /** The caller said the person is awake or breathing: compressions are never started on "unclear" replies after that. */
  private awakeReported = false;
  private escalated = false;
  private lastMicClipAt = -Infinity;
  private micBad: string | null = null;
  private voiceWaitSince: number | null = null;
  /** The opening question went out as a clip before the browser's stream was open: the first stream to connect is told. */
  private openingClipPending = false;
  /** True while the opening of a session that began with compressions running is applied: its spoken lines are dropped. */
  private quiet = false;
  private silenced = false;
  /** Server stop evaluations in flight, and how many times the confirm window has been held open for one. */
  private evaluating = 0;
  /** Provider audio clock to server clock: the smallest (arrival - end_ms) seen is the offset plus the least lag. */
  private clockOffset: number | null = null;
  private clockSamples = 0;
  private stopFailures = 0;
  /** Confirmation ids the server adopted from a machine-raised question. */
  private readonly adoptedIds = new Set<number>();
  /** Server time the Live session was connected: the earliest an utterance can have started. */
  private connectedAt = 0;
  private readonly t0: number;
  private confirmHolds = 0;
  private silenceH: unknown = null;
  /** Overrides the summary of the next ledger entries (the server's own checks). */
  private summaryNote: string | undefined;
  /** The utterance the caller is in the middle of, or just finished: its sequence and start time. */
  private curUtt: { seq: number; at: number; versionAtNote: number } | null = null;
  /** The gate version each delegation was created at, and the caller sequence then. */
  private readonly delegations = new Map<string, { version: number; seq: number; tainted: boolean }>();
  /** Caller sequences whose utterance the keyword fallback took: later tool calls for them are refused. */
  private readonly fallbackSeqs = new Set<number>();
  private fallbackIntent: string | undefined;
  private limitH: unknown = null;
  private idleH: unknown = null;
  private readonly cidPrefix = randomBytes(4).toString('hex');
  /** Call ids already run, with the delegation each came from. */
  private readonly handled = new Map<string, string>();
  /** The pending "no answer in time" timer of each caller utterance, by its sequence. */
  private readonly respTimers = new Map<number, unknown>();
  private readonly fallbackArgs = new Map<number, { text: string; echo: boolean }>();

  /** Coach speech heard recently. `end` is when it finished (null while it still plays). */
  private readonly coachRecent: Array<{ text: string; at: number; end: number | null }> = [];
  private outBuf = '';
  private outPhase: Phase = 'IDLE';
  private outH: unknown = null;
  private guardUntil = 0;
  private spokenUntil = 0;

  // ----- who holds the floor (phone line). A plain web session never sets any of this.
  private floorOf: Floor = null;
  /** Counts Live attachments. Events and closes from an attachment that is not the current one are ignored. */
  private gen = 0;
  private transport: AgentTransport | null = null;
  private transportNotified = false;
  /** The Live session is a socket the call opened, not a WebRTC session: it is closed through that socket only. */
  private callSocket = false;
  /** A call's machine starts at the caller's first words, so the operator's own opening is not talked over. */
  private callStartPending = false;
  private heardTimer: unknown = null;
  private inputDeltaCount = 0;
  private readonly typeCounts = new Map<string, number>();
  private redirected = false;
  private heardAt = 0;
  private disagreedOnce = false;
  private liveReport: { kind: string; at: number } | null = null;
  private lastTranscriptVerdict: (Answer & { at: number }) | null = null;
  private redirectH: unknown = null;
  private transcriptSeen = false;
  private linkAutoAt = 0;
  /** The operator's last words (the voice's own transcript), for telling whether a bare yes answers a question about a collapse. */
  private lastOperatorWords = '';
  private lastCallLine: LineId | null = null;
  private skipLine: LineId | null = null;
  private pendingWeb: { id: string | null } | null = null;
  private pendingMuteH: unknown = null;
  private operator: OperatorHooks | null = null;
  private linkH: unknown = null;
  private linkHinted = false;
  private readonly staleNoted = new Set<number>();

  private readonly records: HandoverEvent[] = [];
  private readonly timerH = new Map<TimerId, unknown>();
  private readonly waiting = new Map<TimerId, number>();
  private clipQueue: Array<{ line: LineId; lang: Lang; confirmationId?: number }> = [];
  private clipPlaying: { line: LineId; lang: Lang; h: unknown; text: string; entry: { text: string; at: number; end: number | null }; confirmationId?: number } | null = null;

  private lastKey = '';
  private lastPhase: Phase = 'IDLE';
  private cid = 0;

  constructor(private readonly d: AgentSessionDeps) {
    this.lang = d.lang;
    this.t0 = d.now();
    this.agent = initialAgentState(initialState(d.lang));
  }

  // ---------- nothing may throw out of the session ----------

  /** A timer that can never throw: an error is swallowed, and a vanished incident ends the session. */
  private setT(fn: () => void, ms: number): unknown {
    return this.d.timers.set(() => this.guarded(fn), ms);
  }

  private guarded(fn: () => void): void {
    try {
      fn();
    } catch {
      this.checkIncident();
    }
  }

  private checkIncident(): void {
    if (!this.closed && !this.d.store.get(this.d.incidentId)) this.close('incident_gone');
  }

  /** Writes to the incident. The incident may have been purged: then the session ends instead of throwing. */
  /** One conversation event for the opt-in log. A no-op unless it was switched on; every string is masked and capped. */
  private convo(kind: string, fields: Record<string, unknown> = {}): void {
    const c = this.d.convo;
    if (!c) return;
    try {
      const clean: Record<string, unknown> = {};
      // Words (text, summary) are always masked; identifiers (a line id, a tool, a verdict) are ours and pass as they are.
      for (const [k, v] of Object.entries(fields)) clean[k] = typeof v === 'string' ? (k !== 'text' && k !== 'summary' && /^[A-Za-z_:.-]{1,40}$/.test(v) ? v : convoText(v)) : v;
      c({ t: (this.d.now() - this.t0) / 1000, phase: this.agent.coach.phase, kind, ...clean });
    } catch {
      /* logging never breaks a session */
    }
  }

  private persist(body: IncidentEventBody, at: number): void {
    try {
      this.d.store.append(this.d.incidentId, body, at, this.nextCid());
    } catch {
      this.checkIncident();
    }
  }

  private emit(ev: AgentStreamEvent): void {
    try {
      this.d.emit(ev);
    } catch {
      /* a broken listener never breaks the session */
    }
  }

  get agentState(): AgentState {
    return this.agent;
  }

  /** Live while it can still hear the caller. A session that lost its sideband is not live, so a new one may start. */
  get live(): boolean {
    return this.started && !this.closed && !this.sbLost && !this.liveEnded;
  }

  /** Closed for good (incident gone, shutdown): nothing carries on. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Has a Live session been started at least once. */
  get isStarted(): boolean {
    return this.started;
  }

  /** Clips queued and not yet sent to the browser (for tests). */
  get clipsWaiting(): number {
    return this.clipQueue.length;
  }

  /** The clip the browser is playing now, for tests and the stream. */
  get playingClip(): LineId | null {
    return this.clipPlaying?.line ?? null;
  }

  /** What a stream that (re)connects needs first. */
  snapshot(): AgentStreamEvent[] {
    const out: AgentStreamEvent[] = [this.stateEvent(), { event: 'listening', data: { status: this.live ? this.listening : 'agent_down' } }];
    // A stream that connects late must still learn who holds the floor, and that a waiting screen is to stay silent.
    if (this.floorOf) out.push({ event: 'floor', data: { holder: this.floorOf } });
    if (this.pendingWeb) out.push({ event: 'mute', data: { ms: PENDING_MUTE_MS } });
    // A text session starts its first clip before the browser's stream is open (nothing else tells the browser): the clip that
    // is playing, or waiting to be reported, is announced again to a stream that connects. A reconnect mid-clip may replay it.
    // The same holds for the web coach's opening question (its session is created before the stream opens).
    if ((this.textBrain || this.openingClipPending) && this.clipPlaying) {
      const c = this.clipPlaying;
      out.push({ event: 'play', data: { line: c.line, lang: c.lang, ...(c.confirmationId !== undefined ? { confirmationId: c.confirmationId } : {}) } });
    }
    return out;
  }

  // ---------- lifecycle ----------

  async start(sdp: string, opts: { cprRunning?: boolean; opened?: boolean } = {}): Promise<string> {
    if (this.started) throw new Error('session already started');
    this.started = true;
    try {
      return await this.connect(sdp, true, opts.cprRunning === true, opts.opened === true);
    } catch (err) {
      if (!this.closed) this.started = false;
      throw err;
    }
  }

  /**
   * Starts a session with no Live voice (Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi). The caller's words arrive through
   * `textUtterance`, already transcribed; `brain` is the reasoning model, which only chooses tools. Every spoken line is a
   * recorded clip from lines.ts. Everything else (the gate, the server's start and stop checks, the keyword fallback, the
   * timers, the ledger) is the same code a Live session runs.
   */
  startText(brain: TextBrain, opts: { cprRunning?: boolean } = {}): void {
    if (this.started) throw new Error('session already started');
    this.started = true;
    this.textBrain = brain;
    this.gate = new MicGate(this.d.now, this.d.timers, (n) => this.noteGate(n));
    this.utter = new Utterances();
    this.connectedAt = this.d.now();
    this.gen++;
    this.floorOf = 'web';
    this.persist({ kind: 'lang', lang: this.lang }, this.d.now());
    this.listening = 'on';
    this.emit({ event: 'listening', data: { status: 'on' } });
    // The phone already began the count at the Start tap and plays its own first line: no opening lines here.
    if (opts.cprRunning) this.startRunning();
    else this.applyEvent({ type: 'START', mode: 'practice', lang: this.lang, now: this.d.now() }, 'user');
    this.limitH = this.setT(() => this.endLive('time_limit'), this.d.maxMs ?? DEFAULT_MAX_MS);
    this.armIdle();
  }

  /**
   * One finished utterance from the caller, as text, from the server's own speech proxy. The sequence and the clock are the
   * server's own; nothing the browser measured is used. Returns false when this session cannot take it.
   */
  textUtterance(text: string, at: number | null, meta: Partial<UtteranceMeta> = {}): boolean {
    if (!this.textBrain || this.closed || this.liveEnded || typeof text !== 'string') return false;
    const clean = text.trim();
    if (!clean) return false;
    const now = this.d.now();
    this.convo('caller', { seq: this.agent.callerSeq + 1, text: clean, echo: false, beforeQuestion: meta.duringQuestion === true });
    // The speech path gives the server time of the audio the words came from, or null when they may not be a reply: heard while a
    // confirming question was open, or not tied to the audio clock. Null means the earliest possible moment, which can never
    // answer a question. The first words after a question that the caller began during it are not a reply either.
    // The mid-sentence flag belongs to the question that is still open: once its window has closed it is over.
    if (!isConfirmPhase(this.agent.coach.phase) || this.agent.confirmation === null) this.midSentence = null;
    let bound = at !== null && Number.isFinite(at);
    const afterMidSentence = bound && this.midSentence !== null && meta.duringQuestion !== true;
    if (afterMidSentence) bound = false;
    const start = bound ? Math.min(Math.max(at!, this.connectedAt), now) : this.connectedAt;
    this.armIdle();
    this.onUtteranceStart(start);
    this.onUtteranceDone({ text: clean.slice(0, 2000), at: start, endedAt: now });
    if (afterMidSentence) this.askAgainAfterMidSentence();
    // Speech during the question, close to its end (or straddling it), means the caller may be mid-sentence.
    else if ((meta.duringQuestion || meta.straddles) && this.lastUtt?.fromCaller) {
      const end = meta.qEnd ?? now;
      if (meta.straddles || (meta.lastWordMs !== null && meta.lastWordMs !== undefined && meta.lastWordMs >= end - MID_SENTENCE_MS)) this.midSentence = { qEnd: meta.qEnd ?? null };
    }
    return true;
  }

  /** The words after the question began during it: they were not taken as a reply, so the question is asked once more. */
  private askAgainAfterMidSentence(): void {
    this.midSentence = null;
    const conf = this.agent.confirmation;
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'mic_gate', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: 'spoke_during_question: the caller began during the question, so these words are not a reply; asking again',
    });
    if (!conf || !isConfirmPhase(this.agent.coach.phase)) return;
    // Once per stop attempt. A caller who talks across the asked-again question too is not asked forever: the open question is
    // closed (its keep-going line plays), the written "say it again, or tap a button" line is played, and the attempt is over.
    if (this.reAsked) {
      this.reAsked = false;
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'mic_gate', accepted: true,
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
        summary: 'spoke_during_question again: not asking a third time; keep going, use the button',
      });
      this.clearTimer('confirm');
      this.applyEvent({ type: 'TIMER', id: 'confirm', now: this.d.now() }, 'timer');
      this.playClip('NO_MATCH');
      return;
    }
    this.reAsked = true;
    // The gate allows a new question only from compressions (or as the one retry after a refused reply), so the open question is
    // closed the way its own timer closes it (no spoken keep-going line: the next sound is the question itself), and a fresh
    // confirmation is asked, with a new id, so the answer is judged against the new question.
    this.clearTimer('confirm');
    this.skipLine = 'KEEP_GOING';
    this.reAsking = true;
    try {
      this.applyEvent({ type: 'TIMER', id: 'confirm', now: this.d.now() }, 'timer');
    } finally {
      this.skipLine = null;
      this.reAsking = false;
    }
    this.serverTool({ tool: 'ask_stop_confirmation', kind: conf.kind });
  }

  /** A dropped period of the caller's microphone (a confirming question played), written to the ledger. */
  private noteGate(n: GateNote): void {
    const why = n.reason === 'clip_ended' ? 'question ended' : n.reason === 'clip_gave_up' ? 'clip never reported ended' : 'safety limit';
    this.pushLedger({
      at: n.endedAt, version: this.agent.version, tool: 'mic_gate', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: `confirming question open ${((n.endedAt - n.startedAt) / 1000).toFixed(1)} s (${why}): speech in it is not a reply`,
    });
  }

  /**
   * The reasoning model chooses tools for this utterance. Its calls are fed through the very path a Live delegation's calls
   * take, so the same rules apply: stale if the caller has spoken since, refused if the keyword fallback already took the turn,
   * and every call through the gate. Its own words are never spoken. A failure leaves the keyword fallback to answer.
   */
  private async thinkText(u: NonNullable<AgentSession['lastUtt']>, brain: TextBrain): Promise<void> {
    const id = `text:${this.cidPrefix}:${u.seq}`;
    this.onDelegationCreated({ delegation: { id } });
    let calls: Awaited<ReturnType<TextBrain>> = [];
    try {
      calls = await brain({ text: u.text, phase: this.agent.coach.phase, counting: this.agent.coach.beatOn, facts: this.agent.facts, lang: this.lang });
    } catch {
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'server_check', accepted: false,
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
        summary: 'reasoning model did not answer: nothing was changed, the keyword coach and the server checks carry on',
      });
      return;
    }
    if (this.closed) return;
    calls.slice(0, 3).forEach((c, i) => {
      this.onResponseEvent({
        delegation_id: id,
        event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `${id}:${i}`, name: c.name, arguments: c.arguments } },
      });
    });
  }

  /**
   * A new Live session for an incident whose Live session ended or was lost. The machine, its timers, the case
   * file and the ledger carry on unchanged: only the AI voice and listening come back.
   */
  async revive(sdp: string): Promise<string> {
    if (!this.started || this.closed || this.live) throw new Error('nothing to revive');
    return this.connect(sdp, false);
  }

  private async connect(sdp: string, first: boolean, cprRunning = false, opened = false): Promise<string> {
    let created: { id: string; sdp: string };
    created = await this.d.openai.createWebrtcSession(buildSessionConfig(this.lang, this.d.brainModel ?? DEFAULT_BRAIN_MODEL), sdp);
    // Closed while the create request was outstanding: end the session as soon as its id is known.
    if (this.closed) {
      try {
        this.d.openai.closeSession(created.id);
      } catch {
        /* it ends by itself at its own limit */
      }
      throw new Error('session closed while starting');
    }
    this.sessionId = created.id;
    this.openaiClosed = false;
    try {
      const sb = this.d.openai.attach(created.id);
      this.sb = sb;
      this.sbUp = true;
      this.sbLost = false;
      this.liveEnded = false;
      this.utter = new Utterances();
      this.respTimers.clear();
      this.clockOffset = null;
      this.clockSamples = 0;
      this.connectedAt = this.d.now();
      this.expectedClose = false;
      const gen = ++this.gen;
      this.floorOf = 'web';
      this.transport = null;
      this.callSocket = false;
      sb.onEvent((ev) => this.onLiveEvent(ev, gen));
      sb.onClose(() => this.onSidebandClose(gen));
      if (first) this.persist({ kind: 'lang', lang: this.lang }, this.d.now());
      if (this.closed) throw new Error('incident gone');
      this.listening = 'on';
      this.emit({ event: 'listening', data: { status: 'on' } });
      if (first && cprRunning) this.startRunning();
      else if (first) {
        // Live's voice only speaks when it has a turn, so it cannot open a conversation by itself. The web coach opens with
        // recorded clips: the phone plays the calm line at the Start tap (`opened`), and the first question is a clip from here.
        // The Live voice opens the conversation itself (the server gives it the goal the moment it is connected): no recorded opening.
        const clipOpening = this.d.liveVoice === false && opened && this.freeFlow() && (this.lang === 'en' || this.lang === 'hi');
        this.clipOpening = clipOpening;
        this.skipLine = opened ? 'REASSURE' : null;
        try {
          this.applyEvent({ type: 'START', mode: 'practice', lang: this.lang, now: this.d.now() }, 'user');
        } finally {
          this.openingClipPending = clipOpening && this.clipPlaying !== null;
          this.clipOpening = false;
          this.skipLine = null;
        }
        if (this.liveSpeaks()) {
          // The voice opens the conversation: if it has said nothing 2.5 s and 5 s after connecting (the browser audio may not have been
          // flowing yet when the goal arrived), it is given the goal again.
          this.setT(() => {
            if (this.closed || !this.liveSpeaks() || this.lastVoiceAt >= this.connectedAt || !PRE_CPR.includes(this.agent.coach.phase)) return;
            // Connected but silent for 6 s: the recorded opening question (the fallback coach's pacing) until the voice speaks.
            this.liveSilent = true;
            this.convo('fallback', { reason: 'Live said nothing 6 s after connecting: the recorded opening question plays' });
            this.playClip('ASK_RESPONSIVE');
          }, 6000);
          for (const wait of [2500, 5000]) {
            this.setT(() => {
              if (this.closed || !this.liveSpeaks() || this.lastVoiceAt >= this.connectedAt || !PRE_CPR.includes(this.agent.coach.phase)) return;
              this.convo('spoke', { line: 'opening', path: 'live', again: 1 });
              this.hint(this.goalHint(null, 0));
            }, wait);
          }
        }
      }
      if (this.limitH != null) this.d.timers.clear(this.limitH);
      this.limitH = this.setT(() => this.endLive('time_limit'), this.d.maxMs ?? DEFAULT_MAX_MS);
      this.armIdle();
    } catch (err) {
      // The paid session exists: end it.
      this.endOpenAI();
      if (first) this.close('start_failed');
      throw err;
    }
    return created.sdp;
  }

  /**
   * The caller tapped Start on /coach2 and the phone began the count and its first instruction at once, before this session
   * existed. The machine follows: START, then `start_compressions` through the gate, with no opening lines spoken (the
   * phone has said its own). The voice is told compressions are running.
   */
  private startRunning(): void {
    this.quiet = true;
    try {
      this.applyEvent({ type: 'START', mode: 'practice', lang: this.lang, now: this.d.now() }, 'user');
      this.serverTool({ tool: 'start_compressions' }, 'Start tapped: compressions were already running on the phone');
    } finally {
      this.quiet = false;
    }
    this.hint('Compressions are already running: the caller tapped Start and the phone is counting aloud. Do not ask whether they are responding or breathing. Say one short sentence: hands in the centre of the chest, arms straight, push hard and fast. Do not count aloud.');
  }

  /** Ends the paid OpenAI session: through our sideband if it is up, else through a fresh one. Once. */
  private endOpenAI(): void {
    if (this.openaiClosed || !this.sessionId) return;
    this.openaiClosed = true;
    let sent = false;
    if (this.sbUp && this.sb) {
      try {
        this.sb.send({ type: 'session.close' });
        sent = true;
      } catch {
        /* fall through to a fresh attach */
      }
    }
    if (!sent && !this.callSocket) {
      try {
        this.d.openai.closeSession(this.sessionId);
      } catch {
        /* the session ends by itself at its own limit */
      }
    }
    try {
      this.sb?.close();
    } catch {
      /* already gone */
    }
    this.sbUp = false;
  }

  private releaseWaiters(closed: boolean): void {
    for (const w of this.waiters.splice(0)) w(closed);
  }

  /**
   * The Live session is over (time limit, idle) but the incident goes on: the machine, its timers, the count and
   * the buttons keep working ("buttons only"). Only the AI voice and listening are gone.
   */
  private endLive(reason: string): void {
    if (this.closed || this.liveEnded) return;
    this.liveEnded = true;
    const t = this.d.timers;
    for (const h of [this.flushH, this.outH, this.limitH, this.idleH, this.flowH, ...this.respTimers.values()]) {
      if (h != null) t.clear(h);
    }
    this.flushH = this.outH = this.limitH = this.idleH = this.flowH = null;
    this.respTimers.clear();
    this.outBuf = '';
    this.clearLinkTimer();
    this.releaseWaiters(false);
    this.notifyTransport(reason);
    this.endOpenAI();
    this.setListening('agent_down', `live_ended:${reason}`);
  }

  /** Ends everything: the incident is gone, or the server is shutting down, or the session was replaced. */
  close(reason = 'closed'): void {
    if (this.closed) return;
    if (this.voiceFloorH != null) this.d.timers.clear(this.voiceFloorH);
    this.voiceFloorH = null;
    this.clearVoiceAsk();
    this.closed = true;
    this.gate?.dispose();
    this.expectedClose = true;
    const t = this.d.timers;
    for (const h of [this.flushH, this.outH, this.limitH, this.idleH, this.flowH, this.pacingH, this.clipPlaying?.h, ...this.respTimers.values(), ...this.timerH.values()]) {
      if (h != null) t.clear(h);
    }
    this.respTimers.clear();
    this.timerH.clear();
    this.waiting.clear();
    this.clearLinkTimer();
    this.clipQueue = [];
    this.clipPlaying = null;
    this.releaseWaiters(false);
    this.releasePending();
    this.endOpenAI();
    this.notifyTransport(reason);
    if (this.started) this.emit({ event: 'ended', data: { reason } });
  }

  // ---------- the phone line: a call as the incident's transport ----------

  /** The language of the machine's lines now (a call's operator may have switched it). */
  get language(): 'en' | 'hi' {
    // Only the phone line reads this, and a call is always English or Hindi.
    return this.lang === 'hi' ? 'hi' : 'en';
  }

  /** The gate the speech proxy obeys for this session's microphone (text sessions only). */
  get micGate(): MicGate | null {
    return this.gate;
  }

  /** A session with no Live voice: the caller's words arrive as text and every line is a recorded clip. */
  get isText(): boolean {
    return this.textBrain !== null;
  }

  /** A web session was prepared during a call and waits to take the floor. */
  get hasPendingWeb(): boolean {
    return this.pendingWeb?.id != null;
  }

  /** Who holds the floor now. Only that transport's caller audio, tool calls and speech count. */
  get floor(): Floor {
    return this.floorOf;
  }

  /** Fixed lines are clips in the browser, or read by the Live voice (always on a call). */
  private get fixedMode(): 'clip' | 'live' {
    if (this.textBrain) return 'clip'; // nothing speaks in a text session except recorded clips
    return this.transport ? 'live' : this.d.fixedLines;
  }

  /**
   * A call opened a Live socket for this incident. The socket itself is the Live attachment: its events are the
   * session's events, and it is closed through itself. The machine starts at the caller's first words.
   */
  startCall(sb: LiveSideband, transport: AgentTransport, opts: { sessionId: string; maxMs?: number; operator?: OperatorHooks }): void {
    if (this.started) throw new Error('session already started');
    this.started = true;
    this.hadCall = true;
    this.operator = opts.operator ?? null;
    this.callStartPending = true;
    this.persist({ kind: 'lang', lang: this.lang }, this.d.now());
    this.attachCall(sb, transport, opts);
  }

  /** The call's Live socket dropped and the call opened another: same machine, same count, same ledger. */
  reviveCall(sb: LiveSideband, opts: { sessionId: string; maxMs?: number }): void {
    if (!this.started || this.closed || this.live || this.floorOf !== 'call' || !this.transport) throw new Error('nothing to revive');
    this.attachCall(sb, this.transport, opts);
  }

  private attachCall(sb: LiveSideband, transport: AgentTransport, opts: { sessionId: string; maxMs?: number }): void {
    this.floorOf = 'call';
    this.transport = transport;
    this.transportNotified = false;
    this.callSocket = true;
    this.sessionId = opts.sessionId;
    this.openaiClosed = false;
    this.sb = sb;
    this.sbUp = true;
    this.sbLost = false;
    this.liveEnded = false;
    this.expectedClose = false;
    this.utter = new Utterances();
    this.respTimers.clear();
    const gen = ++this.gen;
    sb.onEvent((ev) => this.onLiveEvent(ev, gen));
    sb.onClose(() => this.onSidebandClose(gen));
    this.listening = 'on';
    this.emit({ event: 'listening', data: { status: 'on' } });
    if (this.limitH != null) this.d.timers.clear(this.limitH);
    this.limitH = this.setT(() => this.endLive('time_limit'), opts.maxMs ?? this.d.maxMs ?? DEFAULT_MAX_MS);
    this.armIdle();
  }

  /** A call event for the incident's ledger (never a phone number): the call ended, Live was lost, and so on. */
  noteCall(summary: string, accepted = true): void {
    this.guarded(() => {
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'call', accepted,
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary,
      });
    });
  }

  /**
   * The call ended (the caller hung up, Live was lost, the cap) while compressions are running and the screen has not
   * taken the floor: text the link again at once, and leave the incident, its count and its timers running for a web
   * join. Nothing here carries the number: the operator holds it.
   */
  callDropped(): void {
    this.guarded(() => {
      const op = this.operator;
      if (this.closed || this.floorOf !== 'call' || !op || !this.agent.coach.beatOn) return;
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'call', accepted: true,
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
        summary: 'call_dropped: compressions are running and no screen has joined',
      });
      void op.sendDropped(this.lang).then((r) =>
        this.guarded(() => {
          if (this.closed) return;
          const summary = r === 'sent' ? 'text message sent: the call dropped, tap the link to keep going'
            : r === 'limit' ? 'text message not sent: both texts for this call were used'
            : r === 'no_number' ? 'text message not sent: no Indian mobile number'
            : 'text message failed: the call dropped';
          this.pushLedger({
            at: this.d.now(), version: this.agent.version, tool: 'send_link', accepted: r === 'sent',
            ...(r === 'sent' ? {} : { reason: (r === 'limit' ? 'link_limit' : 'send_failed') as AnyRefusal }),
            phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary,
          });
        }),
      );
    });
  }

  /**
   * The call's own loudness check heard the caller speak (a turn of some length): the machine starts now, even if no
   * transcript has arrived (a call whose audio is not transcribed must not stay IDLE for ever).
   */
  callerHeard(): void {
    this.guarded(() => {
      if (this.closed || !this.callStartPending || this.heardTimer != null) return;
      this.heardAt = this.d.now();
      // A greeting or a "hello" is not an emergency: the machine waits for what the caller says. Only if the call's audio is never
      // transcribed (nothing arrives in a while) is the caller who was heard treated as one who needs the steps.
      this.heardTimer = this.setT(() => {
        this.heardTimer = null;
        // The voice has already reported the situation (it leads without transcripts): nothing to ask.
        if (this.closed || !this.callStartPending || this.transcriptSeen || this.liveReport) return;
        this.noTranscript();
      }, NO_TRANSCRIPT_START_MS);
    });
  }

  /**
   * The caller was heard (loud audio, turns) but no transcript of them ever arrived. The machine does NOT start on timers: the
   * operator asks the one direct question, and if still nothing is transcribed 15 s later it says it cannot hear, points to the
   * text link (sent now) and to 108, and the call stays IDLE (a transcript arriving later is handled as usual).
   */
  private noTranscript(): void {
    const op = this.operator;
    const tr = this.transport;
    this.convo('call', { note: 'no transcript of the caller', types: this.liveTypes() });
    this.d.log?.({ evt: 'transcript_missing', session: this.sessionId, types: this.liveTypes() });
    this.lastOperatorWords = 'Has someone collapsed?';
    this.hint('Ask only this, slowly and simply: "Has someone collapsed?" Do not give any other instruction.');
    this.setT(() => {
      // If the voice has been answering the caller since they were heard, it does hear them: it is leading, and nothing is wrong.
      if (this.closed || !this.callStartPending || this.transcriptSeen || !op || !tr || this.liveReport || this.lastVoiceAt > this.heardAt) return;
      const text = operatorLines(this.lang).cannotHear;
      this.convo('call', { note: 'still no transcript: cannot hear, pointing to the link and 108', types: this.liveTypes() });
      this.autoLink();
      this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: callHint(this.lang, text) });
      this.callSaysOwn(tr, 'NO_VOICE', this.lang, text);
    }, NO_TRANSCRIPT_GIVE_UP_MS);
  }

  /** Event type names the Live socket has sent so far, with counts (names only), for the log. */
  private liveTypes(): string {
    return [...this.typeCounts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `${t.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 48)}:${n}`).join(',');
  }

  /** How many words of the caller's transcript have arrived (the bridge asks, to tell a missing transcript from a quiet caller). */
  get transcriptWords(): number {
    return this.inputDeltaCount;
  }

  /**
   * The emergency is established on a call (the situation check, a direct yes, or no transcript at all): the machine starts, the
   * server requests the text link itself, and the log says why. Never on a greeting.
   */
  private startCallMachine(reason: string, extra: Record<string, unknown> = {}): void {
    if (this.closed || !this.callStartPending) return;
    this.callStartPending = false;
    this.skipLine = 'GREETING';
    try {
      this.applyEvent({ type: 'START', mode: 'practice', lang: this.lang, now: this.d.now() }, 'user');
    } finally {
      this.skipLine = null;
    }
    this.convo('call', { note: 'machine started', reason, ...extra });
    this.operator?.dispatchSimulated?.();
    this.autoLink();
  }

  /** The text link, requested by the server the moment the machine starts on a call (at most the two sends a call has). */
  private autoLink(): void {
    const op = this.operator;
    if (!op || this.floorOf !== 'call') return;
    this.linkAutoAt = this.d.now();
    void op.sendLink(this.lang).then((r) =>
      this.guarded(() => {
        if (this.closed) return;
        const ok = r === 'sent';
        this.pushLedger({
          at: this.d.now(), version: this.agent.version, tool: 'send_link', accepted: ok,
          ...(ok ? {} : { reason: (r === 'limit' ? 'link_limit' : 'send_failed') as AnyRefusal }),
          phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
          summary: ok ? 'text message with the link sent (the server, as soon as the emergency was established)' : r === 'no_number' ? 'text message not sent: no Indian mobile number' : 'text message failed',
        });
        if (ok) {
          this.afterLinkSent(op);
          this.dispatchLine(op, true);
        } else if (r === 'no_number') {
          this.dispatchLine(op, false);
          this.hint(`There is no way to text this phone. If it helps, say once that the address is ${op.shortAddress()}, but keep coaching by voice.`);
        } else {
          this.dispatchLine(op, false); // the text failed: the demonstration dispatch is still said, without the link
        }
      }),
    );
  }

  /**
   * The demonstration dispatch, said like a 108 operator: sending an ambulance, CPR meanwhile, the texted link, staying on the line.
   * The voice's own words in that order; the written line is read if it says nothing within 2.5 s. The ambulance is simulated.
   */
  private dispatchLine(_op: OperatorHooks, texted: boolean): void {
    const tr = this.transport;
    if (!tr || this.closed) return;
    const l = operatorLines(this.lang);
    const text = texted ? l.dispatch : l.dispatchNoText;
    this.sendLive({
      type: 'session.thinking.append',
      delegation_id: null,
      content: callHint(this.lang, `${text} Say these points briefly, in your own words, in this order.`),
    });
    this.callSaysOwn(tr, 'NO_MATCH', this.lang, text);
  }

  private afterLinkSent(op: OperatorHooks): void {
    if (this.linkHinted) return;
    this.linkHinted = true;
    this.linkH = this.setT(() => {
      this.linkH = null;
      if (!this.closed && this.floorOf === 'call' && this.live) this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: op.reminder() });
    }, op.linkTimeoutMs);
  }

  /** The call is over: end the Live voice only. The machine, its timers and the count carry on (buttons only). */
  releaseLive(reason: string): void {
    // Only the call's own Live session: after the screen took the floor this is no longer the call's to end.
    if (this.floorOf !== 'call') return;
    this.guarded(() => this.endLive(reason));
  }

  private notifyTransport(reason: string): void {
    const t = this.transport;
    if (!t || this.transportNotified) return;
    this.transportNotified = true;
    try {
      t.close(reason);
    } catch {
      /* the call side failing to close never breaks the session */
    }
  }

  /**
   * A fixed line is read to the caller by the Live voice. A confirming question read this way is NEVER marked played
   * (the phone path has no recorded clip and no browser clip-ended report), so the gate refuses every stop by voice on a
   * call: only the web side, after the handover, can stop compressions.
   */
  private callSays(t: AgentTransport, id: LineId, lang: Lang, text: string, confirmationId?: number, retry = true): void {
    if (retry) this.convo('coach_clip', { line: id, lang, text, transport: 'call' });
    const gen = this.gen;
    let p: Promise<void>;
    try {
      p = t.sayFixed(id, lang, text);
    } catch {
      return;
    }
    p.then(
      () => {
        // Deliberately nothing: on a call the confirming question is read by the Live voice, and Live speech never
        // counts as the question played. Only the recorded clip ending in the browser does (onPlayed / onClipEnded,
        // both refused while a call holds the floor), so a stop by voice on a call is refused by the gate and
        // compressions carry on until the screen takes over and its buttons or recorded question apply.
      },
      (why: unknown) => this.guarded(() => {
        const c = this.agent.confirmation;
        // A newer line cleared this one from the call: it is not asked again on top of that one.
        if (why instanceof Error && why.message === 'superseded') return;
        if (!retry || confirmationId === undefined || this.closed || this.gen !== gen || this.transport !== t) return;
        if (!c || c.id !== confirmationId || c.playedAt !== null) return;
        const wait = why instanceof Error && why.message === 'muted' ? GUARD_MUTE_MS + 200 : 500;
        this.setT(() => {
          const now = this.agent.confirmation;
          if (this.closed || this.gen !== gen || this.transport !== t || !now || now.id !== confirmationId || now.playedAt !== null) return;
          this.exactTexts.push({ text, at: this.d.now() });
          if (this.exactTexts.length > 8) this.exactTexts.shift();
          this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
          this.callSays(t, id, lang, text, confirmationId, false);
        }, wait);
      }),
    );
  }

  /** The Live voice said something the guard rejects: drop its audio, then have the caller told to keep going. */
  private muteCall(t: AgentTransport): void {
    try {
      t.mute(GUARD_MUTE_MS);
    } catch {
      /* the guard's correction below still goes out */
    }
    this.setT(() => {
      if (this.closed || this.transport !== t) return;
      const text = lineText(this.lang, 'KEEP_GOING');
      this.exactTexts.push({ text, at: this.d.now() });
      if (this.exactTexts.length > 8) this.exactTexts.shift();
      this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
    }, GUARD_MUTE_MS + 100);
  }

  /** A stale attachment spoke: its caller words and tool calls are ignored, once noted in the ledger. */
  private noteNotFloor(ev: any, gen: number): void {
    const type = ev && typeof ev === 'object' ? ev.type : null;
    if (type !== 'response.event' && type !== 'session.input_transcript.delta') return;
    if (this.staleNoted.has(gen)) return;
    this.staleNoted.add(gen);
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'floor', accepted: false, reason: 'not_floor_holder',
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: 'ignored what a connection that no longer holds the floor said',
    });
  }

  private clearLinkTimer(): void {
    if (this.linkH != null) this.d.timers.clear(this.linkH);
    this.linkH = null;
  }

  private keepWebMuted(): void {
    this.emit({ event: 'mute', data: { ms: PENDING_MUTE_MS } });
    this.pendingMuteH = this.setT(() => {
      this.pendingMuteH = null;
      if (this.pendingWeb && !this.closed) this.keepWebMuted();
    }, PENDING_MUTE_EVERY_MS);
  }

  private releasePending(): void {
    if (this.pendingMuteH != null) this.d.timers.clear(this.pendingMuteH);
    this.pendingMuteH = null;
    const p = this.pendingWeb;
    this.pendingWeb = null;
    if (p?.id) {
      try {
        this.d.openai.closeSession(p.id);
      } catch {
        /* it ends by itself at its own limit */
      }
    }
  }

  /**
   * The browser joined an incident whose call holds the floor. A Live session is created for it, but it is not
   * listened to and the browser keeps its voice silent: the call stays in charge until `takeFloorForWeb`.
   */
  async prepareWeb(sdp: string): Promise<string> {
    if (this.floorOf !== 'call' || this.closed || !this.live || this.pendingWeb) throw new Error('no call to take over from');
    const slot: { id: string | null } = { id: null };
    this.pendingWeb = slot;
    let created: { id: string; sdp: string };
    try {
      created = await this.d.openai.createWebrtcSession(buildSessionConfig(this.lang, this.d.brainModel ?? DEFAULT_BRAIN_MODEL), sdp);
    } catch (err) {
      if (this.pendingWeb === slot) this.pendingWeb = null;
      throw err;
    }
    if (this.pendingWeb !== slot || this.closed || this.floorOf !== 'call') {
      try {
        this.d.openai.closeSession(created.id);
      } catch {
        /* it ends by itself at its own limit */
      }
      throw new Error('handover cancelled while preparing');
    }
    slot.id = created.id;
    this.keepWebMuted();
    return created.sdp;
  }

  /** The browser did not become ready in time: its prepared session is closed and the call keeps the floor. */
  discardWeb(): void {
    if (!this.pendingWeb) return;
    this.releasePending();
  }

  /**
   * The web side proved it can speak and hear: it now holds the floor. The machine, the CPR clock, the count and
   * the ledger are untouched; an open confirming question is cleared, so the new voice must ask again. The call's
   * Live socket is left to the caller of this method to close (after the closing line). Throws, changing nothing
   * of the incident, if the web session cannot be listened to.
   */
  async takeFloorForWeb(): Promise<void> {
    const p = this.pendingWeb;
    if (!p?.id || this.floorOf !== 'call' || this.closed) throw new Error('nothing prepared');
    let sb: LiveSideband;
    try {
      sb = this.d.openai.attach(p.id);
    } catch (err) {
      this.discardWeb();
      throw err;
    }
    this.pendingWeb = null;
    if (this.pendingMuteH != null) this.d.timers.clear(this.pendingMuteH);
    this.pendingMuteH = null;
    const t = this.d.timers;
    for (const h of [this.flushH, this.outH, ...this.respTimers.values()]) if (h != null) t.clear(h);
    this.flushH = this.outH = null;
    this.respTimers.clear();
    this.outBuf = '';
    this.utter = new Utterances();
    this.lastUtt = null;
    this.curUtt = null;
    this.lastConfirm = null;
    this.exactTexts = [];
    this.releaseWaiters(false);
    // Not a tool call: it only removes a question a stop could have rested on. The version moves on, so any call
    // still in flight for the old attachment is stale.
    this.agent = { ...this.agent, confirmation: null, version: this.agent.version + 1 };
    const gen = ++this.gen;
    this.transport = null;
    this.operator = null;
    this.clearLinkTimer();
    this.callSocket = false;
    this.floorOf = 'web';
    this.sb = sb;
    this.sessionId = p.id;
    this.sbUp = true;
    this.sbLost = false;
    this.liveEnded = false;
    this.openaiClosed = false;
    this.expectedClose = false;
    sb.onEvent((ev) => this.onLiveEvent(ev, gen));
    sb.onClose(() => this.onSidebandClose(gen));
    if (this.limitH != null) t.clear(this.limitH);
    this.limitH = this.setT(() => this.endLive('time_limit'), this.d.maxMs ?? DEFAULT_MAX_MS);
    this.armIdle();
    this.listening = 'on';
    this.emit({ event: 'listening', data: { status: 'on' } });
    this.emit({ event: 'floor', data: { holder: 'web' } });
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'floor', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: 'the screen holds the floor now: the call hands over, the count carries on',
    });
    this.emitState();
  }

  // ---------- from the browser ----------

  onButton(action: ButtonAction): void {
    this.guarded(() => this.doButton(action));
  }

  private doButton(action: ButtonAction): void {
    if (this.closed || !this.started) return;
    const now = this.d.now();
    const ev: CoachEvent | null =
      action === 'breathing' ? { type: 'INTENT', intent: 'BREATHING', source: 'button', now }
      : action === 'crew' ? { type: 'INTENT', intent: 'AMBULANCE', source: 'button', now }
      : action === 'not_breathing' ? { type: 'INTENT', intent: 'NOT_BREATHING', source: 'button', now }
      : action === 'ready' ? { type: 'READY', now }
      : action === 'resume' ? { type: 'RESUME', now }
      : action === 'reset' ? { type: 'RESET' }
      // The two answer buttons on the question screens: the same intents as saying yes or no, and only while a question is open.
      : (action === 'yes' || action === 'no') && (this.agent.coach.phase === 'ASK_RESPONSIVE' || this.agent.coach.phase === 'ASK_BREATHING') ? { type: 'INTENT', intent: action === 'yes' ? 'YES' : 'NO', source: 'button', now }
      : null;
    if (!ev) return;
    const phaseBefore = this.agent.coach.phase;
    const versionBefore = this.agent.version;
    this.applyEvent(ev, 'user');
    // A press the machine ignored (nothing to do in this phase) is shown as refused, not as an action.
    const changed = this.agent.version !== versionBefore;
    this.pushLedger({
      at: now, version: this.agent.version, tool: `button:${action}`, accepted: changed,
      ...(changed ? {} : { reason: 'wrong_phase' as const }),
      phaseBefore, phaseAfter: this.agent.coach.phase,
      summary: changed ? `button pressed: ${BUTTON_TEXT[action]}` : `button "${BUTTON_TEXT[action]}" ignored: not allowed at this point`,
    });
  }

  /** The confirming question with this id finished playing in the browser. */
  onPlayed(confirmationId: number): void {
    this.guarded(() => {
      // While a call holds the floor, only the call's own audio can say a question was heard.
      if (this.closed || !this.started || this.floorOf === 'call') return;
      // Only a clip the server actually sent for this confirmation can have been played: any other id is refused.
      if (!this.confirmClipSent.has(confirmationId)) {
        this.convo('gate', { tool: 'played', accepted: false, reason: 'no_clip_sent', summary: 'played report refused: the server sent no clip for this confirmation' });
        return;
      }
      this.notePlayedNow(confirmationId);
    });
  }

  private notePlayedNow(confirmationId: number): void {
    const before = this.agent;
    this.agent = notePlayed(this.agent, confirmationId, this.d.now());
    const text = this.confirmText.get(confirmationId);
    if (text && this.agent !== before) this.lastConfirm = { text, at: this.d.now() };
  }

  /** The browser could not play this clip. A non-confirming clip is replaced by the Live voice saying the line; the confirming question is not (the browser falls back to the phone's own speech for it). */
  onClipFailed(line: LineId): void {
    this.guarded(() => {
      if (this.closed || !this.started || this.floorOf === 'call' || this.clipPlaying?.line !== line) return;
      const confirming = this.clipPlaying.confirmationId !== undefined;
      this.finishClip(false);
      if (!confirming && this.liveSpeaks() && (this.lang === 'en' || this.lang === 'hi')) this.speakByVoice(line, this.lang);
    });
  }

  onClipEnded(line: LineId): void {
    this.guarded(() => {
      if (this.closed || !this.started || this.floorOf === 'call') return;
      if (this.clipPlaying?.line !== line) return;
      this.finishClip(true);
    });
  }

  /** Idle: no caller words for IDLE_MS and no compressions running. Compressions keep a session alive. */
  private armIdle(): void {
    if (this.idleH != null) this.d.timers.clear(this.idleH);
    this.idleH = this.setT(() => {
      this.idleH = null;
      if (this.agent.coach.beatOn) this.armIdle();
      else this.endLive('idle');
    }, IDLE_MS);
  }

  // ---------- Live events ----------

  private onLiveEvent(ev: any, gen: number): void {
    if (this.closed) return;
    if (gen !== this.gen) {
      this.noteNotFloor(ev, gen);
      return;
    }
    if (this.liveEnded) return;
    try {
      const type = ev && typeof ev === 'object' ? ev.type : null;
      if (this.d.trace && !(typeof type === 'string' && /audio\.(append|delta)$/.test(type))) this.d.trace({ t: this.d.now(), ...(ev && typeof ev === 'object' ? ev : { ev }) });
      if (typeof type === 'string' && this.typeCounts.size < 60) this.typeCounts.set(type, (this.typeCounts.get(type) ?? 0) + 1);
      // Other names Live-style APIs use for the caller's transcript: treated as the same words.
      if (type === 'conversation.item.input_audio_transcription.delta' && typeof ev.delta === 'string') this.onInputDelta(ev);
      else if (type === 'session.input_transcript.delta') this.onInputDelta(ev);
      else if (type === 'session.output_transcript.delta') this.onOutputDelta(ev);
      else if (type === 'decision.event') this.onDecision(ev);
      else if (type === 'session.delegation.created') this.onDelegationCreated(ev);
      else if (type === 'session.closed') this.sidebandLost();
      else if (type === 'response.event') this.onResponseEvent(ev);
    } catch {
      /* a malformed event never takes the session down */
      this.checkIncident();
    }
  }

  private onSidebandClose(gen: number): void {
    if (gen !== this.gen || this.expectedClose || this.closed) return;
    this.sidebandLost();
  }

  /**
   * The Live session can no longer be watched (the sideband dropped, or OpenAI closed the session). Its voice
   * is no longer guarded, so the browser silences it; the machine, the count and the buttons carry on, and the
   * slot is freed for a new session.
   */
  private sidebandLost(): void {
    if (this.sbLost || this.closed) return;
    this.sbLost = true;
    this.sbUp = false;
    // Nothing is listening any more: no pending keyword-fallback timer may fire on an old utterance.
    for (const h of this.respTimers.values()) this.d.timers.clear(h);
    this.respTimers.clear();
    // ...and the utterance flush timer must not create a new one afterwards.
    if (this.flushH != null) this.d.timers.clear(this.flushH);
    this.flushH = null;
    this.emit({ event: 'mute', data: { ms: LOST_MUTE_MS } });
    this.setListening('agent_down', 'live_connection_lost');
    this.notifyTransport('lost');
  }

  private setListening(status: ListeningStatus, reason?: string): void {
    if (this.listening === status) return;
    this.listening = status;
    this.convo('listening', { status, ...(reason ? { reason } : {}) });
    if (status === 'agent_down') this.d.log?.({ evt: 'agent_down', session: this.sessionId, reason: reason ?? 'unknown' });
    this.emit({ event: 'listening', data: { status } });
  }

  /** The agent answered (a tool call or speech). It answers one utterance: only that one's timer is cancelled. */
  private agentResponded(seq: number | undefined): void {
    const h = seq === undefined ? undefined : this.respTimers.get(seq);
    if (h !== undefined) {
      this.d.timers.clear(h);
      this.respTimers.delete(seq!);
    }
    if (this.listening === 'agent_down' && (this.sbUp || this.textBrain)) this.setListening('on');
  }

  // ----- caller speech

  private onInputDelta(ev: any): void {
    // A blank or non-text delta is not a word: it must not move the utterance, the idle clock or the flush timer.
    if (typeof ev.delta !== 'string' || ev.delta.trim() === '') return;
    this.inputDeltaCount++;
    const arrival = this.d.now();
    const wasOpen = this.utter.pending;
    // No trustworthy start (no timestamps at all, or not calibrated yet) is the earliest possible start, so that such an
    // utterance fails "reply after the question" when in doubt, instead of being bound on "arrival minus 900 ms".
    const speechAt = this.providerSpeechAt(ev, arrival) ?? this.connectedAt;
    const finished = this.utter.push(ev.delta, arrival, typeof ev.event_id === 'string' ? ev.event_id : undefined, speechAt);
    if (finished) this.onUtteranceDone(finished);
    if (!this.utter.pending) return; // an empty delta
    this.armIdle();
    // A new utterance begins at its FIRST word, so a correction is visible to the gate at once
    // (evidence built from an earlier reply is then superseded) instead of after the silence.
    if (!wasOpen || finished) this.onUtteranceStart(speechAt);
    if (this.utter.full) {
      const cut = this.utter.flushNow();
      if (cut) this.onUtteranceDone(cut);
    }
    if (this.flushH != null) this.d.timers.clear(this.flushH);
    this.flushH = null;
    if (this.utter.pending) this.armFlush(700);
  }

  /**
   * The provider's own speech-start time (`start_ms` on its audio clock) on the server clock, once there are enough deltas to
   * know the clock offset: the smallest (arrival - end_ms) seen is the offset plus the least transcript lag. A delta that
   * arrives seconds late is then still placed where it was spoken, not "arrival minus 900 ms". Undefined until calibrated.
   */
  private providerSpeechAt(ev: any, arrival: number): number | undefined {
    if (typeof ev?.start_ms !== 'number' || typeof ev?.end_ms !== 'number' || !Number.isFinite(ev.start_ms) || !Number.isFinite(ev.end_ms)) return undefined;
    const off = arrival - ev.end_ms;
    if (this.clockOffset === null || off < this.clockOffset) this.clockOffset = off;
    this.clockSamples++;
    // Not calibrated yet: the start is unknown, so it is taken as the earliest possible (the session's own start). Such an
    // utterance then fails "reply after the question" if in doubt, instead of passing on a guess.
    if (this.clockSamples < CLOCK_SAMPLES) return this.connectedAt;
    const mapped = this.clockOffset + ev.start_ms;
    const estimate = arrival - TRANSCRIPT_LAG_MS;
    // The two disagree by more than 1.5 s: believe neither, use the earlier.
    return Math.abs(mapped - estimate) > CLOCK_DISAGREE_MS ? Math.min(mapped, estimate) : mapped;
  }

  /**
   * Close the open utterance once it has been quiet for 700 ms. A real `setTimeout(700)` can run when `Date.now()`
   * has moved only 699 ms, so a timer that finds it is not quite quiet yet looks again shortly instead of leaving
   * the utterance open until the next word (found in the first live rehearsal: a stop waited its whole 2 s for it).
   */
  private armFlush(ms: number): void {
    this.flushH = this.setT(() => {
      this.flushH = null;
      const u = this.utter.flush(this.d.now());
      if (u) this.onUtteranceDone(u);
      else if (this.utter.pending) this.armFlush(25);
    }, ms);
  }

  private recentCoach(at: number): string[] {
    const out = this.coachRecent.filter((c) => c.at >= at - ECHO_WINDOW_MS && (c.end === null || at < c.end + ECHO_END_SLACK_MS)).map((c) => c.text);
    if (this.clipPlaying) out.push(this.clipPlaying.text); // still playing: audible however long it waited
    if (this.outBuf) out.push(this.outBuf);
    return out;
  }

  /** The caller began speaking. Before anything else uses it: the version moves on, earlier replies are superseded. */
  private onUtteranceStart(at: number): void {
    // In the answer window the voice must not talk over the caller: told again to stay silent each time they begin to speak.
    if (this.silenced && isConfirmPhase(this.agent.coach.phase)) this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: SILENT_INSTRUCTION });
    this.convo('caller_audio', { state: 'start', src: 'transcript' });
    // On a call the machine does not start here: a greeting is not an emergency (see callGate).
    if (this.callStartPending) this.transcriptSeen = true;
    this.agent = noteCallerSpoke(this.agent, at);
    this.curUtt = { seq: this.agent.callerSeq, at, versionAtNote: this.agent.version };
    this.emitState();
  }

  private onUtteranceDone(u: Utterance): void {
    try {
      this.doUtteranceDone(u);
    } finally {
      this.releaseWaiters(true); // a stop that was waiting for this utterance to close can go on
    }
  }

  private doUtteranceDone(u: Utterance): void {
    this.convo('caller_audio', { state: 'stop', src: 'transcript' });
    const cur = this.curUtt;
    if (!u.text || !cur || cur.at !== u.at) return;
    // The tail of the confirming question ("say breathing normally") can be heard as the caller. Words that are
    // all in that question are the question only if the speech began while it was still playing, or in its last
    // instant. Speech that began later is the caller, whatever its words.
    const lc = this.lastConfirm;
    // The guard is wider than the slack: the transcript of a clip heard back can arrive late, so its estimated start lands
    // after the clip ended. Mostly the question's own words, starting within a second of its end, are never a reply.
    const tail = lc !== null && u.at < lc.at + QUESTION_ECHO_GUARD_MS && mostlyWithin(u.text, lc.text);
    const echo = tail || isEcho(u, this.recentCoach(u.at), COUNT_WORDS);
    // The confirming question's own words heard back are never a reply, whatever the estimated timing.
    const echoOfQuestion = this.echoesOpenQuestion(u.text);
    this.lastUtt = { text: u.text, at: u.at, seq: cur.seq, versionAtNote: cur.versionAtNote, fromCaller: !echo && !echoOfQuestion, ...(echoOfQuestion ? { echoOfQuestion: true } : {}), ...(u.lastEventId ? { eventId: u.lastEventId } : {}) };
    this.convo('caller', { seq: cur.seq, text: u.text, echo, beforeQuestion: echoOfQuestion });
    if (!echo && !echoOfQuestion) {
      this.lastCallerDoneAt = this.d.now();
      this.callUnclearHint();
    }
    this.d.trace?.({ t: this.d.now(), type: 'server.utterance', text: u.text.slice(0, 120), fromCaller: !echo && !echoOfQuestion, echo, echoOfQuestion, phase: this.agent.coach.phase });
    this.persist({ kind: 'utterance', text: u.text.slice(0, 500), lang: this.lang, source: 'voice', intent: null }, this.d.now());
    this.fallbackArgs.set(cur.seq, { text: u.text, echo });
    if (this.fallbackArgs.size > 50) this.fallbackArgs.delete(this.fallbackArgs.keys().next().value!);
    this.armFallback(cur.seq);
    if (this.lastUtt!.fromCaller && this.freeFlow()) this.noteMem(u.text);
    this.serverTurn(this.lastUtt!);
    this.prevUtt = this.lastUtt!.fromCaller ? { text: u.text, doneAt: this.d.now() } : null;
    if (this.lastUtt!.fromCaller && this.freeFlow()) {
      this.noteScene(u.text);
      this.trackUtterance(u, cur.seq);
    }
    if (this.textBrain && this.lastUtt!.fromCaller) void this.thinkText(this.lastUtt!, this.textBrain);
  }

  /** On a call, while a question is open: answer what the caller said before asking again, in different words each time. */
  private callUnclearHint(): void {
    const phase = this.agent.coach.phase;
    if (!this.transport || this.callStartPending || (phase !== 'ASK_RESPONSIVE' && phase !== 'ASK_BREATHING')) return;
    this.hint(phase === 'ASK_RESPONSIVE'
      ? 'The caller said something. First answer what they said, in one short sentence of your own. If it was not an answer, say what you are asking in simpler words, for example: "I\'m asking if they wake up when you shake them. Do they?" Never repeat your last sentence word for word.'
      : 'The caller said something. First answer what they said, in one short sentence of your own. If it was not an answer, say what you are asking in simpler words, for example: "I mean, is their chest going up and down, like normal breathing? Is it?" Gasping is not normal breathing. Never repeat your last sentence word for word.');
  }

  /**
   * True when the reply is, in substance, the confirming question's own clip heard back: it repeats at least half of the
   * question's words (or six or more words that are all the question's), after normalising case and punctuation. The
   * question's text is the line from lines.ts in the session language.
   */
  private echoesOpenQuestion(text: string): boolean {
    const conf = this.agent.confirmation;
    if (!conf || !isConfirmPhase(this.agent.coach.phase)) return false;
    const q = words(this.confirmText.get(conf.id) ?? lineText(this.lang, askLine(conf.kind)));
    const w = words(text);
    if (w.length === 0 || q.length === 0) return false;
    const qs = new Set(q);
    const inQ = w.filter((x) => qs.has(x));
    const ws = new Set(w);
    const covered = q.filter((x) => ws.has(x)).length / q.length;
    return covered >= 0.5 || (w.length >= 6 && inQ.length === w.length);
  }

  /** The keyword coach takes the turn if neither a tool call nor speech comes within the agent timeout. */
  private armFallback(seq: number): void {
    const a = this.fallbackArgs.get(seq);
    if (!a) return;
    const h = this.setT(() => {
      this.respTimers.delete(seq);
      this.onNoResponse(a.text, a.echo, seq);
    }, this.d.agentTimeoutMs ?? AGENT_TIMEOUT_MS);
    this.respTimers.set(seq, h);
  }

  /** A delegation was created for this utterance: its timeout starts again (only while its timer is still waiting). */
  private rearmFallback(seq: number): void {
    const h = this.respTimers.get(seq);
    if (h === undefined) return;
    this.d.timers.clear(h);
    this.armFallback(seq);
  }

  /** No tool call and no speech in time: the keyword coach handles this turn. The count is unaffected. */
  private onNoResponse(text: string, echo: boolean, seq: number): void {
    if (this.closed) return;
    // A text session's brain may answer an utterance with no tool at all; the keyword coach then takes only the caller's latest
    // words, never an older sentence applied to a state it has since moved on from.
    if (this.textBrain && seq !== this.agent.callerSeq) return;
    this.setListening('agent_down', 'no_agent_answer_in_time');
    if (echo) return; // never feed the fallback the coach's own voice
    const match = matchIntent(text, this.lang);
    if (!match) return;
    // A guess is never evidence for a stop (the gate's rule), and the fallback must not be a way round it: a hedged
    // sentence that would confirm breathing or the crew's arrival is not fed to the machine, only ledgered as refused.
    if (isHedged(text, this.lang) && (match.intent === 'BREATHING' || match.intent === 'AMBULANCE' || match.intent === 'ARRIVED')) {
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'fallback_intent', accepted: false, reason: 'reply_is_hedged',
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
        summary: summaryOf({ tool: 'fallback_intent', accepted: false, reason: 'reply_is_hedged' }),
      });
      return;
    }
    // The rule is enforced in the gate: `applyFallbackIntent` never stops compressions (it ledgers `fallback_cannot_stop`).
    const before = this.agent.ledger.length;
    const r = applyFallbackIntent(this.agent, match.intent, this.d.now());
    this.agent = r.state;
    this.fallbackIntent = match.intent;
    this.flushLedger(before);
    this.fallbackIntent = undefined;
    // The fallback's own tired line already asks them to switch: the swap question is not asked on top of it.
    if (match.intent === 'TIRED') this.lastSwapAskAt = this.d.now();
    // A late tool call from the agent for this same utterance is refused: the fallback already took it.
    this.fallbackSeqs.add(seq);
    this.runEffects(r.effects);
    this.afterChange();
  }

  private onDelegationCreated(ev: any): void {
    const id = ev?.delegation?.id;
    if (typeof id !== 'string' || this.delegations.has(id)) return;
    this.delegations.set(id, { version: this.agent.version, seq: this.agent.callerSeq, tainted: false });
    // The agent has taken this utterance and has a full timeout to answer: a delegation that never produces a tool call or
    // speech must still end in the keyword fallback.
    this.rearmFallback(this.agent.callerSeq);
    if (this.delegations.size > MAX_DELEGATIONS) this.delegations.delete(this.delegations.keys().next().value!);
  }

  private onDecision(ev: any): void {
    const answers = ev?.event?.decision?.answers;
    const id = typeof ev?.source_event_id === 'string' ? ev.source_event_id : null;
    if (!id || !Array.isArray(answers)) return;
    for (const a of answers) {
      if (!a || typeof a.choice !== 'string' || typeof a.confidence !== 'number') continue;
      if (a.name === 'reply') {
        this.answers.set(id, { choice: a.choice, confidence: a.confidence });
        if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value!);
      } else if (a.name === 'situation') {
        this.situations.set(id, { choice: a.choice, confidence: a.confidence });
        if (this.situations.size > 200) this.situations.delete(this.situations.keys().next().value!);
      }
    }
  }

  // ----- the voice's own speech (guard)

  /** The voice's floor in the conversation log: starts with its first words, ends 1.5 s after its last (estimated: no audio event exists). */
  private voiceFloor(): void {
    if (!this.voiceFloorOpen) {
      this.voiceFloorOpen = true;
      this.convo('floor', { who: 'voice', state: 'start' });
    }
    if (this.voiceFloorH != null) this.d.timers.clear(this.voiceFloorH);
    this.voiceFloorH = this.setT(() => {
      this.voiceFloorH = null;
      this.voiceFloorOpen = false;
      this.convo('floor', { who: 'voice', state: 'end', est: 1 });
    }, 1500);
  }

  private onOutputDelta(ev: any): void {
    if (typeof ev.delta !== 'string') return;
    void this.providerSpeechAt(ev, this.d.now()); // the voice's own deltas calibrate the same clock
    this.agentResponded(this.lastUtt?.seq);
    const gapBefore = this.d.now() - this.lastVoiceAt;
    this.lastVoiceAt = this.d.now();
    this.collectVoiceAsk(ev.delta, gapBefore);
    this.silentMisses = 0;
    if (this.liveSilent) {
      this.liveSilent = false;
      this.convo('fallback', { reason: 'the voice spoke: Live says the lines again' });
    }
    this.voiceFloor();
    this.markReplied('live');
    if (!this.outBuf) this.outPhase = this.agent.coach.phase;
    this.outBuf += ev.delta;
    const parts = this.outBuf.split(/(?<=[.!?।])\s+/);
    const rest = /[.!?।]\s*$/.test(this.outBuf) ? '' : (parts.pop() ?? '');
    this.outBuf = rest;
    for (const sentence of parts) this.checkSentence(sentence, this.outPhase);
    if (this.outBuf.length >= MAX_SENTENCE_CHARS) {
      // No punctuation for a long stretch: finish and check what there is, so the buffer stays small.
      const long = this.outBuf;
      this.outBuf = '';
      this.checkSentence(long, this.outPhase);
    }
    // Every delta: the sentence so far is checked too, so "you can stop" trips as its words arrive.
    // Limit: audio already sent cannot be retracted. The mute plus KEEP_GOING is a correction, not a guarantee.
    if (this.outBuf) this.guard(this.outBuf, this.outPhase);
    if (this.outH != null) this.d.timers.clear(this.outH);
    this.outH = null;
    if (this.outBuf) {
      this.outH = this.setT(() => {
        this.outH = null;
        const s = this.outBuf;
        this.outBuf = '';
        if (s.trim()) this.checkSentence(s, this.outPhase);
      }, SENTENCE_QUIET_MS);
    }
  }

  private checkSentence(sentence: string, phase: Phase): void {
    const text = sentence.trim();
    if (!text) return;
    this.coachRecent.push({ text, at: this.d.now(), end: this.d.now() });
    if (this.coachRecent.length > 20) this.coachRecent.shift();
    this.convo('coach_voice', { text });
    this.lastOperatorWords = text;
    this.claims(text);
    this.guard(text, phase);
  }

  /** True when `text` is part of a line the server asked the voice to read exactly in the last minute. */
  private readExactly(text: string): boolean {
    const w = ` ${words(text).join(' ')} `;
    if (w.trim() === '') return false;
    const now = this.d.now();
    return this.exactTexts.some((e) => now - e.at < 60_000 && ` ${words(e.text).join(' ')} `.includes(w));
  }

  /** Only ledgers a promise the voice must not make (help coming, "he will be fine"); never mutes. */
  private claims(text: string): void {
    if (this.readExactly(text)) return;
    const hit = guardClaims(text, this.lang);
    if (!hit) return;
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'voice_claim', accepted: false,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: `voice made an unsupported claim: "${hit}"`,
    });
  }

  private guard(text: string, phase: Phase): void {
    // Real Live sends a whitespace-only delta ahead of a sentence's first word. Nothing was said yet, so there is
    // nothing to check (the gate's own guardSpeech fails closed on blank text, which muted the voice for no reason).
    if (text.trim() === '') return;
    if (this.readExactly(text)) return; // the server chose these words
    const v = guardSpeech(text.trim(), this.lang, phase);
    // False comfort ("don't worry", "he will be fine") is muted and corrected in every phase, the opening included.
    const comfort = v.ok ? guardComfort(text, this.lang) : null;
    if (v.ok && !comfort) return;
    const now = this.d.now();
    if (now < this.guardUntil) return; // already corrected this stretch of speech
    this.guardUntil = now + GUARD_MUTE_MS;
    this.outBuf = '';
    this.emit({ event: 'mute', data: { ms: GUARD_MUTE_MS } });
    if (this.transport) this.muteCall(this.transport);
    else if (guardedPhase(phase)) {
      // Nothing interrupts a confirming question except a button: while one is playing or its window is open the correction only
      // mutes; its clip is held until the window closes (and dropped if a stop was accepted).
      if (isConfirmPhase(this.agent.coach.phase) || this.clipPlaying?.confirmationId !== undefined) this.heldCorrection = true;
      else this.emit({ event: 'play', data: { line: 'KEEP_GOING', lang: this.lang } });
    }
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: STOP_NOW_INSTRUCTION });
    this.pushLedger({
      at: now, version: this.agent.version, tool: 'voice_guard', accepted: false,
      phaseBefore: phase, phaseAfter: this.agent.coach.phase,
      summary: comfort
        ? `voice said "${comfort}", which promises or comforts falsely: muted it${guardedPhase(phase) ? ' and told the caller to keep pushing' : ''}`
        : `voice said "${v.hit ?? 'something to stop'}" while compressions run: muted it and told the caller to keep pushing`,
    });
  }

  // ----- backend tool calls

  private onResponseEvent(ev: any): void {
    const inner = ev?.event;
    if (inner?.type !== 'response.output_item.done') return;
    const item = inner.item;
    if (!item || item.type !== 'function_call' || typeof item.call_id !== 'string' || typeof item.name !== 'string') return;
    if (this.handled.has(item.call_id)) return;
    const delegation = typeof ev.delegation_id === 'string' ? ev.delegation_id : 'none';
    this.handled.set(item.call_id, delegation);
    if (this.handled.size > MAX_HANDLED_CALLS) {
      // Bounded, but fail closed: an id we forgot could be replayed, so its delegation takes no more new calls.
      const [oldId, oldDeleg] = this.handled.entries().next().value!;
      this.handled.delete(oldId);
      const dd = this.delegations.get(oldDeleg);
      if (dd) dd.tainted = true;
    }
    this.agentResponded(this.delegations.get(delegation)?.seq);
    this.onToolCall(item.call_id, item.name, typeof item.arguments === 'string' ? item.arguments : '', delegation).catch(() => {});
  }

  private async onToolCall(callId: string, name: string, rawArgs: string, delegationId: string): Promise<void> {
    // The attachment this call came from: if the floor has moved when its result is ready, the result is dropped.
    const gen = this.gen;
    // The version this call was generated for: that of its own delegation, not whatever is current now.
    const d = this.delegations.get(delegationId);
    // An unknown or forgotten delegation cannot be checked: refused as stale (fail closed).
    if (!d || d.tainted) {
      this.refuseHere(callId, name, 'stale', this.serverStartAt !== null && this.d.now() - this.serverStartAt <= 8_000 ? `${TOOL_LABEL[safeToolName(name)] ?? 'tool call'} superseded by server start (the model's own late call)` : `${TOOL_LABEL[safeToolName(name)] ?? 'tool call'} refused: the situation had moved on`, gen);
      return;
    }
    if (this.fallbackSeqs.has(d.seq)) {
      this.refuseHere(callId, name, 'handled_by_fallback', `${TOOL_LABEL[safeToolName(name)] ?? 'tool call'} refused: the keyword fallback already handled what the caller said`, gen);
      return;
    }
    let version = d.version;
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawArgs || '{}');
      if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
    } catch {
      args = {};
    }
    // Read-only: what the app knows about the scene. Not an action, so it does not go through the gate.
    if (name === 'session_facts') {
      this.replyToModel(callId, { ok: true, ...this.sceneReport() }, gen);
      return;
    }
    // The Live voice's own read of the call before compressions: what the caller's words describe, as it heard them.
    if (name === 'report_situation') {
      this.reportSituation(callId, args, gen);
      return;
    }
    // The operator's own tools are not the gate's: they send a text or end the call, and never touch the machine.
    if (name === 'send_link' || name === 'end_call') {
      await this.operatorTool(callId, name, args, gen);
      return;
    }
    // Only the declared fields are passed on, so nothing else the model wrote reaches the gate.
    let call: unknown;
    switch (name) {
      case 'record':
        if (this.agent.facts.length >= MAX_FACTS) {
          this.refuseHere(callId, name, 'bad_arguments', 'note refused: the case file is full', gen);
          return;
        }
        call = { tool: name, fact: args.fact };
        break;
      case 'set_language':
        // Only the two languages the session speaks: the machine, the lines and the voice guard stay in step.
        if (args.lang !== 'en' && args.lang !== 'hi') {
          this.refuseHere(callId, name, 'bad_arguments', 'language change refused: only English and Hindi', gen);
          return;
        }
        call = { tool: name, lang: args.lang };
        break;
      case 'report_responsive': call = { tool: name, answer: args.answer }; break;
      case 'report_breathing': call = { tool: name, answer: args.answer }; break;
      case 'ask_stop_confirmation':
        // The server already asked (and a voice ask is the server's alone): the model's own call is superseded, not asked again.
        if (this.freeFlow() && (this.voiceAsk !== null || this.agent.confirmation !== null)) {
          this.refuseHere(callId, name, 'stale', 'stop question superseded by the server\'s own ask', gen);
          return;
        }
        call = { tool: name, kind: args.kind };
        break;
      case 'coach_action': {
        const blocked = this.freeFlow() ? this.actionBlocked(args.action) : 'not_in_this_session';
        if (blocked) {
          this.replyToModel(callId, { ok: false, reason: blocked }, gen);
          return;
        }
        call = { tool: name, action: args.action };
        break;
      }
      case 'start_compressions': case 'restart_cpr': call = { tool: name }; break;
      case 'stop_cpr': {
        const stop = await this.stopCall(args.kind, d);
        // A stop may only rest on a COMPLETED reply that is still the latest thing the caller said.
        if (stop === null) {
          this.refuseHere(callId, name, 'caller_still_speaking', 'stop refused: the caller is still speaking', gen);
          return;
        }
        // The server is evaluating (or has evaluated) this very reply: the model gets that outcome, nothing is run twice.
        if ('prior' in stop) {
          const out = await stop.prior;
          if (out === null) return;
          const reply: Record<string, unknown> = out.accepted ? { ok: true } : { ok: false, reason: out.reason };
          if (out.pointToButtons) reply.use_buttons = true;
          this.replyToModel(callId, reply);
          return;
        }
        call = stop.call;
        version = stop.version;
        break;
      }
      default: call = { tool: name };
    }
    const before = this.agent.ledger.length;
    const r = applyTool(this.agent, call as ToolCall, { now: this.d.now(), version });
    this.agent = r.state;
    this.flushLedger(before);
    if (name === 'set_language' && r.outcome.accepted && (args.lang === 'en' || args.lang === 'hi')) this.lang = args.lang;
    const asked = name === 'ask_stop_confirmation' && r.outcome.accepted ? this.agent.confirmation?.id : undefined;
    this.runEffects(r.effects, asked);
    if (name === 'coach_action' && r.outcome.accepted) this.speakAction(args.action as 'ask_swap' | 'ask_108' | 'aed_here');
    this.afterChange();
    const out: Record<string, unknown> = r.outcome.accepted ? { ok: true } : { ok: false, reason: r.outcome.reason };
    if (r.outcome.pointToButtons) out.use_buttons = true;
    this.replyToModel(callId, out, gen);
    // The model has now been told an accepted outcome, so this delegation's next call is computed against this state.
    if (r.outcome.accepted) d.version = this.agent.version;
  }

  /** `send_link` and `end_call`: only a call has them. */
  private async operatorTool(callId: string, name: 'send_link' | 'end_call', args: Record<string, unknown>, gen: number): Promise<void> {
    const op = this.operator;
    const tr = this.transport;
    if (!op || !tr || this.floorOf !== 'call') {
      this.refuseHere(callId, name, 'origin_not_allowed', `${TOOL_LABEL[name]} refused: only the phone call can do that`, gen);
      return;
    }
    const entry = (accepted: boolean, summary: string, reason?: AnyRefusal) =>
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: name, accepted, ...(reason ? { reason } : {}),
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary,
      });
    if (name === 'send_link') {
      // The server texts the link itself the moment the emergency is established: the model asking for it again right after
      // is the same message, not a resend (a resend is for a caller who says it did not arrive).
      if (this.linkAutoAt > 0 && this.d.now() - this.linkAutoAt < 45_000) {
        this.replyToModel(callId, { ok: true, already_sent: true }, gen);
        return;
      }
      const r = await op.sendLink(this.lang);
      if (this.closed) return;
      if (gen !== this.gen) {
        // The floor moved while the text was being sent: the result belongs to a connection that is no longer heard.
        this.noteNotFloor({ type: 'response.event' }, gen);
        return;
      }
      if (r === 'limit') {
        entry(false, 'text message refused: already sent and sent again', 'link_limit');
        this.replyToModel(callId, { ok: false, reason: 'link_limit' }, gen);
        return;
      }
      if (r === 'no_number') {
        entry(false, 'text message not sent: no Indian mobile number, read out the address', 'send_failed');
        this.replyToModel(callId, { ok: false, reason: 'no_sms_number', read_out_address: op.shortAddress(), keep_coaching_by_voice: true }, gen);
        return;
      }
      if (r === 'failed') {
        entry(false, 'text message failed: keep coaching by voice', 'send_failed');
        this.replyToModel(callId, { ok: false, reason: 'send_failed', keep_coaching_by_voice: true }, gen);
        return;
      }
      entry(true, 'text message with the link sent');
      this.afterLinkSent(op);
      this.replyToModel(callId, { ok: true }, gen);
      return;
    }
    const reason = args.reason;
    // After the server's own redirect the server decides when the call ends (one more exchange first).
    if (this.redirected) {
      this.replyToModel(callId, { ok: false, reason: 'wrong_phase', note: 'the app ends the call itself' }, gen);
      return;
    }
    if (reason !== 'not_emergency' && reason !== 'other_emergency') {
      this.refuseHere(callId, name, 'bad_arguments', 'end call refused: the call was malformed', gen);
      return;
    }
    // Once compressions have started the call is the coach: it is never ended by the model.
    if (this.agent.coach.cprStartedAt != null) {
      this.refuseHere(callId, name, 'wrong_phase', 'end call refused: compressions have started', gen);
      return;
    }
    entry(true, reason === 'not_emergency' ? 'call ended: not an emergency' : 'call ended: another emergency, told to call 108');
    // No response.create: the closing line is the last thing the caller hears.
    this.sendLive({ type: 'response.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ ok: true }) } });
    const text = op.closingLine(reason, this.lang);
    if (tr.closeWithLine) void tr.closeWithLine(text, 12_000, 'operator_ended').catch(() => {});
    else this.notifyTransport('operator_ended');
  }

  private replyToModel(callId: string, out: Record<string, unknown>, gen = this.gen): void {
    if (gen !== this.gen) {
      this.noteNotFloor({ type: 'response.event' }, gen);
      return;
    }
    this.sendLive({ type: 'response.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(out) } });
    this.sendLive({ type: 'response.create' });
  }

  /** A refusal the session itself makes (the gate is not asked): written to the ledger and told to the model. */
  private refuseHere(callId: string, tool: string, reason: AnyRefusal, summary: string, gen = this.gen): void {
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool, accepted: false, reason,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary,
    });
    this.replyToModel(callId, { ok: false, reason }, gen);
  }

  /** True while the caller is mid-utterance, or began a new one after the last completed utterance. */
  private callerSpeaking(): boolean {
    return this.utter.pending || (this.lastUtt !== null && this.lastUtt.seq !== this.agent.callerSeq);
  }

  /** Resolves true when the open utterance closes, false after `ms` (or when the session ends). */
  private waitForUtteranceClose(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let h: unknown = null;
      const done = (closed: boolean) => {
        if (h != null) this.d.timers.clear(h);
        resolve(closed);
      };
      this.waiters.push(done);
      h = this.setT(() => {
        const i = this.waiters.indexOf(done);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(false);
      }, ms);
    });
  }

  /**
   * `stop_cpr` with evidence the server built. A stop that arrives while the caller's reply is still open waits
   * for it to close (at most STOP_WAIT_MS) and is built from that reply. `null` when the caller is still talking
   * after that, or a NEW utterance began after the one that was open.
   */
  private async stopCall(kind: unknown, d: { version: number; seq: number }): Promise<{ call: unknown; version: number } | { prior: Promise<StopOutcome | null> } | null> {
    if (this.utter.pending) {
      const openSeq = this.agent.callerSeq;
      const closed = await this.waitForUtteranceClose(STOP_WAIT_MS);
      if (!closed || this.agent.callerSeq !== openSeq || this.utter.pending) return null;
    } else if (this.callerSpeaking()) {
      return null;
    }
    const u = this.lastUtt;
    const now = this.d.now();
    // One evaluation per utterance: the server may already hold it (or the model's own earlier call does).
    if (u) {
      const prior = this.stopEvals.get(u.seq);
      if (prior) {
        const out = await prior;
        // The caller began correcting while the server's evaluation was out: nothing is applied on the old reply.
        if (this.callerSpeaking()) return null;
        return { prior: Promise.resolve(out) };
      }
      this.stopEvals.set(u.seq, Promise.resolve(null)); // claimed by the model's call
    }
    if (!u || (kind !== 'breathing' && kind !== 'crew')) {
      return { call: { tool: 'stop_cpr', kind, reply: { text: '', at: now, seq: 0, fromCaller: false, verdict: 'unclear', confidence: 0 } }, version: d.version };
    }
    // The delegation may have been raised just before the reply's first word arrived (a slow transcript). If the
    // reply is the only utterance since, and nothing else changed, the version after it was noted is the right one.
    const version = u.seq === d.seq + 1 && u.versionAtNote === d.version + 1 ? u.versionAtNote : d.version;
    let verdict: 'clear_yes' | 'clear_no' | 'unclear' = 'unclear';
    let confidence = 0;
    const a = u.eventId ? this.answers.get(u.eventId) : undefined;
    if (a) {
      ({ verdict, confidence } = toVerdict(a));
    } else {
      try {
        const asked = this.agent.confirmation ? (this.confirmText.get(this.agent.confirmation.id) ?? lineText(this.lang, askLine(kind as StopKind))) : lineText(this.lang, askLine(kind as StopKind));
        const res = await this.decideWithin(
          [{ role: 'assistant', content: asked }, { role: 'user', content: u.text }],
          [replyQuestion()],
        );
        const got = res.find((x) => x.name === 'reply');
        if (got) ({ verdict, confidence } = toVerdict(got));
      } catch {
        /* Decisions down: the stop is refused, compressions continue */
      }
      // The caller may have started correcting while Decisions was thinking: nothing is applied on the old reply.
      if (this.callerSpeaking()) return null;
    }
    this.convo('verdict', { seq: u.seq, question: 'reply', kind, choice: verdict, confidence });
    return { call: { tool: 'stop_cpr', kind, reply: { text: u.text.slice(0, 500), at: u.at, seq: u.seq, fromCaller: u.fromCaller, verdict, confidence } }, version };
  }

  // ---------- the server's own checks: starting and stopping ----------

  /** Read the caller's words into the session memory, and log a `memory` line whenever something is added or the read of the caller changes. */
  private noteMem(text: string): void {
    const before = this.mem;
    // A sentence arrives in pieces ("he's not" / "responding" / "breathing"): the piece is read together with the one before it
    // when that was said a moment ago.
    const now = this.d.now();
    const prev = this.memPrev && now - this.memPrev.at <= 6000 ? `${this.memPrev.text} ${text}` : text;
    this.mem = noteMemory(before, prev, this.memRecent);
    this.memPrev = { text, at: now };
    this.memRecent.push(text);
    if (this.memRecent.length > 4) this.memRecent.shift();
    const d = memoryDiff(before, this.mem);
    if (Object.keys(d).length) this.convo('memory', d);
  }

  /** What the agent is trying to find out now, from the phase. */
  private goalFor(phase: Phase): string | null {
    if (phase === 'ASK_RESPONSIVE') return 'find out whether the person responds';
    if (phase === 'ASK_BREATHING') return 'find out whether the person is breathing normally';
    return null;
  }

  private noteGoal(): void {
    const g = this.goalFor(this.agent.coach.phase);
    if (g !== this.goalNow) {
      this.goalNow = g;
      if (g) this.convo('goal', { goal: g });
    }
  }

  /**
   * Instead of a line to recite, the agent is given the GOAL, what is KNOWN and not yet known, what the caller just said and what
   * was already asked, and chooses its own words. The gate, the server-driven start and stop and the confirming question are not
   * touched: the agent still cannot start or stop compressions.
   */
  private goalHint(justSaid: string | null, asked: number): string {
    const goal = this.goalFor(this.agent.coach.phase) ?? 'help them';
    const { known, unknown } = describeMemory(this.mem, { alone: this.scene.secondPerson === null ? null : this.scene.secondPerson === false, called108: this.scene.called108 });
    return [
      `Goal: ${goal}.`,
      `Known: ${known.length ? known.join('; ') : 'nothing yet'}.`,
      `Not yet known: ${unknown.join('; ')}.`,
      justSaid ? `The caller just said: "${justSaid.slice(0, 160)}".` : '',
      asked > 0 ? `You have already asked about this ${asked} time(s) without a clear answer: ask it a different, simpler way, or offer the two answers (for example "Is his chest moving, yes or no?").` : '',
      'Rules: first answer or acknowledge what the caller just said, in a few words. Never ask for anything they have already told you. One short question at a time, then stop and listen. If they sound panicked, slow down and give one tiny action. If they sound trained, skip the basics and confirm. Follow the language they use. Do not count aloud and do not say a script.',
    ].filter(Boolean).join(' ');
  }

  /** The caller already told us what an opening question asks: the existing gate tools move the machine on (no new tool, no core change). */
  private skipAnswered(): void {
    if (!this.freeFlow() || this.transport) return;
    if (this.agent.coach.phase === 'ASK_RESPONSIVE' && this.mem.responsive === 'no') {
      this.serverTool({ tool: 'report_responsive', answer: 'no' }, 'server skip: the caller already said the person does not respond');
    }
    if (this.agent.coach.phase === 'ASK_BREATHING' && this.mem.breathing === 'not') {
      this.serverTool({ tool: 'report_breathing', answer: 'not_normal' }, 'server skip: the caller already said the person is not breathing');
    }
  }

  /** A completed caller utterance: the two moments that must be reliable are decided here, not by the backend model. */
  private serverTurn(u: NonNullable<AgentSession['lastUtt']>): void {
    if (this.closed) return;
    if (u.echoOfQuestion && isConfirmPhase(this.agent.coach.phase)) {
      this.pushLedger({
        at: this.d.now(), version: this.agent.version, tool: 'stop_cpr', accepted: false, reason: 'reply_not_from_caller',
        phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
        summary: 'stop refused: echo_of_question (the reply is the confirming question heard back; the question is still unanswered)',
      });
      return;
    }
    if (!u.fromCaller) return;
    const phase = this.agent.coach.phase;
    if (this.callStartPending) {
      void this.callGate(u).catch((e) => this.serverFailed('start', e));
      return;
    }
    // The breathing guidance is given only when the caller says they are not sure, or describes gasping or snoring: never recited.
    if (this.freeFlow() && phase === 'ASK_BREATHING' && !this.guidanceGiven && NOT_SURE_RE.test(u.text)) {
      this.guidanceGiven = true;
      this.hint('Say in one short sentence: gasping or snoring is not normal breathing. If they are not sure, that is fine: say not sure.');
    }
    if (PRE_CPR.includes(phase)) this.skipAnswered();
    const phaseNow = this.agent.coach.phase;
    if (isConfirmPhase(phase)) {
      // An agent-asked question is the server's to answer (even when it ignores this utterance, e.g. one that began before the
      // question finished): the keyword fallback never gets to turn it into a stop.
      if (this.agent.confirmation !== null) {
        const h = this.respTimers.get(u.seq);
        if (h !== undefined) {
          this.d.timers.clear(h);
          this.respTimers.delete(u.seq);
        }
      }
      void this.serverStop(u).catch((e) => this.serverFailed('stop', e));
    } else if (PRE_CPR.includes(phaseNow)) void this.serverStart(u).catch((e) => this.serverFailed('start', e));
    else if (phase === 'CPR') this.serverAsk(u);
  }

  /**
   * Compressions are running and the caller says breathing or the crew: the server asks the confirming question itself,
   * at once, instead of waiting for the backend model (about 3 s in the rehearsals). Only the question: the stop still needs
   * the played question, a clear yes that names the thing, and everything else the gate asks for.
   */
  private serverAsk(u: NonNullable<AgentSession['lastUtt']>): void {
    if (this.transport) return; // on a phone call a voice stop cannot count as played: the screen's question and buttons apply
    const prev = this.prevUtt;
    const joined = prev && this.d.now() - prev.doneAt <= ASK_JOIN_MS ? `${prev.text} ${u.text}` : null;
    const heard = matchIntent(u.text, this.lang) ? u.text : joined && matchIntent(joined, this.lang) ? joined : u.text;
    // A sign of life (coughing, moving, eyes opening, "breathing I think") raises the confirming question at once, even when
    // the caller is unsure: only the question is raised, and the stop still needs a clear answer after it.
    const sign = signOfLife(u.text);
    const hedged = isHedged(heard, this.lang) || (joined !== null && isHedged(joined, this.lang));
    if (hedged && !sign) return;
    const intent = hedged ? undefined : matchIntent(heard, this.lang)?.intent;
    const kind: StopKind | null = intent === 'BREATHING' ? 'breathing' : intent === 'AMBULANCE' ? 'crew' : sign ? 'breathing' : null;
    if (!kind) return;
    const out = this.serverTool({ tool: 'ask_stop_confirmation', kind }, 'server check: the caller said ' + (kind === 'breathing' ? (sign && !intent ? 'there is a sign of life' : 'they are breathing') : 'the crew is here') + ', confirming question asked, compressions continue');
    if (!out.accepted) return;
    // The server has this utterance: the keyword fallback must not also act on it.
    const h = this.respTimers.get(u.seq);
    if (h !== undefined) {
      this.d.timers.clear(h);
      this.respTimers.delete(u.seq);
    }
  }

  // ---------- every caller utterance before compressions gets a spoken reply ----------

  private logUtt(seq: number, via: 'live' | 'clip' | 'none'): void {
    const r = this.utts.get(seq);
    if (!r || r.logged) return;
    r.logged = true;
    this.d.log?.({ evt: 'caller_utterance', session: this.sessionId, phase: r.phase, seq, durMs: r.durMs, chars: r.chars, reply: via, replyMs: via === 'none' ? null : (r.ms ?? null) });
    if (this.utts.size > 40) this.utts.delete(this.utts.keys().next().value!);
  }

  /** The voice (or a clip) has started speaking: every utterance still waiting for a reply was answered by it. */
  private markReplied(via: 'live' | 'clip'): void {
    const now = this.d.now();
    for (const [seq, r] of this.utts) {
      if (r.via || now < r.endedAt) continue;
      r.via = via;
      r.ms = now - r.endedAt;
      this.logUtt(seq, via);
    }
  }

  private trackUtterance(u: Utterance, seq: number): void {
    const now = this.d.now();
    const phase = this.agent.coach.phase;
    this.utts.set(seq, { phase, endedAt: now, chars: u.text.length, durMs: Math.max(0, u.endedAt - u.at), logged: false });
    this.recentUtts.push({ seq, chars: u.text.trim().length, unclear: null });
    if (this.recentUtts.length > 6) this.recentUtts.shift();
    this.setT(() => this.logUtt(seq, this.utts.get(seq)?.via ?? 'none'), 8000);
    const heardAt = now;
    this.setT(() => {
      if (this.closed || !this.liveSpeaks() || !PRE_CPR.includes(this.agent.coach.phase)) return;
      if (this.lastVoiceAt >= heardAt) this.silentMisses = 0;
      else if (++this.silentMisses >= 2) {
        // Live produced no audio 4 s after two caller sentences in a row: the fallback coach for the rest of the session.
        this.fallbackForever = true;
        this.convo('fallback', { reason: 'no Live audio 4 s after two caller sentences in a row: recorded coach for the rest of the session' });
        this.playClip(this.agent.coach.phase === 'ASK_BREATHING' ? 'ASK_BREATHING' : 'ASK_RESPONSIVE');
      }
    }, 4000);
    if (phase !== 'LISTEN' && phase !== 'ASK_RESPONSIVE' && phase !== 'ASK_BREATHING') return;
    // The caller has the floor: a timer-driven re-ask starts counting again after this, so it cannot talk over the reply.
    if (this.timerH.has('answer') || this.waiting.has('answer')) this.startTimer('answer', this.lastAnswerMs || 8000, true);
    // Live answers first, in its own words, and steers back to the question.
    this.hint(this.goalHint(u.text, this.askCount.get(phase === 'ASK_BREATHING' ? 'ASK_BREATHING' : 'ASK_RESPONSIVE') ?? 0));
    this.setT(() => this.checkReplied(seq, phase), REPLY_WITHIN_MS);
  }

  /** An utterance's OWN verdict arrived (keyed by its seq, so an older one never overwrites a newer one). */
  private noteVerdict(seq: number, choice: string): void {
    const e = this.recentUtts.find((x) => x.seq === seq);
    if (choice === 'responsive_or_breathing') this.awakeReported = true;
    if (!e) return;
    // Only "someone is down but the details are unclear" counts: a greeting or filler (plain unclear) never reaches compressions.
    e.unclear = choice === 'collapse_unclear';
    this.maybeEscalate();
  }

  /**
   * Two unclear replies in a row start compressions (the safe mistake), once per session. Only the two most recent from-caller
   * utterances count, each with a verdict of its own that says unclear and at least 4 characters of words; a pending or failed
   * verdict never counts, an answer resets it, and never after the person was reported awake or breathing.
   */
  private maybeEscalate(): void {
    if (this.escalated || this.awakeReported || this.closed || this.transport) return; // never on a phone call
    const phase = this.agent.coach.phase;
    if (phase !== 'LISTEN' && phase !== 'ASK_RESPONSIVE' && phase !== 'ASK_BREATHING') return;
    const [a, b] = this.recentUtts.slice(-2);
    if (!a || !b || a.unclear !== true || b.unclear !== true || a.chars < 4 || b.chars < 4) return;
    this.escalated = true;
    const out = this.serverTool({ tool: 'start_compressions' }, 'two unclear replies in a row: starting compressions is the safe mistake');
    if (out.accepted) this.hint('Compressions are starting now because you could not tell what is happening. Say one short sentence: put both hands on the centre of the chest and push hard and fast with the count. Do not count aloud.');
  }

  /** 3 s after the utterance: Live has produced no audio, so the recorded guiding line plays. */
  private checkReplied(seq: number, phase: Phase): void {
    if (this.closed || this.agent.coach.phase !== phase || this.agent.callerSeq !== seq) return;
    const r = this.utts.get(seq);
    const spoke = r?.via !== undefined || this.clipPlaying !== null || this.clipQueue.length > 0;
    if (spoke) return;
    if (this.liveSpeaks()) {
      // Connected: no recorded safety net. The voice is given the goal again, once.
      this.convo('spoke', { line: phase === 'ASK_BREATHING' ? 'GUIDE_BREATHING' : 'GUIDE_RESPONSIVE', path: 'live', again: 1 });
      this.hint(this.goalHint(this.lastUtt?.text ?? null, this.askCount.get(phase === 'ASK_BREATHING' ? 'ASK_BREATHING' : 'ASK_RESPONSIVE') ?? 0));
      return;
    }
    this.playClip(phase === 'ASK_BREATHING' ? 'GUIDE_BREATHING' : 'GUIDE_RESPONSIVE');
  }

  /** The browser's microphone report (permission, muted track, ended track, digital silence for 10 s). */
  onMic(state: 'ok' | 'muted' | 'ended' | 'dead' | 'denied'): void {
    if (this.closed) return;
    if (state === 'ok') {
      if (this.micBad) {
        this.micBad = null;
        this.d.log?.({ evt: 'microphone', session: this.sessionId, state: 'ok' });
        this.setListening('on');
      }
      return;
    }
    if (this.micBad === state) return;
    this.micBad = state;
    this.convo('mic', { state });
    this.d.log?.({ evt: 'microphone', session: this.sessionId, state, note: 'the microphone delivers no usable audio: listening shown as off, buttons offered' });
    this.setListening('off');
    // Digital silence alone is not proof (a quiet caller on a noise-gated phone): the chip and the log say so, but the spoken line is for a
    // microphone the phone has muted, ended or refused.
    // At most once per 30 s (states can alternate), never inside a confirming question or its window, never on a phone call.
    const now = this.d.now();
    const confirming = isConfirmPhase(this.agent.coach.phase) || this.clipPlaying?.confirmationId !== undefined;
    if (state !== 'dead' && !this.transport && this.textBrain === null && !this.clipPlaying && !confirming && now - this.lastMicClipAt >= 30_000) {
      this.lastMicClipAt = now;
      this.playClip('NO_VOICE');
    }
  }

  // ---------- the free-flowing middle (web coach, English and Hindi) ----------

  /** The web coach's own session: not a phone call, not a text session. */
  private freeFlow(): boolean {
    return !this.transport && this.textBrain === null;
  }

  private noteScene(text: string): void {
    this.lastCallerDoneAt = this.d.now();
    this.scene = noteCallerWords(this.scene, text, this.lang);
    this.noteAmbulanceAnswer(text);
    this.shareScene();
    if (this.agent.coach.phase === 'CPR' && this.scene.aedMentioned && !this.aedAnswered) this.coachAct('aed_here', 'the caller said an AED is here: told to follow its own voice and keep pushing');
  }

  /** Is help (simulated, as on the call) on its way, for the reassurance and the scene facts? */
  private helpComing(): boolean {
    return this.hadCall || this.helpOnWay === true;
  }

  /** The answer to the one early check, "Is an ambulance on the way?": yes (or nothing) means yes from then on; no gets one line, once. */
  private noteAmbulanceAnswer(text: string): void {
    if (!this.asked108 || this.helpOnWay !== null || this.hadCall) return;
    const t = text.toLowerCase();
    const no = /\b(no|nope|not yet|nobody|no one|haven'?t|have not|didn'?t|not called)\b|नहीं/.test(t) && !/\bno problem\b/.test(t);
    const yes = /\b(yes|yeah|yep|called|coming|on the way|on its way)\b|हाँ|हां|आ रही/.test(t);
    if (yes && !no) this.helpOnWay = true;
    else if (no && !yes) {
      this.helpOnWay = false;
      if (!this.ambAdviceGiven) {
        this.ambAdviceGiven = true;
        this.hint('Say once, in one short sentence: "Call 108 on another phone if you can, or ask someone to. Keep pushing." Do not raise it again.');
      }
    } else return;
    if (this.ambCheckH != null) this.d.timers.clear(this.ambCheckH);
    this.ambCheckH = null;
  }

  private cprSecs(): number {
    return Math.floor(cprElapsedMs(this.agent.coach, this.d.now()) / 1000);
  }

  private sceneReport(): Record<string, unknown> {
    const f = this.scene;
    return {
      compression_seconds: this.cprSecs(),
      another_person_here: f.secondPerson === null ? 'not known' : f.secondPerson,
      alone: f.secondPerson === false,
      called_108: f.called108 === null ? 'not known' : f.called108,
      help_dispatched: this.helpComing(),
      aed_mentioned: f.aedMentioned,
      caller_sounds_tired: f.tired,
      caller_last_said: f.lastSaid,
    };
  }

  /** Tell the voice what changed in the scene (not what the caller said: it hears that itself). Only when a fact changes. */
  private shareScene(): void {
    const f = this.scene;
    const line = `Scene facts now: ${this.helpComing() ? 'help on the way: emergency services are on their way (simulated), never ask about 108 or an ambulance, and at natural moments say briefly "Emergency services are on their way. You\'re doing a great job. Keep going." at most once every 45 seconds; ' : ''}${f.secondPerson === false ? 'the caller is ALONE (never ask them to get someone to call 108: say speaker phone, and a second phone if in reach, otherwise keep pushing); ' : ''}another person here: ${f.secondPerson === null ? 'not known' : f.secondPerson ? 'yes' : 'no'}; 108 called: ${f.called108 === null ? 'not known' : f.called108 ? 'yes' : 'no'}; AED mentioned: ${f.aedMentioned ? 'yes' : 'no'}; caller sounds tired: ${f.tired ? 'yes' : 'no'}. Use them quietly, do not read them out.`;
    if (line === this.sharedScene || !this.sbUp) return;
    if (f.secondPerson === null && f.called108 === null && !f.aedMentioned && !f.tired && !this.helpComing()) return;
    this.sharedScene = line;
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: line });
  }

  /** Why a coach action would not be spoken now, or null. The gate only checks the phase; this is the coach's own manners. */
  private actionBlocked(action: unknown): string | null {
    if (action === 'ask_108') return this.hadCall || this.helpOnWay !== null ? 'help_already_on_the_way' : this.asked108 || this.scene.called108 !== null ? 'already_known_or_asked' : this.cprSecs() < ASK_108_AFTER_SECS / 2 ? 'too_early_let_them_start_pushing' : null;
    if (action === 'ask_swap') {
      if (this.scene.secondPerson === false) return 'caller_is_alone';
      // Not again within 90 s, and not once someone is already helping and a swap was asked before.
      if (this.lastSwapAskAt !== null && this.d.now() - this.lastSwapAskAt < 90_000) return 'asked_a_moment_ago';
      return this.scene.secondPerson === true && this.lastSwapAskAt !== null ? 'second_person_already_helping' : null;
    }
    if (action === 'aed_here') return this.aedAnswered ? 'already_answered' : null;
    return null;
  }

  /** The server raises one of the coach actions itself, through the gate. */
  private coachAct(action: FlowAction | 'aed_here', note: string): void {
    if (this.actionBlocked(action)) return;
    const out = this.serverTool({ tool: 'coach_action', action }, note);
    if (out.accepted) this.speakAction(action);
  }

  /** What the voice says for an accepted action: one short line, and compressions go on. */
  private speakAction(action: 'ask_swap' | 'ask_108' | 'aed_here'): void {
    if (action === 'ask_108') {
      this.asked108 = true;
      this.hint(
        this.scene.secondPerson === false
          ? 'The caller is alone: do not ask them to get someone to call 108. Say in one short sentence: put the phone on speaker, and call 108 only if a second phone is within reach, otherwise keep pushing. Do not stop the pushing.'
          : 'Ask in one short sentence only: "Is an ambulance on the way?" Do not stop the pushing.',
      );
      // No answer in 15 s counts as yes from then on.
      if (this.ambCheckH != null) this.d.timers.clear(this.ambCheckH);
      this.ambCheckH = this.setT(() => {
        this.ambCheckH = null;
        if (this.helpOnWay === null) this.helpOnWay = true;
      }, 15_000);
    } else if (action === 'ask_swap') {
      this.lastSwapAskAt = this.d.now();
      this.hint(
        this.scene.secondPerson === true
          ? "Tell them in one short sentence to switch with the other person now, without stopping the pushing. You're doing well."
          : 'Ask in one short sentence whether someone else can take over the pushing, and say to switch without stopping.',
      );
    } else {
      this.aedAnswered = true;
      this.hint("Tell them in one short sentence to follow the AED's own voice and keep pushing.");
    }
  }

  /** No clip, no question, nobody speaking: the voice may raise something on its own. */
  private voiceFree(): boolean {
    const now = this.d.now();
    return !this.clipPlaying && this.clipQueue.length === 0 && !this.silenced && now >= this.spokenUntil && now - this.lastVoiceAt > 3000
      && !this.callerSpeaking() && now - this.lastCallerDoneAt > 3000 && !isConfirmPhase(this.agent.coach.phase) && this.sbUp;
  }

  private armFlow(): void {
    if (this.flowH != null || this.closed || this.liveEnded || !this.started || !this.freeFlow() || this.agent.coach.phase !== 'CPR') return;
    this.flowH = this.setT(() => {
      this.flowH = null;
      if (this.closed || this.agent.coach.phase !== 'CPR') return; // re-armed when compressions are running again
      // Emergency services on their way (simulated): at natural moments, one short reassurance, at most once every 45 s.
      if (this.helpComing() && this.cprSecs() >= 20 && this.d.now() - this.lastReassureAt >= 45_000 && this.voiceFree()) {
        this.lastReassureAt = this.d.now();
        this.convo('call', { note: 'reassurance: emergency services on their way' });
        this.hint("Say in your own words, in one short sentence or two, without stopping the pushing: emergency services are on their way, they're doing a great job, keep going.");
      }
      this.shareScene();
      const due = dueFlowAction(this.scene, { cprSecs: this.cprSecs(), asked108: this.asked108 || this.hadCall || this.helpOnWay !== null, lastSwapAskAt: this.lastSwapAskAt, now: this.d.now(), quiet: this.voiceFree() });
      if (due === 'ask_108') this.coachAct('ask_108', 'time passed and nobody said whether 108 was called: asked once');
      else if (due === 'ask_swap') this.coachAct('ask_swap', this.scene.tired ? 'the caller sounds tired: asked about a swap, compressions go on' : 'about two minutes of compressions: asked about a swap, compressions go on');
      this.armFlow();
    }, FLOW_TICK_MS);
  }

  /** A server check that could not run (Decisions down or too slow): ledgered as a failure, never mistaken for an unclear reply. */
  private serverFailed(what: 'start' | 'stop', err?: unknown): void {
    void err;
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'server_check', accepted: false,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: `server check failed (${what}): Decisions did not answer in time, nothing was changed`,
    });
    if (what === 'stop' && !this.closed) {
      // Never silent: the server itself plays the recorded keep-going clip (and the "tap a button" line after a second failure),
      // in every mode, whatever the Live voice does.
      this.stopFailures++;
      this.playClip(this.stopFailures >= 2 ? 'NO_MATCH' : 'KEEP_GOING');
    }
  }

  /** A recorded clip played by the server, queued like any other, whatever the fixed-lines mode. */
  private playClip(line: LineId): void {
    if (REASK_CLIPS.includes(line) && this.reaskObsolete()) return;
    if (this.liveSpeaks() && (this.lang === 'en' || this.lang === 'hi')) {
      this.speakByVoice(line, this.lang);
      return;
    }
    if (this.transport) {
      // A call has no browser to play a clip: the Live voice reads the same line exactly, and it is never a confirming question.
      const text = lineText(this.lang, line);
      this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
      this.exactTexts.push({ text, at: this.d.now() });
      if (this.exactTexts.length > 8) this.exactTexts.shift();
      this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
      this.callSays(this.transport, line, this.lang, text);
      return;
    }
    this.clipQueue.push({ line, lang: this.lang });
    if (!this.clipPlaying) this.nextClip();
  }

  /** One call into the gate, made by the server: ledgered like any tool call, with a summary of its own for accepted ones. */
  private serverTool(call: ToolCall, note?: string): StopOutcome {
    const before = this.agent.ledger.length;
    const r = applyTool(this.agent, call, { now: this.d.now(), version: this.agent.version });
    this.agent = r.state;
    this.summaryNote = note;
    this.flushLedger(before);
    this.summaryNote = undefined;
    if (call.tool === 'start_compressions' && r.outcome.accepted) this.serverStartAt = this.d.now();
    const asked = call.tool === 'ask_stop_confirmation' && r.outcome.accepted ? this.agent.confirmation?.id : undefined;
    this.runEffects(r.effects, asked);
    this.afterChange();
    return r.outcome.accepted ? { accepted: true } : { accepted: false, reason: r.outcome.reason, ...(r.outcome.pointToButtons ? { pointToButtons: true } : {}) };
  }

  /** Decisions, but never longer than the agent timeout (the HTTP client alone would wait 15 s). */
  private decideWithin(input: Array<{ role: 'assistant' | 'user'; content: string }>, questions: object[]): ReturnType<OpenAIClient['decide']> {
    return new Promise((resolve, reject) => {
      let done = false;
      const h = this.setT(() => {
        if (done) return;
        done = true;
        reject(new Error('decisions timeout'));
      }, this.d.agentTimeoutMs ?? AGENT_TIMEOUT_MS);
      this.d.openai.decide(input, questions).then(
        (v) => {
          if (done) return;
          done = true;
          this.d.timers.clear(h);
          resolve(v);
        },
        (e) => {
          if (done) return;
          done = true;
          this.d.timers.clear(h);
          reject(e);
        },
      );
    });
  }

  /**
   * A call before the machine has started: the caller's words decide. A collapse (at the existing bar) or a clear yes to the
   * operator's own question about a collapse starts it; a wrong number or a test ends the call politely; anything else (a
   * greeting, "I did not get you") is a conversation the operator has in its own words, with no CPR step.
   */
  private async callGate(u: NonNullable<AgentSession['lastUtt']>): Promise<void> {
    const ans = await this.situationOf(u);
    if (!ans || this.closed || !this.callStartPending) return;
    this.noteVerdict(u.seq, ans.choice);
    this.convo('verdict', { seq: u.seq, question: 'situation', choice: ans.choice, confidence: ans.confidence });
    this.transcriptSeen = true;
    this.lastTranscriptVerdict = { ...ans, at: this.d.now() };
    if (this.agent.callerSeq !== u.seq) return; // the caller has spoken again: that sentence has its own check
    // On a call someone who says "he has collapsed" is taken at a lower bar than the web's: the cost of coaching a call that did not
    // need it is small, the cost of silence is not. Ending a call still needs the full bar.
    const bar = ans.confidence >= CALL_START_MIN_CONFIDENCE;
    const endBar = ans.confidence >= SITUATION_MIN_CONFIDENCE;
    const down = bar && (ans.choice === 'collapse_unclear' || ans.choice === 'collapse_not_breathing');
    // After the one redirect the operator stays for one more exchange in case the person then collapses; otherwise it ends politely.
    if (this.redirected && !down) {
      this.endCallPolitely('other_emergency', ans);
      return;
    }
    if (bar && (ans.choice === 'other_emergency' || ans.choice === 'child')) {
      this.redirectCaller(ans.choice, ans);
      return;
    }
    // The Live voice, which heard the caller itself, said something else a moment ago: the two disagree, so nothing starts on the
    // transcript alone; the direct question is asked once more (the voice's next report, or a clear yes, settles it).
    const lr = this.liveReport;
    if (down && lr && this.d.now() - lr.at <= 20_000 && lr.kind !== 'adult_collapse' && lr.kind !== 'cannot_tell' && !this.disagreedOnce) {
      this.disagreedOnce = true;
      this.convo('call', { note: 'live and transcript disagree: not started, asking again', live: lr.kind, transcript: ans.choice });
      this.lastOperatorWords = 'Has someone collapsed?';
      this.hint('Ask only this, slowly and simply: "Has someone collapsed, and are they not responding?" Wait for the answer.');
      return;
    }
    if (down) {
      this.startCallMachine('situation verdict', { verdict: ans.choice, confidence: ans.confidence });
      await this.serverStart(u, ans);
      return;
    }
    if (isDirectYes(u.text) && askedAboutCollapse(this.lastOperatorWords)) {
      this.startCallMachine('direct yes to the question about a collapse');
      return;
    }
    if (endBar && ans.choice === 'not_an_emergency') this.endCallPolitely('not_emergency', ans);
  }

  /** Not a collapse of an adult: one calm redirect (the voice's own words, the written line as the fallback), no steps, no text. */
  private redirectCaller(kind: 'other_emergency' | 'child', ans: Answer): void {
    const tr = this.transport;
    if (!tr || this.closed) return;
    const l = operatorLines(this.lang);
    const text = kind === 'child' ? l.childPatient : l.otherEmergency;
    this.redirected = true;
    this.convo('call', { note: 'redirected: not an adult collapse', redirect: kind, confidence: ans.confidence });
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'call', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary: `call redirected to 108 or 112: ${kind}`,
    });
    this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
    this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: callHint(this.lang, text) });
    this.callSaysOwn(tr, 'NO_MATCH', this.lang, text);
    // The call does not need a transcript to end: one more exchange, then a polite close unless the person collapses meanwhile.
    this.cancelRedirect();
    this.redirectH = this.setT(() => {
      this.redirectH = null;
      if (this.closed || !this.redirected || !this.callStartPending) return;
      this.endCallPolitely('other_emergency', ans);
    }, REDIRECT_END_MS);
  }

  /**
   * On a call the Live voice leads before compressions: it calls report_situation with what it heard (it hears the caller whether
   * or not a transcript ever reaches us). The decision table is applied here; the transcript-based verdict is a second opinion, and
   * when the two disagree about STARTING, nothing starts and the operator asks the direct question again (a second report of an
   * adult collapse after that is taken as the answer). Nothing here can stop compressions, and nothing runs once they have begun.
   */
  private reportSituation(callId: string, args: Record<string, unknown>, gen: number): void {
    const kind = typeof args.kind === 'string' ? args.kind : '';
    const evidence = typeof args.evidence === 'string' ? args.evidence.slice(0, 300) : '';
    const ok = (extra: Record<string, unknown> = {}) => this.replyToModel(callId, { ok: true, ...extra }, gen);
    const refuse = (reason: AnyRefusal, summary: string, extra: Record<string, unknown> = {}) => {
      this.pushLedger({ at: this.d.now(), version: this.agent.version, tool: 'report_situation', accepted: false, reason, phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary });
      this.replyToModel(callId, { ok: false, reason, ...extra }, gen);
    };
    if (!this.transport || this.floorOf !== 'call' || !this.operator) return refuse('origin_not_allowed', 'situation report refused: only the phone call has it');
    if (!REPORT_KINDS.includes(kind)) return refuse('bad_arguments', 'situation report refused: unknown kind');
    if (this.agent.coach.cprStartedAt != null || !this.callStartPending) return refuse('wrong_phase', 'situation report refused: the coaching has already started');
    this.convo('call', { note: 'live report', report: kind, evidence });
    this.liveReport = { kind, at: this.d.now() };
    const note = (accepted: boolean, summary: string) =>
      this.pushLedger({ at: this.d.now(), version: this.agent.version, tool: 'report_situation', accepted, phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary });
    if (kind === 'cannot_tell') {
      note(true, 'situation report: cannot tell yet, keep asking');
      return ok({ next: 'keep talking: ask who needs help and what happened' });
    }
    if (kind === 'adult_collapse') {
      const ts = this.recentTranscriptVerdict();
      const contradicts = ts !== null && ['responsive_or_breathing', 'other_emergency', 'child', 'not_an_emergency'].includes(ts.choice);
      if (contradicts && !this.disagreedOnce) {
        this.disagreedOnce = true;
        note(false, `situation report adult_collapse not acted on: the transcript says ${ts!.choice}; asked the direct question again`);
        this.convo('call', { note: 'live and transcript disagree: not started, asking again', live: kind, transcript: ts!.choice });
        this.lastOperatorWords = 'Has someone collapsed?';
        this.hint('Ask only this, slowly and simply: "Has someone collapsed, and are they not responding?" Wait for the answer.');
        return refuse('wrong_phase', 'situation report disagrees with the transcript: ask again', { ask: 'Has someone collapsed, and are they not responding?' });
      }
      this.cancelRedirect();
      this.redirected = false;
      note(true, 'situation report: adult collapse');
      this.startCallMachine('live report', { report: kind, ...(contradicts ? { overrode: ts!.choice } : {}) });
      return ok({ next: 'coaching has started: say the step the app gives you' });
    }
    if (kind === 'not_emergency') {
      const ts = this.recentTranscriptVerdict();
      if (ts && (ts.choice === 'collapse_unclear' || ts.choice === 'collapse_not_breathing')) {
        note(false, 'situation report not_emergency not acted on: the transcript says a collapse');
        this.hint('Ask only this, slowly and simply: "Has someone collapsed?"');
        return refuse('wrong_phase', 'situation report disagrees with the transcript: ask again');
      }
      note(true, 'situation report: not an emergency');
      ok();
      this.endCallPolitely('not_emergency', { choice: 'not_an_emergency', confidence: 1 });
      return;
    }
    // awake_or_breathing, other_emergency, child: the 108 or 112 redirect, no steps, no text; one more exchange, then a polite close.
    note(true, `situation report: ${kind}`);
    this.redirectCaller(kind === 'child' ? 'child' : 'other_emergency', { choice: kind, confidence: 1 });
    return ok({ next: 'you have told them to call 108 or 112: stay on the line, give no instructions' });
  }

  /** What the transcript check said about the caller's latest words, if it is recent and sure. */
  private recentTranscriptVerdict(): Answer | null {
    const v = this.lastTranscriptVerdict;
    return v && this.d.now() - v.at <= 20_000 && v.confidence >= SITUATION_MIN_CONFIDENCE ? v : null;
  }

  private cancelRedirect(): void {
    if (this.redirectH != null) this.d.timers.clear(this.redirectH);
    this.redirectH = null;
  }

  private endCallPolitely(reason: 'not_emergency' | 'other_emergency', ans: Answer): void {
    const op = this.operator;
    const tr = this.transport;
    if (!op || !tr || this.closed || this.agent.coach.cprStartedAt != null) return;
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'end_call', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary: reason === 'not_emergency' ? 'call ended: not an emergency (the situation check)' : 'call ended: redirected to 108 or 112, no collapse followed',
    });
    this.convo('call', { note: 'ended politely', reason, verdict: ans.choice, confidence: ans.confidence });
    this.callStartPending = false;
    const text = op.closingLine(reason, this.lang);
    if (tr.closeWithLine) void tr.closeWithLine(text, 12_000, 'operator_ended').catch(() => {});
    else this.notifyTransport('operator_ended');
  }

  private async situationOf(u: NonNullable<AgentSession['lastUtt']>): Promise<Answer | undefined> {
    const known = u.eventId ? this.situations.get(u.eventId) : undefined;
    if (known) return known;
    try {
      const res = await this.decideWithin([{ role: 'user', content: u.text }], [situationQuestion()]);
      const got = res.find((x) => x.name === 'situation');
      return got ? { choice: got.choice, confidence: got.confidence } : undefined;
    } catch (e) {
      this.serverFailed('start', e);
      return undefined;
    }
  }

  private async serverStart(u: NonNullable<AgentSession['lastUtt']>, known?: Answer): Promise<void> {
    let ans = known ?? (u.eventId ? this.situations.get(u.eventId) : undefined);
    if (!ans) {
      try {
        const res = await this.decideWithin([{ role: 'user', content: u.text }], [situationQuestion()]);
        const got = res.find((x) => x.name === 'situation');
        if (got) ans = { choice: got.choice, confidence: got.confidence };
      } catch (e) {
        this.serverFailed('start', e); // the backend model and the timers carry on
        return;
      }
    }
    // Dropped if the caller has spoken again since (a late verdict on an older sentence), or the phase moved on.
    if (ans && !known) {
      this.noteVerdict(u.seq, ans.choice);
      this.convo('verdict', { seq: u.seq, question: 'situation', choice: ans.choice, confidence: ans.confidence });
    }
    if (!ans || this.closed || !PRE_CPR.includes(this.agent.coach.phase) || this.agent.callerSeq !== u.seq) return;
    if (ans.confidence < SITUATION_MIN_CONFIDENCE) return;
    if (ans.choice === 'collapse_not_breathing') {
      const out = this.serverTool({ tool: 'start_compressions' }, 'server check: collapse, not breathing');
      if (out.accepted) this.hint('Compressions are starting now. Say one short sentence: put both hands on the centre of the chest and push hard and fast with the count. Do not count aloud.');
    } else if (ans.choice === 'not_an_emergency') {
      this.hint('This line is for CPR help. Say that, and that for any emergency they should call 108. Do not tell them to start CPR.');
    }
  }

  private async serverStop(u: NonNullable<AgentSession['lastUtt']>): Promise<void> {
    const conf = this.agent.confirmation;
    if (!conf || conf.playedAt === null || !isConfirmPhase(this.agent.coach.phase) || u.at < conf.playedAt) return;
    if (this.stopEvals.has(u.seq)) return;
    let settle!: (o: StopOutcome | null) => void;
    this.stopEvals.set(u.seq, new Promise<StopOutcome | null>((r) => (settle = r)));
    if (this.stopEvals.size > 200) this.stopEvals.delete(this.stopEvals.keys().next().value!);
    this.evaluating++;
    try {
      settle(await this.evaluateStop(u, conf.kind, conf.id));
    } catch {
      settle(null);
    } finally {
      this.evaluating--;
    }
  }

  private async evaluateStop(u: NonNullable<AgentSession['lastUtt']>, kind: StopKind, confId: number): Promise<StopOutcome | null> {
    const asked = this.confirmText.get(confId) ?? lineText(this.lang, askLine(kind));
    let verdict: 'clear_yes' | 'clear_no' | 'unclear' = 'unclear';
    let confidence = 0;
    try {
      const res = await this.decideWithin([{ role: 'assistant', content: asked }, { role: 'user', content: u.text }], [replyQuestion()]);
      const got = res.find((x) => x.name === 'reply');
      if (got) ({ verdict, confidence } = toVerdict(got));
    } catch (e) {
      // Decisions down or too slow: not an unclear reply. Nothing is applied, compressions continue, and the failure is ledgered.
      this.serverFailed('stop', e);
      return { accepted: false, reason: 'stale' };
    }
    // The caller began another utterance while Decisions was thinking: nothing is applied on the old reply.
    if (this.closed || this.callerSpeaking() || !isConfirmPhase(this.agent.coach.phase)) return { accepted: false, reason: 'stale' };
    const out = this.serverTool({ tool: 'stop_cpr', kind, reply: { text: u.text.slice(0, 500), at: u.at, seq: u.seq, fromCaller: u.fromCaller, verdict, confidence } } as ToolCall);
    if (out.accepted) return out; // the machine's own RECOVERY line plays
    if (out.pointToButtons) {
      // No voice in a text session: the nearest written line is "say it again, or tap a button".
      if (this.textBrain) this.playClip('NO_MATCH');
      this.hint(kind === 'breathing'
        ? 'Tell the caller, in one short sentence, to press the button that says they are breathing, on the screen.'
        : 'Tell the caller, in one short sentence, to press the button that says the ambulance crew is here, on the screen.');
      return out;
    }
    // A reply that was not a clear no gets the question once more (the gate allows one retry).
    if (verdict !== 'clear_no' && isConfirmPhase(this.agent.coach.phase)) this.serverTool({ tool: 'ask_stop_confirmation', kind });
    return out;
  }

  // ---------- running the gate's effects ----------

  private applyEvent(ev: CoachEvent, origin: 'user' | 'timer' | 'network'): void {
    const before = this.agent.ledger.length;
    const r = applyCoachEvent(this.agent, ev, origin);
    this.agent = r.state;
    this.flushLedger(before);
    this.runEffects(r.effects);
    this.afterChange();
  }

  private runEffects(effects: Effect[], confirmationId?: number): void {
    for (const e of effects) {
      switch (e.type) {
        case 'say': {
          if (this.quiet) break; // the phone already said its opening line (Start tapped before Live connected)
          let id = confirmationId;
          // A confirming question the machine raised itself (button, network, fallback) becomes the gate's confirmation, so
          // the server can evaluate the reply through `stop_cpr`.
          if (id === undefined && (e.line === 'CONFIRM_BREATHING' || e.line === 'CONFIRM_AMBULANCE') && isConfirmPhase(this.agent.coach.phase)) {
            this.agent = adoptConfirmation(this.agent, this.d.now());
            id = this.agent.confirmation?.id;
            if (id !== undefined) this.adoptedIds.add(id);
          }
          this.say(e.line, e.lang, id);
          break;
        }
        case 'ask':
          if (this.quiet) break;
          this.say(e.line, e.lang);
          this.lastAnswerMs = e.timeoutMs;
          this.startTimer('answer', e.timeoutMs, true);
          break;
        case 'timer':
          this.startTimer(e.id, e.id === 'confirm' && this.textBrain ? Math.max(e.ms, TEXT_CONFIRM_MS) : e.ms, e.afterSpeech === true);
          break;
        case 'clearTimer':
          this.clearTimer(e.id);
          break;
        case 'record': {
          const at = this.d.now();
          this.records.push({ at, kind: e.kind, ...(e.detail !== undefined ? { detail: e.detail } : {}) });
          this.persist({ kind: 'record', record: e.kind, ...(e.detail !== undefined ? { detail: e.detail } : {}) }, at);
          break;
        }
        case 'handover': {
          const at = this.d.now();
          const summary = buildHandover(this.agent.coach, at, this.records);
          this.persist({ kind: 'handover', lines: summary.lines, ...(summary.family ? { family: summary.family } : {}) }, at);
          break;
        }
        default:
          break; // beat: `counting` is read from the state; alert and langGrid belong to the old client
      }
    }
  }

  /** A connected Live session on the web coach (English or Hindi): the voice says everything. Recorded lines are only the fallback coach. */
  private liveSpeaks(): boolean {
    return this.d.liveVoice !== false && !this.liveSilent && !this.fallbackForever && this.freeFlow() && (this.lang === 'en' || this.lang === 'hi') && this.sbUp && !this.liveEnded && !this.closed;
  }

  /** The Live voice says a recorded line's content in its own words (and the conversation log says which path spoke it). */
  private speakByVoice(id: LineId, lang: Lang): void {
    const text = lineText(lang, id);
    this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
    this.convo('spoke', { line: id, path: 'live' });
    this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: thinkingFor(lang, text) });
  }

  private kindOfLine(id: LineId): StopKind {
    return id === 'ASK_STOP_CREW' || id === 'CONFIRM_AMBULANCE' ? 'crew' : 'breathing';
  }

  private clearVoiceAsk(): void {
    const a = this.voiceAsk;
    if (!a) return;
    if (a.quietH != null) this.d.timers.clear(a.quietH);
    if (a.giveUpH != null) this.d.timers.clear(a.giveUpH);
    this.voiceAsk = null;
  }

  /** The Live voice is told to ask the confirming question now, in one short sentence with the required words. */
  private askConfirmByVoice(id: number, line: LineId, lang: 'en' | 'hi', tries = 1): void {
    this.clearVoiceAsk();
    const kind = this.kindOfLine(line);
    const text = lineText(lang, line);
    const now = this.d.now();
    // A voice that is already speaking at the ask: what it is saying belongs to something else and is ignored until it has a gap.
    const silentAtAsk = now - this.lastVoiceAt >= VOICE_ASK_GAP_MS;
    const giveUpH = this.setT(() => this.voiceAskGiveUp(id), VOICE_ASK_GIVE_UP_MS);
    const entry: { text: string; at: number; end: number | null } = { text, at: now, end: now + SPOKEN_ESTIMATE_MS };
    this.voiceAsk = { id, kind, lang, askAt: now, collecting: silentAtAsk, text: '', tries, quietH: null, giveUpH, entry };
    this.confirmText.set(id, text);
    this.exactTexts.push({ text, at: now });
    if (this.exactTexts.length > 8) this.exactTexts.shift();
    this.coachRecent.push(entry);
    if (this.coachRecent.length > 20) this.coachRecent.shift();
    this.spokenUntil = now + SPOKEN_ESTIMATE_MS;
    this.convo('spoke', { line, path: 'live', confirmation: id, try: tries });
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: `${readExactly(text)} Then stay completely silent until you are told you may speak again.` });
  }

  /** One output delta of the voice, while a question is being asked. */
  private collectVoiceAsk(delta: string, gapBefore: number): void {
    const a = this.voiceAsk;
    if (!a) return;
    if (!a.collecting && gapBefore >= VOICE_ASK_GAP_MS) a.collecting = true; // speech that began after the ask
    if (!a.collecting) return;
    if (a.text.length < 600) a.text += delta;
    if (a.quietH != null) this.d.timers.clear(a.quietH);
    const id = a.id;
    a.quietH = this.setT(() => this.voiceAskQuiet(id), VOICE_ASK_QUIET_MS);
  }

  /** The voice has been quiet for 700 ms after words that arrived after the ask: if they hold the required words, the question was played. */
  private voiceAskQuiet(id: number): void {
    const a = this.voiceAsk;
    if (!a || a.id !== id || this.closed || this.agent.confirmation?.id !== id) return;
    if (!hasRequiredWords(a.text, a.lang, a.kind)) return; // not the question: the give-up timer re-asks
    // The question as said: the sentences up to the one that completes the required words. What the voice said after that (encouragement,
    // the start of something else) is not part of the question, for the reply check or for the echo check.
    const said = this.questionAsSaid(a.text, a.lang, a.kind);
    // The voice's words are the echo to check against, and the echo window ends when it actually stopped (not at the estimate).
    a.entry.text = said;
    a.entry.end = this.d.now();
    this.clearVoiceAsk();
    this.confirmText.set(id, said); // an echo is checked against what the voice actually said
    this.notePlayedNow(id);
    this.convo('floor', { who: 'confirm-question', state: 'end', confirmation: id });
    if (!this.silenced) {
      this.silenced = true;
      this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: SILENT_INSTRUCTION });
    }
    this.silenceUntil = 0;
    this.extendSilence();
    this.releaseWaiting();
  }

  private questionAsSaid(text: string, lang: 'en' | 'hi', kind: StopKind): string {
    const parts = text.trim().split(/(?<=[.?!।])\s+/);
    let acc = '';
    for (const p of parts) {
      acc = acc ? `${acc} ${p}` : p;
      if (hasRequiredWords(acc, lang, kind)) return acc.trim();
    }
    return text.trim();
  }

  private voiceAskGiveUp(id: number): void {
    const a = this.voiceAsk;
    if (!a || a.id !== id || this.closed) return;
    if (this.agent.confirmation?.id !== id) {
      this.clearVoiceAsk();
      return;
    }
    if (a.tries < VOICE_ASK_MAX_TRIES && this.liveSpeaks()) {
      this.askConfirmByVoice(id, a.kind === 'crew' ? 'ASK_STOP_CREW' : 'ASK_STOP_BREATHING', a.lang, a.tries + 1);
      return;
    }
    // The recorded clip (its own evidence, the browser's clip-ended) for this confirmation: only one kind of evidence is ever live.
    this.clearVoiceAsk();
    const line: LineId = a.kind === 'crew' ? 'ASK_STOP_CREW' : 'ASK_STOP_BREATHING';
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool: 'ask_stop_confirmation', accepted: true,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase,
      summary: `the voice did not say the confirming question (${a.tries} tries): recorded clip used`,
    });
    this.clipQueue.unshift({ line, lang: a.lang, confirmationId: id });
    if (!this.clipPlaying) this.nextClip();
  }

  private say(machineId: LineId, lang: Lang, confirmationId?: number): void {
    // The machine's long confirming lines are replaced by the agent coach's short ones, whoever raised the question.
    // (On a phone call the question is the call's own recorded line, unchanged.)
    const calmOpening = machineId === 'GREETING' && this.freeFlow() && (lang === 'en' || lang === 'hi');
    const id: LineId = this.transport ? machineId : calmOpening ? 'REASSURE' : machineId === 'CONFIRM_BREATHING' ? 'ASK_STOP_BREATHING' : machineId === 'CONFIRM_AMBULANCE' ? 'ASK_STOP_CREW' : machineId;
    if (this.skipLine === id) return;
    // A phone call is not a practice run in the caller's ears: nobody says "this is practice, no alert is sent" to a frightened caller.
    if (this.transport && id === 'ALERT_PRACTICE') return;
    // On the web coach the practice-mode line is never spoken either: it is noise in front of the hand-placement instruction.
    if (this.freeFlow() && id === 'ALERT_PRACTICE') return;
    // The opening questions are never asked again once compressions run (a re-asked "are they responding?" over the count).
    if ((this.transport || this.freeFlow()) && this.agent.coach.beatOn && (id === 'ASK_RESPONSIVE' || id === 'ASK_BREATHING')) return;
    // Connected: the Live voice says everything. The confirming question is asked by the voice with its own evidence; every other
    // recorded line is conveyed in the voice's words. Recorded clips are only the fallback coach (no Live connection).
    if (this.liveSpeaks() && (lang === 'en' || lang === 'hi')) {
      if (confirmationId !== undefined) {
        this.askConfirmByVoice(confirmationId, id, lang);
        return;
      }
      if (FIXED_LINES.includes(id)) {
        if (id === 'START') return; // the voice already says how to push
        this.speakByVoice(id, lang);
        return;
      }
    }
    const text = lineText(lang, id);
    if (confirmationId !== undefined) {
      this.confirmText.set(confirmationId, text);
      if (this.confirmText.size > 20) this.confirmText.delete(this.confirmText.keys().next().value!);
    }
    // A clip counts as coach speech from the moment it plays, not from when it was queued.
    // The keep-going line is always a recorded clip, in every mode: it must not depend on the Live voice speaking.
    // A confirming question is always the recorded clip too: it counts as played only when the browser reports that clip ended.
    const openingQuestion = this.clipOpening && id === 'ASK_RESPONSIVE';
    const asClip = openingQuestion || (!this.transport && (this.textBrain !== null || FIXED_LINES.includes(id)) && (this.textBrain !== null || this.fixedMode === 'clip' || id === 'KEEP_GOING' || id === 'ASK_STOP_BREATHING' || id === 'ASK_STOP_CREW'));
    if (!asClip) {
      // Spoken by the voice: roughly how long it takes is a guess.
      this.coachRecent.push({ text, at: this.d.now(), end: this.d.now() + SPOKEN_ESTIMATE_MS });
      if (this.coachRecent.length > 20) this.coachRecent.shift();
    }
    if (!this.textBrain && !openingQuestion && !FIXED_LINES.includes(id)) {
      let say = text;
      if (this.freeFlow() && (lang === 'en' || lang === 'hi') && (id === 'ASK_RESPONSIVE' || id === 'ASK_BREATHING')) {
        // One short question, then silence. The re-ask (at most one per question) is worded differently.
        // Never asked once the caller has already told us the answer.
        if ((id === 'ASK_RESPONSIVE' && this.mem.responsive === 'no') || (id === 'ASK_BREATHING' && this.mem.breathing === 'not')) return;
        const n = this.askCount.get(id) ?? 0;
        this.askCount.set(id, n + 1);
        if (n >= 3) return;
        say = this.goalHint(null, n);
        this.questionHintUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
      }
      this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
      let content = thinkingFor(lang, say);
      if (this.transport) {
        // On a call: answer what the caller said, and never the identical sentence twice in a row.
        content = callHint(lang, say);
        if (this.lastCallLine === id) content += ' You said this a moment ago: do not say it the same way again. Say it more simply, in different words, and first answer anything the caller said in between.';
        this.lastCallLine = id;
      }
      this.sendLive({ type: 'session.thinking.append', delegation_id: null, content });
      return;
    }
    if (openingQuestion && id === 'ASK_RESPONSIVE') this.askCount.set(id, 1);
    if (asClip) {
      if (this.textBrain) this.dropStalePrompts(id);
      const item = { line: id, lang, ...(confirmationId !== undefined ? { confirmationId } : {}) };
      // The stop question goes next, ahead of instructions still waiting (rehearsal 2: it sat behind 20 s of clips).
      if (confirmationId !== undefined) this.clipQueue.unshift(item);
      else if (id === 'POSITION' && this.freeFlow()) {
        // The hand-placement instruction is the first thing heard when compressions start: ahead of anything still waiting
        // (the opening questions are stale by now), and never 17 s late behind another clip.
        this.clipQueue = this.clipQueue.filter((c) => c.confirmationId !== undefined || !['ASK_RESPONSIVE', 'ASK_BREATHING', 'GUIDE_RESPONSIVE', 'GUIDE_BREATHING', 'ALERT', 'ALERT_PRACTICE'].includes(c.line));
        const at = this.clipQueue.findIndex((c) => c.confirmationId === undefined);
        this.clipQueue.splice(at < 0 ? this.clipQueue.length : at, 0, item);
      } else this.clipQueue.push(item);
      if (!this.clipPlaying) this.nextClip();
      return;
    }
    this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
    // On a call, a line that is not a confirming question is conveyed in the operator's own words: reading a script is
    // what made the phone line sound robotic. The written line is read exactly only if the voice has not begun within
    // OWN_WORDS_GRACE_MS. (The confirming question is always read exactly, and on a call it never counts as played.)
    if (this.transport && confirmationId === undefined && id !== 'KEEP_GOING') {
      const again = this.lastCallLine === id;
      this.lastCallLine = id;
      this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: callHint(lang, text) + (again ? ' You said this a moment ago: do not say it the same way again. Say it more simply, in different words, and first answer anything the caller said in between.' : '') });
      this.callSaysOwn(this.transport, id, lang, text);
      return;
    }
    this.exactTexts.push({ text, at: this.d.now() });
    if (this.exactTexts.length > 8) this.exactTexts.shift();
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
    if (this.transport) this.callSays(this.transport, id, lang, text, confirmationId);
  }

  /** A line given to the call's voice as a hint: if it says nothing within the grace, the written line is read instead. */
  private callSaysOwn(t: AgentTransport, id: LineId, lang: Lang, text: string): void {
    const gen = this.gen;
    let p: Promise<void>;
    try {
      p = t.sayFixed(id, lang, text, {
        graceMs: OWN_WORDS_GRACE_MS,
        onSilent: () =>
          this.guarded(() => {
            if (this.closed || this.gen !== gen || this.transport !== t) return;
            t.noteFallback?.();
            this.exactTexts.push({ text, at: this.d.now() });
            if (this.exactTexts.length > 8) this.exactTexts.shift();
            this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
          }),
      });
    } catch {
      return;
    }
    p.catch(() => {
      /* heard or not, a hint line has nothing to retry: the next line follows the state */
    });
  }

  /**
   * In a text session every line is a clip, and they queue behind each other (some are long). A question that is still waiting
   * when the machine has moved past it ("tap their shoulders", "are they breathing") is not played any more: the caller has
   * already answered it, or compressions are running. Only clips that have not started are dropped.
   */
  private dropStalePrompts(next: LineId): void {
    const stale: LineId[] = next === 'ASK_BREATHING' ? ['ASK_RESPONSIVE'] : ['ALERT', 'ALERT_PRACTICE', 'POSITION', 'START', 'RESTART'].includes(next) ? ['ASK_RESPONSIVE', 'ASK_BREATHING'] : [];
    if (stale.length) this.clipQueue = this.clipQueue.filter((c) => !stale.includes(c.line));
  }

  private reaskObsolete(): boolean {
    return this.freeFlow() && (this.agent.coach.beatOn || isConfirmPhase(this.agent.coach.phase));
  }

  private nextClip(): void {
    if (this.reaskObsolete()) this.clipQueue = this.clipQueue.filter((c) => c.confirmationId !== undefined || !REASK_CLIPS.includes(c.line));
    // After compressions started the spoken count gets 8 s to itself between instruction clips. A confirming question
    // (always first in the queue) and every other clip are never held.
    // A held instruction is stale once the phase has moved on from plain compressions (a stop question is open, or they stopped):
    // it is dropped, never played over the reply window or the recovery line.
    if (this.freeFlow() && this.instrThisCpr && this.agent.coach.phase !== 'CPR') {
      this.clipQueue = this.clipQueue.filter((c) => c.confirmationId !== undefined || !INSTRUCTION_CLIPS.includes(c.line));
    }
    const front = this.clipQueue[0];
    // A prompt that asks again never talks over (or pre-empts) a Live reply that is in progress: it waits for the voice to go quiet.
    if (front && front.confirmationId === undefined && this.freeFlow() && PROMPT_CLIPS.includes(front.line) && this.d.now() - this.lastVoiceAt < 1200) {
      this.voiceWaitSince ??= this.d.now();
      if (this.d.now() - this.voiceWaitSince < VOICE_WAIT_MAX_MS) {
        this.clipPlaying = null;
        if (this.pacingH != null) this.d.timers.clear(this.pacingH);
        this.pacingH = this.setT(() => {
          this.pacingH = null;
          if (!this.clipPlaying) this.nextClip();
        }, 500);
        return;
      }
    }
    this.voiceWaitSince = null;
    const head = this.clipQueue[0];
    if (head && head.confirmationId === undefined && INSTRUCTION_CLIPS.includes(head.line) && this.instrThisCpr && this.agent.coach.beatOn && this.freeFlow()) {
      const wait = this.lastClipEndAt + SPOKEN_COUNT_ALONE_MS - this.d.now();
      if (wait > 0) {
        this.clipPlaying = null;
        if (this.pacingH != null) this.d.timers.clear(this.pacingH);
        this.pacingH = this.setT(() => {
          this.pacingH = null;
          if (!this.clipPlaying) this.nextClip();
        }, wait + 20);
        return;
      }
    }
    const c = this.clipQueue.shift();
    if (c && INSTRUCTION_CLIPS.includes(c.line) && this.agent.coach.beatOn) this.instrThisCpr = true;
    if (!c) {
      this.clipPlaying = null;
      this.releaseWaiting();
      return;
    }
    const text = lineText(c.lang, c.line);
    const entry: { text: string; at: number; end: number | null } = { text, at: this.d.now(), end: null };
    this.coachRecent.push(entry);
    if (this.coachRecent.length > 20) this.coachRecent.shift();
    const h = this.setT(() => this.finishClip(false), CLIP_FALLBACK_MS);
    this.clipPlaying = { line: c.line, lang: c.lang, h, text, entry, ...(c.confirmationId !== undefined ? { confirmationId: c.confirmationId } : {}) };
    // Only a question the agent asked silences the voice; one the machine raised (a button, the network) is just adopted.
    if (c.confirmationId !== undefined && !this.adoptedIds.has(c.confirmationId)) this.beginSilence();
    // The question is going to the browser now: from this moment the microphone is not forwarded to listening (text sessions).
    if (c.confirmationId !== undefined && this.gate) {
      if (!this.gate.open) this.midSentence = null; // a new question period: nothing carries over
      this.gate.questionSent();
    }
    this.markReplied('clip');
    this.convo('coach_clip', { line: c.line, lang: c.lang, text, ...(c.confirmationId !== undefined ? { confirmation: c.confirmationId } : {}) });
    this.convo('floor', { who: c.line, state: 'start' });
    this.convo('spoke', { line: c.line, path: 'clip' });
    if (c.confirmationId !== undefined) {
      this.confirmClipSent.add(c.confirmationId);
      this.clearVoiceAsk(); // only one kind of evidence is ever live for a confirmation
    }
    this.emit({ event: 'play', data: { line: c.line, lang: c.lang, ...(c.confirmationId !== undefined ? { confirmationId: c.confirmationId } : {}) } });
  }

  /**
   * From the moment a confirming clip is sent until its reply is evaluated or the confirm window closes, the voice is
   * silenced (muted in the browser for the clip plus the window, and told to say nothing), so it cannot talk over the
   * question or the reply. The browser's mute only ever extends, so the end is the window's own end.
   */
  private beginSilence(): void {
    const ms = CONFIRM_CLIP_ESTIMATE_MS + TIMINGS.confirmMs;
    this.silenceUntil = Math.max(this.silenceUntil, this.d.now() + ms);
    this.emit({ event: 'mute', data: { ms } });
    if (!this.silenced) {
      this.silenced = true;
      this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: SILENT_INSTRUCTION });
    }
    if (this.silenceH != null) this.d.timers.clear(this.silenceH);
    this.silenceH = this.setT(() => {
      this.silenceH = null;
      this.endSilence();
    }, this.silenceUntil - this.d.now() + 50);
  }

  /** The confirming clip has ended: the voice stays silent for the confirm window that starts now. */
  private extendSilence(): void {
    const until = this.d.now() + TIMINGS.confirmMs + 200;
    if (until <= this.silenceUntil) return;
    this.silenceUntil = until;
    this.emit({ event: 'mute', data: { ms: TIMINGS.confirmMs + 200 } });
    if (this.silenceH != null) this.d.timers.clear(this.silenceH);
    this.silenceH = this.setT(() => {
      this.silenceH = null;
      this.endSilence();
    }, this.silenceUntil - this.d.now() + 50);
  }

  private endSilence(): void {
    if (!this.silenced) return;
    this.silenced = false;
    if (this.silenceH != null) this.d.timers.clear(this.silenceH);
    this.silenceH = null;
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: RELEASE_INSTRUCTION });
  }

  /** What to tell the voice after a server check. Held until any mute has ended, so the browser does not swallow it. */
  private hint(text: string): void {
    const send = () => this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: thinkingFor(this.lang, text) });
    const wait = this.silenceUntil - this.d.now();
    if (wait > 0) this.setT(send, wait + 100);
    else send();
  }

  private finishClip(ended: boolean): void {
    this.openingClipPending = false;
    if (this.clipPlaying) {
      this.convo('floor', { who: this.clipPlaying.line, state: 'end', ...(ended ? {} : { cut: 1 }) });
      this.d.timers.clear(this.clipPlaying.h);
      if (this.clipPlaying.confirmationId !== undefined) this.gate?.clipFinished(ended ? 'ended' : 'fallback');
      // The 8 seconds of possible echo run from when the clip ended.
      this.clipPlaying.entry.end = this.d.now();
      if (ended) this.clipPlaying.entry.at = this.d.now();
      // The silence was sized for a 4 s question; the real clip can be longer (Hindi: 7 s). The confirm window starts when the
      // clip ends, so the mute is extended over it from now (the contract only extends: it never shortens).
      if (this.silenced && this.clipPlaying.confirmationId !== undefined && !this.adoptedIds.has(this.clipPlaying.confirmationId)) this.extendSilence();
    }
    this.clipPlaying = null;
    this.lastClipEndAt = this.d.now();
    this.nextClip();
  }

  private startTimer(id: TimerId, ms: number, afterSpeech: boolean): void {
    this.clearTimer(id);
    if (afterSpeech && (this.clipPlaying || this.clipQueue.length || this.voiceAsk)) {
      this.waiting.set(id, ms);
      return;
    }
    const extra = afterSpeech ? Math.max(0, this.spokenUntil - this.d.now()) : 0;
    this.setTimer(id, ms + extra);
  }

  private setTimer(id: TimerId, ms: number): void {
    this.timerH.set(id, this.setT(() => {
      this.timerH.delete(id);
      if (this.closed) return;
      // On a call a re-ask never lands on top of the caller: it waits while they speak and for CALL_REASK_QUIET_MS after.
      // On a call, once the person is reported awake or breathing, no timer carries the call on to the position or compressions.
      // On a call silence never advances the questions: the question is asked once more, then it waits for an answer (the silence
      // watchdog and the caller's own words are what move a call), so a quiet caller is not marched to hand placement.
      if (id === 'answer' && this.transport && (this.agent.coach.phase === 'ASK_RESPONSIVE' || this.agent.coach.phase === 'ASK_BREATHING')) return;
      if (id === 'answer' && this.transport && (this.agent.coach.phase === 'CONSCIOUS' || this.agent.coach.phase === 'RECOVERY')) return;
      if (id === 'answer' && this.transport && (this.callerSpeaking() || this.d.now() - this.lastCallerDoneAt < CALL_REASK_QUIET_MS)) {
        this.setTimer(id, 500);
        return;
      }
      // The confirm window must not close on a reply that is being said or evaluated: a real reply ("yes, he is breathing
      // normally") ends several seconds after the question and is then evaluated (found in rehearsal 2: it lost the race).
      const playedAt = this.agent.confirmation?.playedAt ?? null;
      // Never held past the gate's own TTL: the window cannot outlive the confirmation it belongs to.
      const room = playedAt !== null && this.d.now() + CONFIRM_HOLD_MS - playedAt <= CONFIRM_TTL_MS;
      if (id === 'confirm' && room && this.confirmHolds < MAX_CONFIRM_HOLDS && (this.utter.pending || this.evaluating > 0)) {
        this.confirmHolds++;
        this.setTimer('confirm', CONFIRM_HOLD_MS);
        return;
      }
      if (id === 'answer' && this.freeFlow()) {
        // Re-ask only after REASK_AFTER_SILENCE_MS of real silence: since the end of the last clip, the last word the voice said
        // (its own transcript, not an estimate) and the caller's last words. A caller who is speaking is never talked over.
        const now = this.d.now();
        const since = now - Math.max(this.lastClipEndAt, this.lastVoiceAt, this.lastCallerDoneAt);
        if (this.clipPlaying || this.callerSpeaking() || since < REASK_AFTER_SILENCE_MS) {
          this.setTimer('answer', this.clipPlaying || this.callerSpeaking() ? 1000 : REASK_AFTER_SILENCE_MS - since + 50);
          return;
        }
      }
      if (id === 'confirm') {
        this.confirmHolds = 0;
        this.reAsked = false; // the confirm window lapsed on its own: that stop attempt is over
      }
      this.applyEvent({ type: 'TIMER', id, now: this.d.now() }, 'timer');
    }, ms));
  }

  private releaseWaiting(): void {
    for (const [id, ms] of [...this.waiting]) {
      this.waiting.delete(id);
      this.setTimer(id, ms);
    }
  }

  private clearTimer(id: TimerId): void {
    const h = this.timerH.get(id);
    if (h != null) this.d.timers.clear(h);
    this.timerH.delete(id);
    this.waiting.delete(id);
  }

  // ---------- state, ledger, store ----------

  private stateEvent(): Extract<AgentStreamEvent, { event: 'state' }> {
    const c = this.agent.coach;
    return {
      event: 'state',
      data: { phase: c.phase, step: stepOfPhase(c.phase), counting: c.beatOn, version: this.agent.version, cprMs: cprElapsedMs(c, this.d.now()) },
    };
  }

  private emitState(): void {
    const ev = this.stateEvent();
    const { cprMs: _ignored, ...rest } = ev.data;
    const key = JSON.stringify(rest);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.emit(ev);
  }

  private afterChange(): void {
    const phase = this.agent.coach.phase;
    if (phase !== this.lastPhase) {
      const was = this.lastPhase;
      this.lastPhase = phase;
      if (!isConfirmPhase(phase)) this.clearVoiceAsk();
      // What the voice was asked to say for the old phase is dropped: it is muted until that utterance would have ended or
      // 1.5 s, whichever is sooner, and nothing for the old phase is queued after this (the question lines are refused above).
      if (this.freeFlow() && was !== phase && (was === 'ASK_RESPONSIVE' || was === 'ASK_BREATHING' || was === 'CONSCIOUS' || was === 'POSITION') && !isConfirmPhase(phase)) {
        const left = this.questionHintUntil - this.d.now();
        if (left > 0 && this.sbUp) {
          this.emit({ event: 'mute', data: { ms: Math.min(1500, left) } });
          this.spokenUntil = Math.min(this.spokenUntil, this.d.now());
        }
        this.questionHintUntil = 0;
      }
      if (!isConfirmPhase(phase)) this.confirmHolds = 0;
      // Any way a stop attempt ends (accepted, refused back to compressions, window closed, a button) gives the next one its re-ask.
      if (!isConfirmPhase(phase) && !this.reAsking) this.reAsked = false;
      if (phase === 'RECOVERY' || phase === 'HANDOVER') this.stopFailures = 0;
      if (this.silenced && !isConfirmPhase(phase)) {
        this.endSilence();
        // An accepted stop (or a button stop) ends the mute at once: the browser's own window was counted from the clip's start
        // and would otherwise keep the voice from guiding recovery for 6 to 9 s. A lost sideband keeps its own long mute.
        if ((phase === 'RECOVERY' || phase === 'HANDOVER') && this.sbUp) {
          this.silenceUntil = this.d.now();
          this.emit({ event: 'unmute', data: {} });
        }
      }
      if (!this.closed && this.started) this.armIdle();
      if (this.heldCorrection && !isConfirmPhase(phase)) {
        this.heldCorrection = false;
        // Played after the window, only if compressions go on (a stop was accepted: dropped), and not twice.
        if (phase === 'CPR' && this.clipPlaying?.line !== 'KEEP_GOING' && !this.clipQueue.some((c) => c.line === 'KEEP_GOING')) this.playClip('KEEP_GOING');
      }
      this.armFlow();
      if (this.reaskObsolete()) this.clipQueue = this.clipQueue.filter((c) => c.confirmationId !== undefined || !REASK_CLIPS.includes(c.line));
      if (!this.agent.coach.beatOn) this.instrThisCpr = false;
      if (!guardedPhase(phase)) {
        // Words from before are not judged against the new phase.
        this.outBuf = '';
        if (this.outH != null) this.d.timers.clear(this.outH);
        this.outH = null;
      }
      this.noteGoal();
      this.persist({ kind: 'phase', phase }, this.d.now());
    }
    this.emitState();
  }

  private flushLedger(from: number): void {
    for (const e of this.agent.ledger.slice(from)) {
      const tool = safeToolName(e.tool);
      const superseded = !e.accepted && e.reason === 'stale' && this.serverStartAt !== null && this.d.now() - this.serverStartAt <= 8_000;
      this.pushLedger({ ...e, tool, summary: e.accepted && this.summaryNote ? this.summaryNote : superseded ? `${TOOL_LABEL[tool] ?? 'tool call'} superseded by server start (the model's own late call; the server had already started compressions)` : summaryOf({ ...e, tool }, this.fallbackIntent) });
    }
    // The gate's own ledger is capped too, after the new entries were read.
    if (this.agent.ledger.length > MAX_LEDGER_ENTRIES) this.agent = { ...this.agent, ledger: this.agent.ledger.slice(-MAX_LEDGER_ENTRIES) };
  }

  private pushLedger(v: LedgerView): void {
    v = { ...v, tool: safeToolName(v.tool), summary: v.summary.slice(0, MAX_SUMMARY_CHARS) };
    this.ledgerLog.push(v);
    this.convo('gate', { tool: v.tool, accepted: v.accepted, ...(v.reason ? { reason: v.reason } : {}), summary: v.summary });
    if (this.ledgerLog.length > MAX_LEDGER_ENTRIES) this.ledgerLog.splice(0, this.ledgerLog.length - MAX_LEDGER_ENTRIES);
    this.emit({ event: 'ledger', data: v });
  }

  private sendLive(ev: object): void {
    if (!this.sbUp || !this.sb) return;
    try {
      this.sb.send(ev);
    } catch {
      /* the sideband closing is handled by its own close event */
    }
  }

  private nextCid(): string {
    return `s:agent:${this.d.incidentId}:${this.cidPrefix}:${++this.cid}`;
  }
}

const isConfirmPhase = (p: Phase): boolean => p === 'CONFIRM_BREATHING' || p === 'CONFIRM_AMBULANCE';

/** At least 80% of the words of `said` (and at least two) are words of `question`. */
function mostlyWithin(said: string, question: string): boolean {
  const q = new Set(words(question));
  const w = words(said);
  return w.length >= 1 && (w.length === 1 ? q.has(w[0]!) : w.filter((x) => q.has(x)).length / w.length >= 0.8);
}

/** Every word of `said` is a word of `question`. */
function wordsWithin(said: string, question: string): boolean {
  const q = new Set(words(question));
  const w = words(said);
  return w.length > 0 && w.every((x) => q.has(x));
}

function toVerdict(a: Answer): { verdict: 'clear_yes' | 'clear_no' | 'unclear'; confidence: number } {
  const verdict = a.choice === 'clear_yes' || a.choice === 'clear_no' ? a.choice : 'unclear';
  return { verdict, confidence: Number.isFinite(a.confidence) ? Math.min(1, Math.max(0, a.confidence)) : 0 };
}
