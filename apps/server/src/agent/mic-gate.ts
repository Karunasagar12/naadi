import type { AgentTimers } from './session.js';

/**
 * The server's own record of when a confirming question was open: from the moment its clip is sent to the browser until the
 * browser reports it ended plus a guard. Speech heard in that period (including the question itself, coming back through the
 * speaker) is never evidence for a stop; the speech path decides that from Scribe's word times on the server's audio clock. The
 * browser's own timing is never used: this is driven only by what the server sent and what the browser reported back.
 */

/** After the clip is reported ended, the microphone stays dropped this much longer: the tail of the speaker's sound. */
export const MIC_GUARD_MS = 700;
/** Whatever else happens, a period ends this long after it began. (The session itself gives a clip up at 15 s.) */
export const MAX_DROP_MS = 20_000;

export type GateEvent = 'drop' | 'resume';

/** One time the question was open, in server ms; `end` is null while it still is. */
export interface QuestionPeriod {
  start: number;
  end: number | null;
}

const KEEP_PERIODS = 8;
export type GateReason = 'clip_ended' | 'clip_gave_up' | 'backstop';
export interface GateNote {
  startedAt: number;
  endedAt: number;
  reason: GateReason;
}

export class MicGate {
  private startedAt: number | null = null;
  private readonly history: QuestionPeriod[] = [];
  private releaseH: unknown = null;
  private backstopH: unknown = null;
  private reason: GateReason = 'clip_ended';
  private readonly listeners = new Set<(e: GateEvent) => void>();

  constructor(
    private readonly now: () => number,
    private readonly timers: AgentTimers,
    private readonly note: (n: GateNote) => void,
  ) {}

  get open(): boolean {
    return this.startedAt !== null;
  }

  /** The recent periods, oldest first; the last has `end: null` while a question is open. */
  periods(): readonly QuestionPeriod[] {
    return this.history;
  }

  subscribe(fn: (e: GateEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** A confirming question's clip was just sent to the browser. */
  questionSent(): void {
    if (this.releaseH !== null) {
      this.timers.clear(this.releaseH);
      this.releaseH = null;
    }
    if (this.startedAt !== null) return; // the same period goes on
    this.startedAt = this.now();
    this.history.push({ start: this.startedAt, end: null });
    if (this.history.length > KEEP_PERIODS) this.history.shift();
    this.reason = 'clip_ended';
    this.backstopH = this.timers.set(() => {
      this.backstopH = null;
      this.reason = 'backstop';
      this.resume();
    }, MAX_DROP_MS);
    this.emit('drop');
  }

  /** The question clip ended (the browser said so) or the session gave it up. Resumes after the guard. */
  clipFinished(how: 'ended' | 'fallback'): void {
    if (this.startedAt === null) return;
    this.reason = how === 'ended' ? 'clip_ended' : 'clip_gave_up';
    if (this.releaseH !== null) this.timers.clear(this.releaseH);
    this.releaseH = this.timers.set(() => {
      this.releaseH = null;
      this.resume();
    }, MIC_GUARD_MS);
  }

  /** The session is over: end any period quietly and stop every timer. */
  dispose(): void {
    if (this.startedAt !== null) this.resume();
    this.listeners.clear();
  }

  private resume(): void {
    if (this.startedAt === null) return;
    const startedAt = this.startedAt;
    this.startedAt = null;
    for (const h of [this.releaseH, this.backstopH]) if (h !== null) this.timers.clear(h);
    this.releaseH = this.backstopH = null;
    const endedAt = this.now();
    const last = this.history[this.history.length - 1];
    if (last && last.end === null) last.end = endedAt;
    this.note({ startedAt, endedAt, reason: this.reason });
    this.emit('resume');
  }

  private emit(e: GateEvent): void {
    for (const fn of [...this.listeners]) fn(e);
  }
}
