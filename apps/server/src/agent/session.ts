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
import { RELEASE_INSTRUCTION, SILENT_INSTRUCTION, STOP_NOW_INSTRUCTION, buildSessionConfig, readExactly, replyQuestion, situationQuestion, thinkingFor } from './prompts.js';
import { guardClaims } from './claims.js';
import { ECHO_WINDOW_MS, TRANSCRIPT_LAG_MS, Utterances, isEcho, words, type Utterance } from './utterances.js';
import type { IncidentEventBody } from '../store.js';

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
const CONFIRM_HOLD_MS = 1500;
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
export type ButtonAction = 'breathing' | 'crew' | 'not_breathing' | 'ready' | 'resume' | 'reset';
/** Reasons the session itself adds to the gate's `RefusalReason`s. */
export type SessionRefusal = 'caller_still_speaking' | 'handled_by_fallback';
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
  | { event: 'ledger'; data: LedgerView }
  | { event: 'ended'; data: { reason: string } };

export interface AgentTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface AgentSessionDeps {
  incidentId: string;
  lang: 'en' | 'hi';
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

const COUNT_WORDS = ['one', 'two', 'three', 'four', 'एक', 'दो', 'तीन', 'चार'];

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
};

type Answer = { choice: string; confidence: number };
type StopOutcome = { accepted: boolean; reason?: RefusalReason; pointToButtons?: boolean };

export class AgentSession {
  readonly ledgerLog: LedgerView[] = [];

  private agent: AgentState;
  private sb: LiveSideband | null = null;
  private started = false;
  private closed = false;
  private expectedClose = false;
  private sbUp = false;
  private sbLost = false;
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

  private readonly records: HandoverEvent[] = [];
  private readonly timerH = new Map<TimerId, unknown>();
  private readonly waiting = new Map<TimerId, number>();
  private clipQueue: Array<{ line: LineId; lang: Lang; confirmationId?: number }> = [];
  private clipPlaying: { line: LineId; h: unknown; text: string; entry: { text: string; at: number; end: number | null } } | null = null;

  private lastKey = '';
  private lastPhase: Phase = 'IDLE';
  private cid = 0;

  constructor(private readonly d: AgentSessionDeps) {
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

  /** The clip the browser is playing now, for tests and the stream. */
  get playingClip(): LineId | null {
    return this.clipPlaying?.line ?? null;
  }

  /** What a stream that (re)connects needs first. */
  snapshot(): AgentStreamEvent[] {
    return [this.stateEvent(), { event: 'listening', data: { status: this.live ? this.listening : 'agent_down' } }];
  }

  // ---------- lifecycle ----------

  async start(sdp: string, opts: { cprRunning?: boolean } = {}): Promise<string> {
    if (this.started) throw new Error('session already started');
    this.started = true;
    try {
      return await this.connect(sdp, true, opts.cprRunning === true);
    } catch (err) {
      if (!this.closed) this.started = false;
      throw err;
    }
  }

  /**
   * A new Live session for an incident whose Live session ended or was lost. The machine, its timers, the case
   * file and the ledger carry on unchanged: only the AI voice and listening come back.
   */
  async revive(sdp: string): Promise<string> {
    if (!this.started || this.closed || this.live) throw new Error('nothing to revive');
    return this.connect(sdp, false);
  }

  private async connect(sdp: string, first: boolean, cprRunning = false): Promise<string> {
    let created: { id: string; sdp: string };
    created = await this.d.openai.createWebrtcSession(buildSessionConfig(this.d.lang, this.d.brainModel ?? DEFAULT_BRAIN_MODEL), sdp);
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
      sb.onEvent((ev) => this.onLiveEvent(ev));
      sb.onClose(() => this.onSidebandClose());
      if (first) this.persist({ kind: 'lang', lang: this.d.lang }, this.d.now());
      if (this.closed) throw new Error('incident gone');
      this.listening = 'on';
      this.emit({ event: 'listening', data: { status: 'on' } });
      if (first && cprRunning) this.startRunning();
      else if (first) this.applyEvent({ type: 'START', mode: 'practice', lang: this.d.lang, now: this.d.now() }, 'user');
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
      this.applyEvent({ type: 'START', mode: 'practice', lang: this.d.lang, now: this.d.now() }, 'user');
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
    if (!sent) {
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
    void reason;
    this.liveEnded = true;
    const t = this.d.timers;
    for (const h of [this.flushH, this.outH, this.limitH, this.idleH, ...this.respTimers.values()]) {
      if (h != null) t.clear(h);
    }
    this.flushH = this.outH = this.limitH = this.idleH = null;
    this.respTimers.clear();
    this.outBuf = '';
    this.releaseWaiters(false);
    this.endOpenAI();
    this.setListening('agent_down');
  }

  /** Ends everything: the incident is gone, or the server is shutting down, or the session was replaced. */
  close(reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.expectedClose = true;
    const t = this.d.timers;
    for (const h of [this.flushH, this.outH, this.limitH, this.idleH, this.clipPlaying?.h, ...this.respTimers.values(), ...this.timerH.values()]) {
      if (h != null) t.clear(h);
    }
    this.respTimers.clear();
    this.timerH.clear();
    this.waiting.clear();
    this.clipQueue = [];
    this.clipPlaying = null;
    this.releaseWaiters(false);
    this.endOpenAI();
    if (this.started) this.emit({ event: 'ended', data: { reason } });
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
      if (this.closed || !this.started) return;
      this.notePlayedNow(confirmationId);
    });
  }

