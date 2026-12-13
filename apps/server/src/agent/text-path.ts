import type { ScribeWord } from '../scribe.js';
import type { MicGate } from './mic-gate.js';

/**
 * The text session's listening path, on the server. The phone's microphone frames come in and go to Scribe as they are, always.
 * Nothing the browser says about timing is used, and nothing is silenced: what was said during a confirming question is
 * decided from Scribe's word times on one audio clock the server keeps.
 *
 * The clock is by sample count, never by arrival. Every frame has a position (samples since the stream began); its capture time
 * is `anchor + position / rate`, where the anchor is the smallest (arrival time - position / rate) seen so far. A late burst of
 * frames therefore lands at its true, earlier time, and lost frames only make speech look earlier, which is the safe direction.
 * Scribe's word times (seconds of the audio it was sent) map to positions through a per-frame table, and a reconnect, which
 * restarts Scribe's clock, empties the table: words that cannot be mapped are unbound.
 */

/** Word times and positions are floating-point seconds: this much is rounding, not audio. */
const EPS = 1e-6;
const RATE = 16000;
/** Frames remembered for mapping word times: about four minutes. */
const MAX_FRAMES = 2400;
/** Silence sent only to end a segment (100 ms of 16 kHz 16-bit audio). */
const COMMIT_SILENCE = Buffer.alloc(3200);

export interface PathScribe {
  sendAudio(buf: Buffer, commit?: boolean): number | null;
}

export interface UtteranceMeta {
  /** Some of the words were heard while a confirming question was open. */
  duringQuestion: boolean;
  /** The words start in the question period and carry on past its end. */
  straddles: boolean;
  /** When the latest question period ended (server ms); null while it is still open or none was asked. */
  qEnd: number | null;
  /** Capture time (server ms) of the last word, when it could be mapped. */
  lastWordMs: number | null;
  /** The words could not be mapped to the audio clock (no word times, or a reconnect). */
  unmapped: boolean;
}

export interface TextAudioPathDeps {
  now: () => number;
  gate: MicGate;
  /** The upstream session, looked up each time (it may be replaced). */
  scribe: () => PathScribe | null;
  /** A finished transcript with its start (server ms) if it may be a reply, or null (earliest possible). */
  deliver: (text: string, at: number | null, meta: UtteranceMeta) => void;
}

interface Frame {
  /** Scribe's clock when the frame was accepted. */
  scribeSec: number;
  /** Our own clock: seconds of audio the phone sent before this frame. */
  posSec: number;
  len: number;
}

export class TextAudioPath {
  private frames: Frame[] = [];
  private samples = 0;
  private anchorMs = Infinity;
  private readonly off: () => void;

  constructor(private readonly d: TextAudioPathDeps) {
    // Segments split where the question period ends, so a sentence that began during it is not joined to one after it.
    this.off = d.gate.subscribe((e) => {
      if (e === 'resume') this.d.scribe()?.sendAudio(COMMIT_SILENCE, true);
    });
  }

  /** One microphone frame from the phone, forwarded as it is. */
  audio(buf: Buffer): void {
    const posSec = this.samples / RATE;
    this.samples += buf.length / 2;
    this.anchorMs = Math.min(this.anchorMs, this.d.now() - posSec * 1000);
    const s = this.d.scribe();
    if (!s) return;
    const scribeSec = s.sendAudio(buf);
    if (scribeSec === null) return; // lost upstream: our position count still has it
    this.frames.push({ scribeSec, posSec, len: buf.length / 2 / RATE });
    if (this.frames.length > MAX_FRAMES) this.frames.splice(0, this.frames.length - MAX_FRAMES);
  }

  /** The upstream audio clock restarted: earlier word times mean nothing. Our own position count goes on. */
  clockReset(): void {
    this.frames = [];
  }

  /** A finished transcript from Scribe, with Scribe's own word times when it gave them. */
  onFinal(t: { text: string; words?: ScribeWord[] }): void {
    const periods = this.d.gate.periods();
    const lastP = periods[periods.length - 1];
    const qEnd = lastP ? lastP.end : null;
    const first = t.words?.[0] ? this.captureMs(t.words[0].start) : null;
    const lastW = t.words?.[t.words.length - 1];
    const last = lastW ? (this.captureMs(lastW.end) ?? first) : null;
    const meta: UtteranceMeta = { duringQuestion: false, straddles: false, qEnd, lastWordMs: last, unmapped: first === null };
    if (first === null) return this.d.deliver(t.text, null, meta);
    if (!lastP) return this.d.deliver(t.text, first, meta); // no question has been asked yet
    const lastMs = last ?? first;
    // Bound only if every word is after the latest question period, which must be closed.
    if (qEnd !== null && first > qEnd) return this.d.deliver(t.text, first, meta);
    meta.duringQuestion = periods.some((p) => lastMs >= p.start && first <= (p.end ?? Infinity));
    meta.straddles = qEnd !== null && first <= qEnd && lastMs > qEnd;
    this.d.deliver(t.text, null, meta);
  }

  dispose(): void {
    this.off();
  }

  /** Server time at which the audio second (Scribe's clock) was captured; null if it cannot be mapped. */
  private captureMs(scribeSec: number): number | null {
    if (!Number.isFinite(scribeSec) || !Number.isFinite(this.anchorMs)) return null;
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i]!;
      if (f.scribeSec <= scribeSec + EPS) {
        if (scribeSec > f.scribeSec + f.len + EPS) return null;
        return Math.round(this.anchorMs + (f.posSec + (scribeSec - f.scribeSec)) * 1000);
      }
    }
    return null;
  }
}
