import type { AgentTimers } from './session.js';

/**
 * The server's own gate on a text session's microphone. While the coach's confirming question plays, whatever the caller's
 * microphone hears (including the question itself, coming back through the speaker) is not forwarded to listening: the speech
 * proxy sends silence instead, and ends the segment on both sides of the period. The browser's own timing is never evidence;
 * this gate is driven only by what the server sent (the question clip) and what the browser reported back (the clip ended).
 */

/** After the clip is reported ended, the microphone stays dropped this much longer: the tail of the speaker's sound. */
export const MIC_GUARD_MS = 700;
/** Whatever else happens, a period ends this long after it began. (The session itself gives a clip up at 15 s.) */
export const MAX_DROP_MS = 20_000;

export type GateEvent = 'drop' | 'resume';
export type GateReason = 'clip_ended' | 'clip_gave_up' | 'backstop';
export interface GateNote {
  startedAt: number;
  endedAt: number;
  reason: GateReason;
}

export class MicGate {
  private startedAt: number | null = null;
  private releaseH: unknown = null;
  private backstopH: unknown = null;
  private reason: GateReason = 'clip_ended';
  private readonly listeners = new Set<(e: GateEvent) => void>();

  constructor(
    private readonly now: () => number,
    private readonly timers: AgentTimers,
    private readonly note: (n: GateNote) => void,
  ) {}

  get dropping(): boolean {
    return this.startedAt !== null;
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
    this.note({ startedAt, endedAt: this.now(), reason: this.reason });
    this.emit('resume');
  }

  private emit(e: GateEvent): void {
    for (const fn of [...this.listeners]) fn(e);
  }
}
