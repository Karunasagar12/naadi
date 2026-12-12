/**
 * Groups the Live API's input transcript deltas into caller utterances, and decides whether an utterance
 * is really the coach's own voice or the count coming back through the microphone.
 *
 * There is no turn boundary in the stream (notes section 2): an utterance ends when the deltas go quiet.
 */

export const UTTERANCE_GAP_MS = 700;
export const TRANSCRIPT_LAG_MS = 900;
/** An utterance is cut at this length and finished, so one endless stream of words cannot grow without bound. */
export const MAX_UTTERANCE_CHARS = 2000;
/** How far back a coach line still counts as something the microphone could be hearing. */
export const ECHO_WINDOW_MS = 8000;

export interface Utterance {
  text: string;
  /** Server ms when speech began: the first delta's arrival minus the transcript lag. */
  at: number;
  /** Server ms when speech ended (last delta's arrival minus the lag). */
  endedAt: number;
  /** `event_id` of the last delta, so a Decisions answer can be matched to this utterance. */
  lastEventId?: string;
}

interface Open {
  text: string;
  firstArrival: number;
  /** The provider's own speech-start time, mapped to the server clock, when it gave one. */
  speechAt?: number;
  lastArrival: number;
  lastEventId?: string;
}

export class Utterances {
  private open: Open | null = null;

  constructor(
    private readonly gapMs = UTTERANCE_GAP_MS,
    private readonly lagMs = TRANSCRIPT_LAG_MS,
    private readonly maxChars = MAX_UTTERANCE_CHARS,
  ) {}

  private close(): Utterance {
    const o = this.open!;
    this.open = null;
    const u: Utterance = { text: o.text.trim(), at: o.speechAt ?? o.firstArrival - this.lagMs, endedAt: o.lastArrival - this.lagMs };
    if (o.lastEventId !== undefined) u.lastEventId = o.lastEventId;
    return u;
  }

  /** Feed one input transcript delta as it arrives; returns a finished utterance when a gap closed the previous one. */
  push(delta: string, arrivedAt: number, eventId?: string, speechAt?: number): Utterance | null {
    if (typeof delta !== 'string' || delta.trim() === '' || !Number.isFinite(arrivedAt)) return null;
    let finished: Utterance | null = null;
    if (this.open && arrivedAt - this.open.lastArrival >= this.gapMs) finished = this.close();
    if (!this.open) this.open = { text: '', firstArrival: arrivedAt, lastArrival: arrivedAt, ...(speechAt !== undefined && Number.isFinite(speechAt) ? { speechAt } : {}) };
    this.open.text = (this.open.text + delta).slice(0, this.maxChars);
    this.open.lastArrival = arrivedAt;
    if (eventId !== undefined) this.open.lastEventId = eventId;
    return finished;
  }

  /** Call on a timer: returns the open utterance if it has been quiet for gapMs. */
  flush(now: number): Utterance | null {
    if (!this.open || now - this.open.lastArrival < this.gapMs) return null;
    return this.close();
  }

  /** True once the open utterance reached the cap: finish it with `flushNow`. */
  get full(): boolean {
    return this.open !== null && this.open.text.length >= this.maxChars;
  }

  /** Finish the open utterance now, whatever the silence. */
  flushNow(): Utterance | null {
    return this.open ? this.close() : null;
  }

  /** True while an utterance is still being collected. */
  get pending(): boolean {
    return this.open !== null;
  }
}

/** Lower-case, punctuation stripped (letters, combining marks and digits of any script are kept). */
export function words(s: string): string[] {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** A contained span shorter than this is something a person would say as a reply ("the ambulance is here"). */
const MIN_CONTAINED_WORDS = 6;
/** The share of a coach line's words an utterance must repeat to count as the line read back. */
const OVERLAP = 0.8;

const hasSpan = (hay: string[], needle: string[]): boolean => {
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (needle.every((w, j) => hay[i + j] === w)) return true;
  }
  return false;
};

/**
 * True when the utterance is the coach heard back through the microphone: the count ("one two three four"),
 * a long stretch of a coach line spoken or played in the last 8 seconds, or most of a line's words.
 * The short thing the line asks the caller to say ("breathing normally", "the ambulance is here") is a
 * real reply, not an echo.
 */
export function isEcho(u: Utterance, recentCoachText: string[], countWords: string[]): boolean {
  const uw = words(u.text);
  if (uw.length === 0) return true;
  const counts = new Set(countWords.flatMap((w) => words(w)));
  if (uw.every((w) => counts.has(w) || /^\p{N}+$/u.test(w))) return true;
  const uset = new Set(uw);
  for (const line of recentCoachText) {
    const lw = words(line);
    if (lw.length === 0) continue;
    if (uw.length >= MIN_CONTAINED_WORDS && hasSpan(lw, uw)) return true;
    if (lw.length >= 4 && lw.filter((w) => uset.has(w)).length / lw.length >= OVERLAP) return true;
  }
  return false;
}
