import type { Intent, Lang, LineId, Mode } from './types.js';
import type { NewsLine } from './network.js';

/**
 * The coaching state machine. A pure function of (state, event): it never touches audio,
 * network or clocks itself. The runtime turns its effects into sound, timers and API calls.
 *
 * Safety invariant (tested): once CPR has started, the beat only stops through a confirmed
 * "breathing" or "ambulance here", never through a timeout, a mishearing, silence or an error.
 * A spoken confirmation has to say the thing itself ("breathing normally", "they're here"), and
 * the question is only raised by a phrase that names the crew ("the ambulance is here"):
 * a bare "yes", which is easy to mishear or say in passing, only repeats the question. A tap
 * on the labelled button also confirms.
 */

export type Phase =
  | 'IDLE'
  | 'LISTEN'
  | 'ASK_RESPONSIVE'
  | 'ASK_BREATHING'
  | 'CONSCIOUS'
  | 'POSITION'
  | 'CPR'
  | 'CONFIRM_BREATHING'
  | 'CONFIRM_AMBULANCE'
  | 'RECOVERY'
  | 'HANDOVER';

export type TimerId = 'answer' | 'position' | 'encourage' | 'switch' | 'confirm';

export const TIMINGS = {
  /** Silence after a question before we repeat it (counted from the end of the spoken line). */
  answerMs: 7000,
  /** With no language chosen: how long to listen after the greeting before asking in the default language. */
  listenMs: 4000,
  /** While they are responding: how long before Naadi checks again that they still are. */
  recheckMs: 20000,
  /** Time to get into position after the hand-placement line finishes. */
  positionMs: 4000,
  encourageMs: 18000,
  switchMs: 120000,
  /** How long a "stop" confirmation waits before CPR simply continues. */
  confirmMs: 7000,
  bpm: 110,
} as const;

export type Effect =
  | { type: 'say'; line: LineId; lang: Lang }
  /** Say a question; after it finishes speaking, start the `answer` timer. */
  | { type: 'ask'; line: LineId; lang: Lang; timeoutMs: number }
  | { type: 'timer'; id: TimerId; ms: number; afterSpeech?: boolean }
  | { type: 'clearTimer'; id: TimerId }
  | { type: 'beat'; on: boolean }
  | { type: 'alert' }
  | { type: 'handover' }
  | { type: 'langGrid'; show: boolean }
  | { type: 'record'; kind: RecordKind; detail?: string };

export type RecordKind =
  | 'started'
  | 'language'
  | 'responsive'
  | 'unresponsive'
  | 'breathing_normal'
  | 'not_breathing'
  | 'cpr_started'
  | 'cpr_resumed'
  | 'rescuer_tired'
  | 'rescuer_scared'
  | 'switch_prompt'
  | 'rosc'
  | 'ambulance_arrived'
  | 'confirm_declined';

export type CoachEvent =
  | { type: 'START'; mode: Mode; lang: Lang | null; now: number }
  | { type: 'INTENT'; intent: Intent; source: 'voice' | 'button' | 'network'; now: number }
  /** An update from the rescue network (a helper coming, the hospital ready). Spoken during CPR only; never changes state. */
  | { type: 'NEWS'; line: NewsLine; now: number }
  | { type: 'LANG'; lang: Lang; now: number }
  | { type: 'TIMER'; id: TimerId; now: number }
  /** "Hands ready" button during POSITION. */
  | { type: 'READY'; now: number }
  /** "Start CPR again" from the handover screen, if the crew is not actually taking over. */
  | { type: 'RESUME'; now: number }
  | { type: 'RESET' };

export interface CoachState {
  phase: Phase;
  mode: Mode;
  lang: Lang;
  /** Language was chosen by the person or detected from speech (not just a default). */
  langLocked: boolean;
  /** Times the current question has been asked without an answer. */
  unanswered: number;
  startedAt: number | null;
  recognizedAt: number | null;
  cprStartedAt: number | null;
  /** Start of the current continuous beat, for total CPR time. */
  beatSince: number | null;
  cprMs: number;
  tiredCount: number;
  switchPrompts: number;
  encourageIdx: number;
  roscAt: number | null;
  ambulanceAt: number | null;
  beatOn: boolean;
  /** A bare spoken "yes" to the current stop question, which asks it again once. */
  confirmNudged: boolean;
}

