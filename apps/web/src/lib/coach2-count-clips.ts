import { DEFAULT_BPM } from '@naadi/core';
import { countWordsDue } from './coach2-audio';

/**
 * The spoken count as recorded clips (English and Hindi), played through Web Audio so each word lands on the
 * audio clock, not on a timer. The count itself is still a clock: `countWordsDue` says which beat falls when;
 * this file only schedules a clip for each beat that is still in the future. Nothing here decides whether CPR runs.
 */

export const CLIP_LANGS = ['en', 'hi'] as const;
export type ClipLang = (typeof CLIP_LANGS)[number];
export const isClipLang = (l: string): l is ClipLang => (CLIP_LANGS as readonly string[]).includes(l);

export function countClipUrl(lang: ClipLang, beat: number): string {
  return `/coach2/count/${lang}-${beat}.mp3`;
}

/** A clip is cut off after this much sound (from its first audible sample) with a short fade. A beat is 545 ms. */
export const CLIP_AUDIBLE_MS = 440;
const FADE_MS = 40;
/** How far ahead of the frame clock a beat is handed to the audio clock. Also the most a duck can lag. */
export const LOOKAHEAD_MS = 200;
/** If the audio clock and the frame clock disagree by more than this (suspended context), re-anchor. */
const REANCHOR_MS = 80;
const ONSET_LEVEL = 0.02;

export interface AudioBufferLike {
  duration: number;
  sampleRate: number;
  getChannelData(channel: number): Float32Array;
}
interface ParamLike {
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
}
interface GainLike {
  gain: ParamLike;
  connect(dest: unknown): unknown;
}
interface SourceLike {
  buffer: AudioBufferLike | null;
  connect(dest: unknown): unknown;
  start(when: number, offset?: number): void;
  stop(when: number): void;
  onended: (() => void) | null;
}
/** The slice of AudioContext used here, so tests run without a browser. */
export interface CountCtx {
  readonly currentTime: number;
  /** 'running', or 'suspended' / 'interrupted' after a screen lock or a call banner. Absent counts as running. */
  readonly state?: string;
  resume?(): Promise<void>;
  readonly destination: unknown;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike>;
  createGain(): GainLike;
  createBufferSource(): SourceLike;
}

export type CountClips = readonly [AudioBufferLike, AudioBufferLike, AudioBufferLike, AudioBufferLike];

/** Fetch and decode the four clips for a language. Null on any failure: the speech count then takes over. */
export async function loadCountClips(ctx: CountCtx, fetchImpl: (url: string) => Promise<Response>, lang: string): Promise<CountClips | null> {
  if (!isClipLang(lang)) return null;
  try {
    const out = await Promise.all(
      [1, 2, 3, 4].map(async (n) => {
        const res = await fetchImpl(countClipUrl(lang, n));
        if (!res.ok) throw new Error(`count clip ${n}: ${res.status}`);
        return ctx.decodeAudioData(await res.arrayBuffer());
      }),
    );
    return out as unknown as CountClips;
  } catch {
    return null;
  }
}

/** Seconds of leading silence in a clip, so the word itself falls on the beat. */
export function onsetSec(b: AudioBufferLike): number {
  const d = b.getChannelData(0);
  let i = 0;
  while (i < d.length && Math.abs(d[i]!) < ONSET_LEVEL) i++;
  return i >= d.length ? 0 : i / b.sampleRate;
}

/**
 * Call once per animation frame with the time on the counting clock. Hands each beat that falls in the next
 * LOOKAHEAD_MS to the audio clock, once. Beats already past are never played (no backlog after a hidden tab),
 * the 10 s rests schedule nothing, and a switched-off count queues nothing and cancels what was queued.
 */
export class CountClipScheduler {
  private prev = -1;
  private anchor: number | null = null; // audio time at counting time 0
  private readonly live = new Map<SourceLike, number>(); // source -> its start time on the audio clock
  private readonly onsets: number[];
  private readonly master: GainLike;
  private level = 1;

