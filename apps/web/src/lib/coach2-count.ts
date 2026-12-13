import { DEFAULT_BPM, periodMs } from '@naadi/core';

/**
 * The visual spoken count for the /coach2 preview: "1 2 3 4" in bursts with rests.
 * Pure: the caller passes elapsed milliseconds from its own clock. Beats come from
 * the same period as the metronome in packages/core/src/beat.ts (110 per minute).
 * The rest only pauses the count; it never means "stop pushing".
 */
export const COUNT_ON_MS = 20_000;
export const COUNT_OFF_MS = 10_000;

export interface CountOptions {
  bpm?: number;
  onMs?: number;
  offMs?: number;
  /** One unbroken count with no rests (the live coach: the voice and the clips take the floor by ducking the sound, not by pausing the count). */
  continuous?: boolean;
}

export interface CountState {
  phase: 'count' | 'rest';
  /** 1..4 while counting, null in a rest. */
  beat: 1 | 2 | 3 | 4 | null;
  /** Milliseconds until the phase changes (end of this burst or of this rest). */
  msToChange: number;
}

export function countAt(elapsedMs: number, opts: CountOptions = {}): CountState {
  const bpm = opts.bpm ?? DEFAULT_BPM;
  if (opts.continuous) {
    const n = Math.floor(Math.max(0, elapsedMs) / periodMs(bpm));
    return { phase: 'count', beat: ((n % 4) + 1) as 1 | 2 | 3 | 4, msToChange: periodMs(bpm) - (Math.max(0, elapsedMs) % periodMs(bpm)) };
  }
  const onMs = opts.onMs ?? COUNT_ON_MS;
  const offMs = opts.offMs ?? COUNT_OFF_MS;
  const t = Math.max(0, elapsedMs) % (onMs + offMs);
  if (t >= onMs) return { phase: 'rest', beat: null, msToChange: onMs + offMs - t };
  const n = Math.floor(t / periodMs(bpm));
  return { phase: 'count', beat: ((n % 4) + 1) as 1 | 2 | 3 | 4, msToChange: onMs - t };
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