export function initialState(lang: Lang = 'en'): CoachState {
  return {
    phase: 'IDLE',
    mode: 'live',
    lang,
    langLocked: false,
    unanswered: 0,
    startedAt: null,
    recognizedAt: null,
    cprStartedAt: null,
    beatSince: null,
    cprMs: 0,
    tiredCount: 0,
    switchPrompts: 0,
    encourageIdx: 0,
    roscAt: null,
    ambulanceAt: null,
    beatOn: false,
    confirmNudged: false,
  };
}

export interface Step {
  state: CoachState;
  effects: Effect[];
}

const ENCOURAGE: LineId[] = ['ENCOURAGE_1', 'ENCOURAGE_2', 'ENCOURAGE_3'];

function ask(s: CoachState, line: LineId): Effect {
  return { type: 'ask', line, lang: s.lang, timeoutMs: TIMINGS.answerMs };
}
function say(s: CoachState, line: LineId): Effect {
  return { type: 'say', line, lang: s.lang };
}

function stopBeat(s: CoachState, now: number): CoachState {
  if (!s.beatOn) return s;
  const add = s.beatSince != null ? Math.max(0, now - s.beatSince) : 0;
  return { ...s, beatOn: false, beatSince: null, cprMs: s.cprMs + add };
}

function enterAskResponsive(s: CoachState): Step {
  const st = { ...s, phase: 'ASK_RESPONSIVE' as const, unanswered: 0 };
  return { state: st, effects: [ask(st, 'ASK_RESPONSIVE')] };
}

function enterAskBreathing(s: CoachState, record: Effect[] = []): Step {
  const st = { ...s, phase: 'ASK_BREATHING' as const, unanswered: 0 };
  return { state: st, effects: [{ type: 'clearTimer', id: 'answer' }, ...record, ask(st, 'ASK_BREATHING')] };
}

function enterPosition(s: CoachState, now: number, record: Effect[] = []): Step {
  const st: CoachState = { ...s, phase: 'POSITION', unanswered: 0, recognizedAt: s.recognizedAt ?? now };
  const isResume = s.cprStartedAt != null;
  const effects: Effect[] = [{ type: 'clearTimer', id: 'answer' }, ...record];
  if (!isResume) {
    effects.push({ type: 'alert' });
    effects.push(say(st, st.mode === 'practice' ? 'ALERT_PRACTICE' : 'ALERT'));
    effects.push(say(st, 'POSITION'));
  } else {
    effects.push(say(st, 'RESTART'));
  }
  effects.push({ type: 'timer', id: 'position', ms: isResume ? 0 : TIMINGS.positionMs, afterSpeech: true });
  return { state: st, effects };
}

function enterCpr(s: CoachState, now: number): Step {
  const resumed = s.cprStartedAt != null;
  const st: CoachState = {
    ...s,
    phase: 'CPR',
    beatOn: true,
    beatSince: now,
    cprStartedAt: s.cprStartedAt ?? now,
    roscAt: resumed ? null : s.roscAt,
  };
  return {
    state: st,
    effects: [
      { type: 'clearTimer', id: 'position' },
      { type: 'beat', on: true },
      { type: 'record', kind: resumed ? 'cpr_resumed' : 'cpr_started' },
      say(st, 'START'),
      { type: 'timer', id: 'encourage', ms: TIMINGS.encourageMs },
      { type: 'timer', id: 'switch', ms: TIMINGS.switchMs },
    ],
  };
}