  constructor(
    private readonly ctx: CountCtx,
    private readonly clips: CountClips,
    private readonly volume: () => number,
    private readonly enabled: () => boolean,
    private readonly bpm = DEFAULT_BPM,
    private readonly continuous = false,
  ) {
    this.onsets = clips.map(onsetSec);
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
  }

  running(): boolean {
    return this.ctx.state === undefined || this.ctx.state === 'running';
  }

  tick(ms: number): void {
    const until = ms + LOOKAHEAD_MS;
    if (!this.enabled() || !this.running()) {
      // Off, or the audio clock is frozen (screen lock, call): schedule nothing, drop what was queued, and do not
      // replay the beats that pass meanwhile.
      this.silence();
      this.anchor = null;
      this.prev = until;
      return;
    }
    const now = this.ctx.currentTime;
    if (this.anchor === null) this.anchor = now - ms / 1000;
    else if (Math.abs(this.anchor + ms / 1000 - now) * 1000 > REANCHOR_MS) {
      // The audio clock stood still or jumped relative to ours: whatever is queued is on a stale timeline.
      this.silence();
      this.anchor = now - ms / 1000;
    }
    this.syncVolume(now);
    const due = countWordsDue(this.prev, until, true, this.bpm, this.continuous);
    this.prev = Math.max(this.prev, until);
    for (const d of due) {
      if (d.atMs <= ms) continue; // already past: a late number is worse than a missed one
      const when = this.anchor + d.atMs / 1000;
      if (when <= now) continue;
      this.play(d.beat, when);
    }
  }

  /** The volume follows `volume()` live: a fixed line starting ducks words already queued, at once. */
  private syncVolume(now: number): void {
    const v = this.volume();
    if (v === this.level) return;
    this.level = v;
    this.master.gain.setValueAtTime(v, now);
    for (const when of this.live.values()) if (when > now) this.master.gain.setValueAtTime(v, when);
  }

  private play(beat: 1 | 2 | 3 | 4, when: number): void {
    const src = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    src.buffer = this.clips[beat - 1]!;
    const end = when + CLIP_AUDIBLE_MS / 1000;
    this.level = this.volume();
    this.master.gain.setValueAtTime(this.level, when);
    gain.gain.setValueAtTime(1, end - FADE_MS / 1000);
    gain.gain.linearRampToValueAtTime(0, end);
    src.connect(gain);
    gain.connect(this.master);
    src.onended = () => this.live.delete(src);
    this.live.set(src, when);
    src.start(when, this.onsets[beat - 1]);
    src.stop(end + 0.01);
  }

  /** Stop everything queued or sounding. */
  silence(): void {
    for (const s of this.live.keys()) {
      try {
        s.stop(0);
      } catch {
        /* already finished */
      }
    }
    this.live.clear();
  }
}

export interface CountDriverDeps {
  ctx: CountCtx;
  scheduler: CountClipScheduler;
  /** The speech-synthesis count, for when the audio context will not run. */
  speak: (ms: number) => void;
  enabled: () => boolean;
  /** Asks the page to show the tap-for-sound prompt. */
  onStuck?: () => void;
  wallNow: () => number;
}

const RESUME_EVERY_MS = 500;
const STUCK_AFTER_MS = 1000;

/**
 * One call per frame. While the context runs, the clips count. When it stops, it is asked to resume (every
 * half second); if it is still not running a second later the phone's voice counts instead, and the clips take
 * over again as soon as the context runs.
 */
export class CountDriver {
  private stuckSince: number | null = null;
  private lastResume = -Infinity;
  constructor(private readonly d: CountDriverDeps) {}

  tick(ms: number): void {
    const wall = this.d.wallNow();
    this.d.scheduler.tick(ms); // does nothing but advance when the context is not running
    if (this.d.scheduler.running()) {
      this.stuckSince = null;
      this.lastResume = -Infinity;
      return;
    }
    this.stuckSince ??= wall;
    if (wall - this.lastResume >= RESUME_EVERY_MS) {
      this.lastResume = wall;
      void this.d.ctx.resume?.().catch(() => undefined);
    }
    if (wall - this.stuckSince >= STUCK_AFTER_MS) {
      this.d.onStuck?.();
      if (this.d.enabled()) this.d.speak(ms);
    }
  }
}
