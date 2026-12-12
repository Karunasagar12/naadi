import type { Phase } from './machine.js';

/**
 * When to say "I didn't catch that". Pure and separate from the state machine: it only decides
 * whether to speak one short reply, and never changes the phase, the timers or the beat.
 *
 * - While an opening question is open (is she responding? is she breathing?): one reply per
 *   question, and only once the question has been spoken in full.
 * - During CPR: at most NO_MATCH_CPR_MAX replies per stretch, NO_MATCH_CPR_GAP_MS apart. Most
 *   speech then is not aimed at the coach, and each reply ducks the beat and mutes the mic.
 * - Never in the stop-confirmation questions: the reply would eat their short window.
 * - Never while Naadi is already speaking, so it can't talk over a cue.
 */
export const NO_MATCH_CPR_GAP_MS = 45_000;
export const NO_MATCH_CPR_MAX = 2;

export interface NoMatchInput {
  phase: Phase;
  /** Bumps every time the phase changes, so each question counts once. */
  episode: number;
  /** Bumps every time CPR starts afresh (not when it returns from a stop-confirmation question). */
  stretch: number;
  now: number;
  /** True while Naadi's own voice is playing. */
  speaking: boolean;
  /** True once the open question has been spoken in full (its wait has started). */
  questionSpoken: boolean;
}

export interface NoMatchMemory {
  /** The episode already answered with a reply, for the two opening questions. */
  question: number | null;
  /** When the last CPR-time reply was spoken. */
  at: number | null;
  /** The CPR stretch the count below belongs to. */
  stretch: number | null;
  /** CPR-time replies spoken in that stretch. */
  count: number;
}

export const NO_MATCH_MEMORY_START: NoMatchMemory = { question: null, at: null, stretch: null, count: 0 };

const OPENING_QUESTIONS: Phase[] = ['ASK_RESPONSIVE', 'ASK_BREATHING'];

export function decideNoMatch(i: NoMatchInput, m: NoMatchMemory): { reply: boolean; memory: NoMatchMemory } {
  const no = { reply: false, memory: m };
  if (i.speaking) return no;
  if (OPENING_QUESTIONS.includes(i.phase)) {
    if (!i.questionSpoken || m.question === i.episode) return no;
    return { reply: true, memory: { ...m, question: i.episode } };
  }
  if (i.phase === 'CPR') {
    const count = m.stretch === i.stretch ? m.count : 0;
    const at = m.stretch === i.stretch ? m.at : null;
    if (count >= NO_MATCH_CPR_MAX) return no;
    if (at != null && i.now - at < NO_MATCH_CPR_GAP_MS) return no;
    return { reply: true, memory: { ...m, at: i.now, stretch: i.stretch, count: count + 1 } };
  }
  return no;
}