function enterHandover(s: CoachState, now: number): Step {
  const stopped = stopBeat(s, now);
  const st: CoachState = { ...stopped, phase: 'HANDOVER', ambulanceAt: now };
  return {
    state: st,
    effects: [
      { type: 'clearTimer', id: 'answer' },
      { type: 'clearTimer', id: 'encourage' },
      { type: 'clearTimer', id: 'switch' },
      { type: 'clearTimer', id: 'confirm' },
      { type: 'clearTimer', id: 'position' },
      ...(s.beatOn ? [{ type: 'beat', on: false } as Effect] : []),
      { type: 'record', kind: 'ambulance_arrived' },
      say(st, 'HANDOVER'),
      { type: 'handover' },
    ],
  };
}

function enterConfirm(s: CoachState, phase: 'CONFIRM_BREATHING' | 'CONFIRM_AMBULANCE'): Step {
  const st: CoachState = { ...s, phase, confirmNudged: false };
  return {
    state: st,
    effects: [
      { type: 'clearTimer', id: 'encourage' },
      { type: 'clearTimer', id: 'confirm' },
      say(st, phase),
      { type: 'timer', id: 'confirm', ms: TIMINGS.confirmMs, afterSpeech: true },
    ],
  };
}

function backToCpr(s: CoachState, declined: boolean): Step {
  const st: CoachState = { ...s, phase: 'CPR', confirmNudged: false };
  return {
    state: st,
    effects: [
      { type: 'clearTimer', id: 'confirm' },
      ...(declined ? [{ type: 'record', kind: 'confirm_declined' } as Effect] : []),
      say(st, 'KEEP_GOING'),
      { type: 'timer', id: 'encourage', ms: TIMINGS.encourageMs },
    ],
  };
}

/** Normalise intents per question: "breathing" answers yes to "are they breathing?". */
function answerFor(phase: Phase, intent: Intent): 'yes' | 'no' | 'unsure' | null {
  if (intent === 'YES') return 'yes';
  if (intent === 'NO') return 'no';
  if (intent === 'UNSURE') return 'unsure';
  if (phase === 'ASK_BREATHING' || phase === 'CONFIRM_BREATHING') {
    if (intent === 'BREATHING') return 'yes';
    if (intent === 'NOT_BREATHING') return 'no';
  }
  return null;
}

