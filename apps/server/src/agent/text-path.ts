import type { ScribeWord } from '../scribe.js';
import type { MicGate } from './mic-gate.js';

/**
 * The text session's listening path, on the server: the phone's microphone frames come in, go to Scribe (or are replaced by
 * silence while the gate is dropped), and each finished transcript is tied back to the frames it came from. Nothing the browser
 * says about timing is used. A transcript is bound to a time (the server time of the frame where its first word sits) only if
 * its first word starts at or after the first frame forwarded after the last drop; anything else is "earliest possible", which
 * can never be a reply to a question asked before it.
 */

/** Word times and the audio clock are floating-point seconds: this much is rounding, not audio. */
const EPS = 1e-6;
const FRAME_SAMPLES = 1600;
/** Frames remembered for mapping word times to server time: about four minutes. */
const MAX_FRAMES = 2400;
/** Silence sent to end a segment (100 ms of 16 kHz 16-bit audio). */
const COMMIT_SILENCE = Buffer.alloc(FRAME_SAMPLES * 2);

export interface PathScribe {
  sendAudio(buf: Buffer, commit?: boolean): number | null;
}

export interface UtteranceMeta {
  /** The transcript could not be tied to audio forwarded after the latest question (and a question has been asked). */
  beforeQuestion: boolean;
}

export interface TextAudioPathDeps {
  now: () => number;
  gate: MicGate;
  /** The upstream session, looked up each time (it may be replaced). */
  scribe: () => PathScribe | null;
  /** A finished transcript with its start (server ms) or null for earliest possible. */
  deliver: (text: string, at: number | null, meta: UtteranceMeta) => void;
}

interface Frame {
  sec: number;
  ms: number;
  len: number;
}

export class TextAudioPath {
  private frames: Frame[] = [];
  /** Audio-clock second of the first frame forwarded after the latest reset; null until one has been. */
  private epochSec: number | null = null;
  private drops = 0;
  private readonly off: () => void;

  constructor(private readonly d: TextAudioPathDeps) {
    this.off = d.gate.subscribe((e) => {
      if (e === 'drop') {
        this.drops++;
        this.commit();
      } else {
        this.commit();
        this.epochSec = null; // the next real frame starts a new epoch
      }
    });
  }

  /** One microphone frame from the phone. */
  audio(buf: Buffer): void {
    const s = this.d.scribe();
    if (!s) return;
    if (this.d.gate.dropping) {
      s.sendAudio(Buffer.alloc(buf.length));
      return;
    }
    const sec = s.sendAudio(buf);
    if (sec === null) return;
    if (this.epochSec === null) this.epochSec = sec;
    this.frames.push({ sec, ms: this.d.now(), len: buf.length / 2 / 16000 });
    if (this.frames.length > MAX_FRAMES) this.frames.splice(0, this.frames.length - MAX_FRAMES);
  }

  /** The upstream audio clock restarted: earlier word times mean nothing. */
  clockReset(): void {
    this.frames = [];
    this.epochSec = null;
  }

  /** A finished transcript from Scribe, with Scribe's own word times when it gave them. */
  onFinal(t: { text: string; words?: ScribeWord[] }): void {
    const first = t.words?.[0]?.start;
    let at: number | null = null;
    if (typeof first === 'number' && Number.isFinite(first) && this.epochSec !== null && first >= this.epochSec - EPS) at = this.frameTime(first);
    this.d.deliver(t.text, at, { beforeQuestion: at === null && this.drops > 0 });
  }

  dispose(): void {
    this.off();
  }

  /** The server time of the frame the audio second falls in; null if it is older than what is remembered or after the last frame. */
  private frameTime(sec: number): number | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i]!;
      if (f.sec <= sec + EPS) return sec < f.sec + f.len + EPS ? f.ms : null;
    }
    return null;
  }

  private commit(): void {
    this.d.scribe()?.sendAudio(COMMIT_SILENCE, true);
  }
}