  private notePlayedNow(confirmationId: number): void {
    const before = this.agent;
    this.agent = notePlayed(this.agent, confirmationId, this.d.now());
    const text = this.confirmText.get(confirmationId);
    if (text && this.agent !== before) this.lastConfirm = { text, at: this.d.now() };
  }

  onClipEnded(line: LineId): void {
    this.guarded(() => {
      if (this.closed || !this.started) return;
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

  private onLiveEvent(ev: any): void {
    if (this.closed || this.liveEnded) return;
    try {
      const type = ev && typeof ev === 'object' ? ev.type : null;
      if (this.d.trace && !(typeof type === 'string' && /audio\.(append|delta)$/.test(type))) this.d.trace({ t: this.d.now(), ...(ev && typeof ev === 'object' ? ev : { ev }) });
      if (type === 'session.input_transcript.delta') this.onInputDelta(ev);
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

  private onSidebandClose(): void {
    if (this.expectedClose || this.closed) return;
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
    this.setListening('agent_down');
  }

  private setListening(status: ListeningStatus): void {
    if (this.listening === status) return;
    this.listening = status;
    this.emit({ event: 'listening', data: { status } });
  }

  /** The agent answered (a tool call or speech). It answers one utterance: only that one's timer is cancelled. */
  private agentResponded(seq: number | undefined): void {
    const h = seq === undefined ? undefined : this.respTimers.get(seq);
    if (h !== undefined) {
      this.d.timers.clear(h);
      this.respTimers.delete(seq!);
    }
    if (this.listening === 'agent_down' && this.sbUp) this.setListening('on');
  }

  // ----- caller speech

  private onInputDelta(ev: any): void {
    // A blank or non-text delta is not a word: it must not move the utterance, the idle clock or the flush timer.
    if (typeof ev.delta !== 'string' || ev.delta.trim() === '') return;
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
    this.persist({ kind: 'utterance', text: u.text.slice(0, 500), lang: this.d.lang, source: 'voice', intent: null }, this.d.now());
    this.fallbackArgs.set(cur.seq, { text: u.text, echo });
    if (this.fallbackArgs.size > 50) this.fallbackArgs.delete(this.fallbackArgs.keys().next().value!);
    this.armFallback(cur.seq);
    this.serverTurn(this.lastUtt!);
  }

  /**
   * True when the reply is, in substance, the confirming question's own clip heard back: it repeats at least half of the
   * question's words (or six or more words that are all the question's), after normalising case and punctuation. The
   * question's text is the line from lines.ts in the session language.
   */
  private echoesOpenQuestion(text: string): boolean {
    const conf = this.agent.confirmation;
    if (!conf || !isConfirmPhase(this.agent.coach.phase)) return false;
    const q = words(lineText(this.d.lang, askLine(conf.kind)));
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
    this.setListening('agent_down');
    if (echo) return; // never feed the fallback the coach's own voice
    const match = matchIntent(text, this.d.lang);
    if (!match) return;
    // A guess is never evidence for a stop (the gate's rule), and the fallback must not be a way round it: a hedged
    // sentence that would confirm breathing or the crew's arrival is not fed to the machine, only ledgered as refused.
    if (isHedged(text) && (match.intent === 'BREATHING' || match.intent === 'AMBULANCE' || match.intent === 'ARRIVED')) {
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

  private onOutputDelta(ev: any): void {
    if (typeof ev.delta !== 'string') return;
    void this.providerSpeechAt(ev, this.d.now()); // the voice's own deltas calibrate the same clock
    this.agentResponded(this.lastUtt?.seq);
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
    const hit = guardClaims(text, this.d.lang);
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
    const v = guardSpeech(text.trim(), this.d.lang, phase);
    if (v.ok) return;
    const now = this.d.now();
    if (now < this.guardUntil) return; // already corrected this stretch of speech
    this.guardUntil = now + GUARD_MUTE_MS;
    this.outBuf = '';
    this.emit({ event: 'mute', data: { ms: GUARD_MUTE_MS } });
    this.emit({ event: 'play', data: { line: 'KEEP_GOING', lang: this.d.lang } });
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: STOP_NOW_INSTRUCTION });
    this.pushLedger({
      at: now, version: this.agent.version, tool: 'voice_guard', accepted: false,
      phaseBefore: phase, phaseAfter: this.agent.coach.phase,
      summary: `voice said "${v.hit ?? 'something to stop'}" while compressions run: muted it and told the caller to keep pushing`,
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
    // The version this call was generated for: that of its own delegation, not whatever is current now.
    const d = this.delegations.get(delegationId);
    // An unknown or forgotten delegation cannot be checked: refused as stale (fail closed).
    if (!d || d.tainted) {
      this.refuseHere(callId, name, 'stale', `${TOOL_LABEL[safeToolName(name)] ?? 'tool call'} refused: the situation had moved on`);
      return;
    }
    if (this.fallbackSeqs.has(d.seq)) {
      this.refuseHere(callId, name, 'handled_by_fallback', `${TOOL_LABEL[safeToolName(name)] ?? 'tool call'} refused: the keyword fallback already handled what the caller said`);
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
    // Only the declared fields are passed on, so nothing else the model wrote reaches the gate.
    let call: unknown;
    switch (name) {
      case 'record':
        if (this.agent.facts.length >= MAX_FACTS) {
          this.refuseHere(callId, name, 'bad_arguments', 'note refused: the case file is full');
          return;
        }
        call = { tool: name, fact: args.fact };
        break;
      case 'report_responsive': call = { tool: name, answer: args.answer }; break;
      case 'report_breathing': call = { tool: name, answer: args.answer }; break;
      case 'ask_stop_confirmation': call = { tool: name, kind: args.kind }; break;
      case 'start_compressions': case 'restart_cpr': call = { tool: name }; break;
      case 'stop_cpr': {
        const stop = await this.stopCall(args.kind, d);
        // A stop may only rest on a COMPLETED reply that is still the latest thing the caller said.
        if (stop === null) {
          this.refuseHere(callId, name, 'caller_still_speaking', 'stop refused: the caller is still speaking');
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
    const asked = name === 'ask_stop_confirmation' && r.outcome.accepted ? this.agent.confirmation?.id : undefined;
    this.runEffects(r.effects, asked);
    this.afterChange();
    const out: Record<string, unknown> = r.outcome.accepted ? { ok: true } : { ok: false, reason: r.outcome.reason };
    if (r.outcome.pointToButtons) out.use_buttons = true;
    this.replyToModel(callId, out);
    // The model has now been told an accepted outcome, so this delegation's next call is computed against this state.
    if (r.outcome.accepted) d.version = this.agent.version;
  }

  private replyToModel(callId: string, out: Record<string, unknown>): void {
    this.sendLive({ type: 'response.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(out) } });
    this.sendLive({ type: 'response.create' });
  }

  /** A refusal the session itself makes (the gate is not asked): written to the ledger and told to the model. */
  private refuseHere(callId: string, tool: string, reason: AnyRefusal, summary: string): void {
    this.pushLedger({
      at: this.d.now(), version: this.agent.version, tool, accepted: false, reason,
      phaseBefore: this.agent.coach.phase, phaseAfter: this.agent.coach.phase, summary,
    });
    this.replyToModel(callId, { ok: false, reason });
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
        const asked = lineText(this.d.lang, askLine(kind as StopKind));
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
    return { call: { tool: 'stop_cpr', kind, reply: { text: u.text.slice(0, 500), at: u.at, seq: u.seq, fromCaller: u.fromCaller, verdict, confidence } }, version };
  }

  // ---------- the server's own checks: starting and stopping ----------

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
    } else if (PRE_CPR.includes(phase)) void this.serverStart(u).catch((e) => this.serverFailed('start', e));
    else if (phase === 'CPR') this.serverAsk(u);
  }

  /**
   * Compressions are running and the caller says breathing or the crew: the server asks the confirming question itself,
   * at once, instead of waiting for the backend model (about 3 s in the rehearsals). Only the question: the stop still needs
   * the played question, a clear yes that names the thing, and everything else the gate asks for.
   */
  private serverAsk(u: NonNullable<AgentSession['lastUtt']>): void {
    if (isHedged(u.text)) return;
    const intent = matchIntent(u.text, this.d.lang)?.intent;
    const kind: StopKind | null = intent === 'BREATHING' ? 'breathing' : intent === 'AMBULANCE' ? 'crew' : null;
    if (!kind) return;
    const out = this.serverTool({ tool: 'ask_stop_confirmation', kind }, 'server check: the caller said ' + (kind === 'breathing' ? 'they are breathing' : 'the crew is here') + ', confirming question asked, compressions continue');
    if (!out.accepted) return;
    // The server has this utterance: the keyword fallback must not also act on it.
    const h = this.respTimers.get(u.seq);
    if (h !== undefined) {
      this.d.timers.clear(h);
      this.respTimers.delete(u.seq);
    }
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
    this.clipQueue.push({ line, lang: this.d.lang });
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

  private async serverStart(u: NonNullable<AgentSession['lastUtt']>): Promise<void> {
    let ans = u.eventId ? this.situations.get(u.eventId) : undefined;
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
    const asked = this.confirmText.get(confId) ?? lineText(this.d.lang, askLine(kind));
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
          this.startTimer('answer', e.timeoutMs, true);
          break;
        case 'timer':
          this.startTimer(e.id, e.ms, e.afterSpeech === true);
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

  private say(machineId: LineId, lang: Lang, confirmationId?: number): void {
    // The machine's long confirming lines are replaced by the agent coach's short ones, whoever raised the question.
    const id: LineId = machineId === 'CONFIRM_BREATHING' ? 'ASK_STOP_BREATHING' : machineId === 'CONFIRM_AMBULANCE' ? 'ASK_STOP_CREW' : machineId;
    const text = lineText(lang, id);
    if (confirmationId !== undefined) {
      this.confirmText.set(confirmationId, text);
      if (this.confirmText.size > 20) this.confirmText.delete(this.confirmText.keys().next().value!);
    }
    // A clip counts as coach speech from the moment it plays, not from when it was queued.
    // The keep-going line is always a recorded clip, in every mode: it must not depend on the Live voice speaking.
    // A confirming question is always the recorded clip too: it counts as played only when the browser reports that clip ended.
    const asClip = FIXED_LINES.includes(id) && (this.d.fixedLines === 'clip' || id === 'KEEP_GOING' || id === 'ASK_STOP_BREATHING' || id === 'ASK_STOP_CREW');
    if (!asClip) {
      // Spoken by the voice: roughly how long it takes is a guess.
      this.coachRecent.push({ text, at: this.d.now(), end: this.d.now() + SPOKEN_ESTIMATE_MS });
      if (this.coachRecent.length > 20) this.coachRecent.shift();
    }
    if (!FIXED_LINES.includes(id)) {
      this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
      this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: thinkingFor(lang, text) });
      return;
    }
    if (asClip) {
      const item = { line: id, lang, ...(confirmationId !== undefined ? { confirmationId } : {}) };
      // The stop question goes next, ahead of instructions still waiting (rehearsal 2: it sat behind 20 s of clips).
      if (confirmationId !== undefined) this.clipQueue.unshift(item);
      else this.clipQueue.push(item);
      if (!this.clipPlaying) this.nextClip();
      return;
    }
    this.spokenUntil = this.d.now() + SPOKEN_ESTIMATE_MS;
    this.exactTexts.push({ text, at: this.d.now() });
    if (this.exactTexts.length > 8) this.exactTexts.shift();
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
  }

  private nextClip(): void {
    const c = this.clipQueue.shift();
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
    this.clipPlaying = { line: c.line, h, text, entry };
    // Only a question the agent asked silences the voice; one the machine raised (a button, the network) is just adopted.
    if (c.confirmationId !== undefined && !this.adoptedIds.has(c.confirmationId)) this.beginSilence();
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

  private endSilence(): void {
    if (!this.silenced) return;
    this.silenced = false;
    if (this.silenceH != null) this.d.timers.clear(this.silenceH);
    this.silenceH = null;
    this.sendLive({ type: 'session.instructions.append', delegation_id: null, content: RELEASE_INSTRUCTION });
  }

  /** What to tell the voice after a server check. Held until any mute has ended, so the browser does not swallow it. */
  private hint(text: string): void {
    const send = () => this.sendLive({ type: 'session.thinking.append', delegation_id: null, content: thinkingFor(this.d.lang, text) });
    const wait = this.silenceUntil - this.d.now();
    if (wait > 0) this.setT(send, wait + 100);
    else send();
  }

  private finishClip(ended: boolean): void {
    if (this.clipPlaying) {
      this.d.timers.clear(this.clipPlaying.h);
      // The 8 seconds of possible echo run from when the clip ended.
      this.clipPlaying.entry.end = this.d.now();
      if (ended) this.clipPlaying.entry.at = this.d.now();
    }
    this.clipPlaying = null;
    this.nextClip();
  }

  private startTimer(id: TimerId, ms: number, afterSpeech: boolean): void {
    this.clearTimer(id);
    if (afterSpeech && (this.clipPlaying || this.clipQueue.length)) {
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
      if (id === 'confirm') this.confirmHolds = 0;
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
      this.lastPhase = phase;
      if (!isConfirmPhase(phase)) this.confirmHolds = 0;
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
      if (!guardedPhase(phase)) {
        // Words from before are not judged against the new phase.
        this.outBuf = '';
        if (this.outH != null) this.d.timers.clear(this.outH);
        this.outH = null;
      }
      this.persist({ kind: 'phase', phase }, this.d.now());
    }
    this.emitState();
  }

  private flushLedger(from: number): void {
    for (const e of this.agent.ledger.slice(from)) {
      const tool = safeToolName(e.tool);
      this.pushLedger({ ...e, tool, summary: e.accepted && this.summaryNote ? this.summaryNote : summaryOf({ ...e, tool }, this.fallbackIntent) });
    }
    // The gate's own ledger is capped too, after the new entries were read.
    if (this.agent.ledger.length > MAX_LEDGER_ENTRIES) this.agent = { ...this.agent, ledger: this.agent.ledger.slice(-MAX_LEDGER_ENTRIES) };
  }

  private pushLedger(v: LedgerView): void {
    v = { ...v, tool: safeToolName(v.tool), summary: v.summary.slice(0, MAX_SUMMARY_CHARS) };
    this.ledgerLog.push(v);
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
