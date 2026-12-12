import type { Phase } from './machine.js';

/**
 * When to say "I didn't catch that". Pure and separate from the state machine: it only decides
 * whether to speak one short reply, and never changes the phase, the timers or the beat.
 *
 * - While a question is open (is she responding? is she breathing?), one reply per question.
 * - During CPR (including the stop-confirmation questions), at most one per gap.
 * - Never while Naadi is already speaking, so it can't talk over a cue.
 */
export const NO_MATCH_CPR_GAP_MS = 20_000;

export interface NoMatchInput {
  phase: Phase;
  /** Bumps every time the phase changes, so each question counts once. */
  episode: number;
  now: number;
  /** True while Naadi's own voice is playing. */
  speaking: boolean;
}

export interface NoMatchMemory {
  /** The episode already answered with a reply, for the two opening questions. */
  question: number | null;
  /** When the last reply was spoken. */
  at: number | null;
}

export const NO_MATCH_MEMORY_START: NoMatchMemory = { question: null, at: null };

const OPENING_QUESTIONS: Phase[] = ['ASK_RESPONSIVE', 'ASK_BREATHING'];
const CPR_PHASES: Phase[] = ['CPR', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];

export function decideNoMatch(i: NoMatchInput, m: NoMatchMemory): { reply: boolean; memory: NoMatchMemory } {
  const no = { reply: false, memory: m };
  if (i.speaking) return no;
  if (OPENING_QUESTIONS.includes(i.phase)) {
    if (m.question === i.episode) return no;
    return { reply: true, memory: { question: i.episode, at: i.now } };
  }
  if (CPR_PHASES.includes(i.phase)) {
    if (m.at != null && i.now - m.at < NO_MATCH_CPR_GAP_MS) return no;
    return { reply: true, memory: { question: m.question, at: i.now } };
  }
  return no;
}