export function step(s: CoachState, e: CoachEvent): Step {
  if (e.type === 'RESET') return { state: initialState(s.lang), effects: [{ type: 'beat', on: false }] };

  if (e.type === 'RESUME') {
    if (s.phase !== 'HANDOVER' && s.phase !== 'RECOVERY') return { state: s, effects: [] };
    return enterPosition({ ...s, ambulanceAt: null }, e.now, [{ type: 'record', kind: 'not_breathing', detail: 'resumed by rescuer' }]);
  }

  if (e.type === 'LANG') {
    const st = { ...s, lang: e.lang, langLocked: true };
    const effects: Effect[] = [{ type: 'langGrid', show: false }, { type: 'record', kind: 'language', detail: e.lang }];
    // Re-ask the current question in the new language; CPR prompts continue in it from now on.
    if (s.phase === 'LISTEN') return withPrefix(enterAskResponsive(st), [...effects, { type: 'clearTimer', id: 'answer' }]);
    if (s.phase === 'ASK_RESPONSIVE') effects.push({ type: 'clearTimer', id: 'answer' }, ask(st, 'ASK_RESPONSIVE'));
    if (s.phase === 'ASK_BREATHING') effects.push({ type: 'clearTimer', id: 'answer' }, ask(st, 'ASK_BREATHING'));
    if (s.phase === 'CPR') effects.push(say(st, 'KEEP_GOING'));
    return { state: st, effects };
  }

  // The network can only report the ambulance's arrival, and only the rescuer can confirm it.
  // It only matters while the beat runs: before CPR or after it stopped, the screen shows it anyway.
  if (e.type === 'INTENT' && e.source === 'network' && (e.intent !== 'AMBULANCE' || s.phase !== 'CPR')) return { state: s, effects: [] };

  if (e.type === 'NEWS') {
    // Each update ends with "keep pushing", so it only makes sense while the beat runs.
    return { state: s, effects: s.phase === 'CPR' ? [say(s, e.line)] : [] };
  }

  switch (s.phase) {
    case 'IDLE': {
      if (e.type !== 'START') return { state: s, effects: [] };
      const base: CoachState = {
        ...initialState(e.lang ?? s.lang),
        mode: e.mode,
        langLocked: e.lang != null,
        startedAt: e.now,
      };
      const rec: Effect = { type: 'record', kind: 'started', detail: e.mode };
      if (e.lang == null) {
        // Language unknown: greet once in the screen's language with the language list showing,
        // listen to the first words and detect the language from them. Silence moves on quickly.
        const st = { ...base, phase: 'LISTEN' as const };
        return {
          state: st,
          effects: [rec, { type: 'langGrid', show: true }, { type: 'ask', line: 'GREETING', lang: st.lang, timeoutMs: TIMINGS.listenMs }],
        };
      }
      return withPrefix(enterAskResponsive({ ...base, phase: 'ASK_RESPONSIVE' }), [rec, say(base, 'GREETING')]);
    }

    case 'LISTEN': {
      if (e.type === 'TIMER' && e.id === 'answer') {
        // Nobody spoke or we couldn't tell the language: offer the language grid and move on to
        // the first check anyway, so silence leads towards CPR rather than waiting forever.
        return withPrefix(enterAskResponsive(s), [{ type: 'langGrid', show: true }]);
      }
      if (e.type === 'INTENT') {
        // First words already say what happened ("she's not breathing"): go straight on.
        if (e.intent === 'NOT_BREATHING') return enterPosition(s, e.now, [{ type: 'langGrid', show: false }, { type: 'record', kind: 'not_breathing' }]);
        // Before CPR, a word about the ambulance ("call the ambulance") is not a reason to stop coaching.
        return withPrefix(enterAskResponsive(s), [{ type: 'clearTimer', id: 'answer' }, { type: 'langGrid', show: false }]);
      }
      return { state: s, effects: [] };
    }

    case 'ASK_RESPONSIVE': {
      if (e.type === 'TIMER' && e.id === 'answer') {
        if (s.unanswered === 0) return { state: { ...s, unanswered: 1 }, effects: [ask(s, 'ASK_RESPONSIVE')] };
        // Still no answer: treat as not responding, per telephone-CPR guidance.
        return enterAskBreathing(s, [{ type: 'record', kind: 'unresponsive', detail: 'no answer' }]);
      }
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      if (e.intent === 'NOT_BREATHING') return enterPosition(s, e.now, [{ type: 'record', kind: 'not_breathing' }]);
      if (e.intent === 'REPEAT') return { state: s, effects: [{ type: 'clearTimer', id: 'answer' }, ask(s, 'ASK_RESPONSIVE')] };
      const a = answerFor(s.phase, e.intent);
      if (a === 'yes') {
        const st = { ...s, phase: 'CONSCIOUS' as const };
        return {
          state: st,
          effects: [
            { type: 'clearTimer', id: 'answer' },
            { type: 'record', kind: 'responsive' },
            say(st, 'CONSCIOUS'),
            // A misheard "yes" must not park the coach here: check again soon.
            { type: 'timer', id: 'answer', ms: TIMINGS.recheckMs, afterSpeech: true },
          ],
        };
      }
      if (a === 'no' || a === 'unsure') return enterAskBreathing(s, [{ type: 'record', kind: 'unresponsive', detail: a }]);
      return { state: s, effects: [] };
    }

    case 'ASK_BREATHING': {
      if (e.type === 'TIMER' && e.id === 'answer') {
        if (s.unanswered === 0) return { state: { ...s, unanswered: 1 }, effects: [ask(s, 'ASK_BREATHING')] };
        return enterPosition(s, e.now, [{ type: 'record', kind: 'not_breathing', detail: 'no answer' }]);
      }
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      if (e.intent === 'REPEAT') return { state: s, effects: [{ type: 'clearTimer', id: 'answer' }, ask(s, 'ASK_BREATHING')] };
      const a = answerFor(s.phase, e.intent);
      if (a === 'yes') {
        const st = { ...s, phase: 'RECOVERY' as const };
        return { state: st, effects: [{ type: 'clearTimer', id: 'answer' }, { type: 'record', kind: 'breathing_normal' }, say(st, 'RECOVERY')] };
      }
      // "No" and "not sure" both mean start CPR: an untrained eye can't tell gasping from breathing.
      if (a === 'no' || a === 'unsure') return enterPosition(s, e.now, [{ type: 'record', kind: 'not_breathing', detail: a }]);
      return { state: s, effects: [] };
    }

    case 'CONSCIOUS': {
      // Time to check again: are they still responding? Silence then leads to CPR as usual.
      if (e.type === 'TIMER' && e.id === 'answer') return enterAskResponsive(s);
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      if (e.intent === 'NOT_BREATHING') return enterPosition(s, e.now, [{ type: 'record', kind: 'not_breathing' }]);
      if (e.intent === 'NO' || e.intent === 'UNSURE') return enterAskBreathing(s, [{ type: 'record', kind: 'unresponsive', ...(e.intent === 'UNSURE' ? { detail: 'unsure' } : {}) }]);
      if (e.intent === 'AMBULANCE') return enterHandover(s, e.now);
      if (e.intent === 'REPEAT') return { state: s, effects: [say(s, 'CONSCIOUS')] };
      return { state: s, effects: [] };
    }

    case 'POSITION': {
      if ((e.type === 'TIMER' && e.id === 'position') || e.type === 'READY') return enterCpr(s, e.now);
      if (e.type === 'INTENT') {
        if (e.intent === 'YES') return enterCpr(s, e.now);
        if (e.intent === 'REPEAT') return { state: s, effects: [say(s, 'POSITION')] };
      }
      return { state: s, effects: [] };
    }

    case 'CPR': {
      if (e.type === 'TIMER') {
        if (e.id === 'encourage') {
          const line = ENCOURAGE[s.encourageIdx % ENCOURAGE.length]!;
          return {
            state: { ...s, encourageIdx: s.encourageIdx + 1 },
            effects: [say(s, line), { type: 'timer', id: 'encourage', ms: TIMINGS.encourageMs }],
          };
        }
        if (e.id === 'switch') {
          return {
            state: { ...s, switchPrompts: s.switchPrompts + 1 },
            effects: [{ type: 'record', kind: 'switch_prompt' }, say(s, 'SWITCH'), { type: 'timer', id: 'switch', ms: TIMINGS.switchMs }],
          };
        }
        return { state: s, effects: [] };
      }
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      switch (e.intent) {
        case 'TIRED':
          // The reply asks them to switch, so it counts as a switch prompt too.
          return {
            state: { ...s, tiredCount: s.tiredCount + 1, switchPrompts: s.switchPrompts + 1 },
            effects: [{ type: 'record', kind: 'rescuer_tired' }, { type: 'record', kind: 'switch_prompt', detail: 'tired' }, say(s, 'TIRED')],
          };
        case 'SCARED':
          // Reassure without touching the beat: fear is the commonest reason people stop.
          return { state: s, effects: [{ type: 'record', kind: 'rescuer_scared' }, say(s, 'SCARED')] };
        case 'BREATHING':
          return enterConfirm(s, 'CONFIRM_BREATHING');
        case 'AMBULANCE':
          return enterConfirm(s, 'CONFIRM_AMBULANCE');
        case 'REPEAT':
          return { state: s, effects: [say(s, 'START')] };
        default:
          // YES, NO, UNSURE, NOT_BREATHING: nothing to change, keep the beat going.
          return { state: s, effects: [] };
      }
    }

    case 'CONFIRM_BREATHING':
    case 'CONFIRM_AMBULANCE': {
      if (e.type === 'TIMER') {
        if (e.id === 'confirm') return backToCpr(s, true);
        if (e.id === 'switch') return { state: s, effects: [{ type: 'timer', id: 'switch', ms: 10000 }] };
        return { state: s, effects: [] };
      }
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      const wanted: Intent = s.phase === 'CONFIRM_BREATHING' ? 'BREATHING' : 'AMBULANCE';
      // What counts: the rescuer saying the thing itself, or tapping its labelled button.
      // The network can raise the question but never answer it.
      // A bare "they're here" / "Papa aa gaye" (ARRIVED, no crew word) confirms nothing: it could be
      // anyone. The question names the ambulance, so only the ambulance, doctors or crew arriving counts.
      const confirmed = e.source !== 'network' && (e.intent === wanted || (e.intent === 'YES' && e.source === 'button'));
      if (confirmed) {
        if (s.phase === 'CONFIRM_AMBULANCE') return enterHandover(s, e.now);
        const stopped = stopBeat(s, e.now);
        const st: CoachState = { ...stopped, phase: 'RECOVERY', roscAt: e.now, confirmNudged: false };
        return {
          state: st,
          effects: [
            { type: 'clearTimer', id: 'confirm' },
            { type: 'clearTimer', id: 'encourage' },
            { type: 'clearTimer', id: 'switch' },
            { type: 'beat', on: false },
            { type: 'record', kind: 'rosc' },
            say(st, 'RECOVERY'),
          ],
        };
      }
      if (e.intent === 'YES' && e.source === 'voice') {
        // A bare "yes" is too easy to mishear: ask once more, naming what to say. The beat runs on.
        if (s.confirmNudged) return { state: s, effects: [] };
        const st = { ...s, confirmNudged: true };
        return { state: st, effects: [{ type: 'clearTimer', id: 'confirm' }, say(st, s.phase), { type: 'timer', id: 'confirm', ms: TIMINGS.confirmMs, afterSpeech: true }] };
      }
      const a = answerFor(s.phase, e.intent);
      if (a === 'no' || a === 'unsure' || e.intent === 'NOT_BREATHING' || e.intent === 'TIRED') return backToCpr(s, true);
      if (e.intent === 'AMBULANCE' && e.source !== 'network' && s.phase === 'CONFIRM_BREATHING') return enterConfirm(s, 'CONFIRM_AMBULANCE');
      return { state: s, effects: [] };
    }

    case 'RECOVERY': {
      if (e.type !== 'INTENT') return { state: s, effects: [] };
      // Only an explicit "not breathing" (or the button) restarts CPR on someone who was breathing.
      // A plain "no", "not yet" or "the ambulance hasn't arrived" says nothing about their breathing.
      if (e.intent === 'NOT_BREATHING') return enterPosition(s, e.now, [{ type: 'record', kind: 'not_breathing', detail: 'stopped again' }]);
      if (e.intent === 'AMBULANCE') return enterHandover(s, e.now);
      if (e.intent === 'REPEAT') return { state: s, effects: [say(s, 'RECOVERY')] };
      return { state: s, effects: [] };
    }

    case 'HANDOVER':
      return { state: s, effects: [] };
  }
}

function withPrefix(st: Step, prefix: Effect[]): Step {
  return { state: st.state, effects: [...prefix, ...st.effects] };
}

/** Total time the beat has run, including the current stretch. */
export function cprElapsedMs(s: CoachState, now: number): number {
  return s.cprMs + (s.beatOn && s.beatSince != null ? Math.max(0, now - s.beatSince) : 0);
}

export type StepName = 'check' | 'alert' | 'hands' | 'push' | 'handover';
export function stepOf(phase: Phase): StepName {
  switch (phase) {
    case 'IDLE':
    case 'LISTEN':
    case 'ASK_RESPONSIVE':
    case 'ASK_BREATHING':
    case 'CONSCIOUS':
      return 'check';
    case 'POSITION':
      return 'hands';
    case 'CPR':
    case 'CONFIRM_BREATHING':
    case 'CONFIRM_AMBULANCE':
    case 'RECOVERY':
      return 'push';
    case 'HANDOVER':
      return 'handover';
  }
}
