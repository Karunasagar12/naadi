import type { LedgerEntry, RefusalReason } from '@naadi/core';
import { stepOfPhase, type Screen } from './coach2-live';

/** Pure model for the presenter's leash page: the agent's ledger, newest first. Read-only. */

export type LeashEntry = LedgerEntry & { summary: string };

export interface Leash {
  entries: LeashEntry[];
  keys: Set<string>;
}

export const emptyLeash = (): Leash => ({ entries: [], keys: new Set() });

const keyOf = (e: LeashEntry) => `${e.at}|${e.version}|${e.tool}|${e.accepted}|${e.reason ?? ''}|${e.phaseBefore}|${e.phaseAfter}`;

/** The stream replays from the start on every connection, so an entry seen twice is shown once. */
export function addEntry(l: Leash, e: LeashEntry): Leash {
  const k = keyOf(e);
  if (l.keys.has(k)) return l;
  return { entries: [e, ...l.entries], keys: new Set(l.keys).add(k) };
}

export interface LeashSummary {
  accepted: number;
  refused: number;
  step: Screen | null;
  running: boolean;
}

export function leashSummary(l: Leash): LeashSummary {
  const newest = l.entries[0];
  const step = newest ? stepOfPhase(newest.phaseAfter) : null;
  return {
    accepted: l.entries.filter((e) => e.accepted).length,
    refused: l.entries.filter((e) => !e.accepted).length,
    step,
    running: step === 'push',
  };
}

/** Why a tool call was refused, in plain words for the room. Exhaustive over RefusalReason. */
export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  unknown_tool: 'The agent asked for a tool that does not exist.',
  bad_arguments: 'The call was malformed.',
  stale: 'The call was based on an old state of the case.',
  wrong_phase: 'That action does not apply at this step.',
  no_confirmation_asked: 'No stop question had been asked.',
  confirmation_kind_mismatch: 'The question asked was about something else.',
  question_not_finished: 'The stop question had not finished playing.',
  confirmation_expired: 'The stop question had expired.',
  reply_not_from_caller: 'The reply was an echo, not the caller.',
  reply_before_question: 'The reply came before the question.',
  verdict_not_clear_yes: 'The reply was not a clear yes.',
  low_confidence: 'The check was not confident enough.',
  reply_is_hedged: 'The reply sounded unsure.',
  reply_does_not_say_it: 'The caller did not say the words that stop CPR.',
  confirmation_superseded: 'Another question replaced this one.',
  reply_superseded: 'A newer reply replaced this one.',
  origin_not_allowed: 'That source is not allowed to do this.',
  bad_language: 'The session language is not known.',
  fallback_cannot_stop: 'The keyword fallback is never allowed to stop compressions.',
};

/** Reasons the server adds that core's RefusalReason does not have. */
const SERVER_REASON_TEXT: Record<string, string> = {
  caller_still_speaking: 'The caller was still speaking.',
  handled_by_fallback: 'The keyword coach had already handled that sentence.',
  not_floor_holder: 'That source was not in charge at that moment.',
};

/**
 * The words shown under a ledger entry. Unknown reasons show the raw value rather than nothing, so a new
 * server reason is never invisible on the stage.
 */
export function reasonText(e: Pick<LeashEntry, 'tool' | 'reason'>): string {
  if (e.tool === 'voice_guard') return 'The voice was muted for telling the caller to stop.';
  if (!e.reason) return '';
  const r = e.reason as string;
  return (REFUSAL_TEXT as Record<string, string>)[r] ?? SERVER_REASON_TEXT[r] ?? r;
}
