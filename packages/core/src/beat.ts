/**
 * Compression metronome. Beat n happens at exactly start + n * period, so the rhythm
 * never drifts no matter how late a timer fires: each tick schedules from the index,
 * not from "now". The WebAudio runtime asks `due()` every ~25 ms with a ~100 ms
 * lookahead and schedules each returned beat on the audio clock.
 */

export const DEFAULT_BPM = 110;

export function periodMs(bpm: number = DEFAULT_BPM): number {
  return 60000 / bpm;
}

/** Time of beat `n` (0-based). */
export function beatTime(startMs: number, n: number, bpm: number = DEFAULT_BPM): number {
  return startMs + n * periodMs(bpm);
}

/** Index of the next beat at or after `t`. */
export function nextBeatIndex(startMs: number, t: number, bpm: number = DEFAULT_BPM): number {
  if (t <= startMs) return 0;
  return Math.ceil((t - startMs) / periodMs(bpm) - 1e-9);
}

export interface ScheduledBeat {
  index: number;
  at: number;
  /** Every 30th compression: a soft accent so the rescuer can feel a cycle. */
  accent: boolean;
}

export class BeatClock {
  private next = 0;
  constructor(
    public readonly startMs: number,
    public readonly bpm: number = DEFAULT_BPM,
  ) {}

  /** Beats in [now, now + horizonMs) that haven't been handed out yet. Beats already in the past are skipped, not bunched. */
  due(now: number, horizonMs = 100): ScheduledBeat[] {
    const out: ScheduledBeat[] = [];
    const first = nextBeatIndex(this.startMs, now, this.bpm);
    if (this.next < first) this.next = first;
    for (;;) {
      const at = beatTime(this.startMs, this.next, this.bpm);
      if (at >= now + horizonMs) break;
      out.push({ index: this.next, at, accent: this.next % 30 === 0 });
      this.next++;
    }
    return out;
  }

  /** Fraction (0..1) through the current beat, for the pulsing orb. */
  phase(now: number): number {
    if (now < this.startMs) return 0;
    const p = periodMs(this.bpm);
    return ((now - this.startMs) % p) / p;
  }

  count(now: number): number {
    if (now < this.startMs) return 0;
    return Math.floor((now - this.startMs) / periodMs(this.bpm) + 1e-9) + 1;
  }
}
