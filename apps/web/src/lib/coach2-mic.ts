/**
 * Is the microphone really delivering sound? The "Listening" chip must tell the truth, so the page watches the track it gave to Live:
 * denied permission, a track the phone has muted or ended (a call, another app, the audio session), and digital silence (every
 * sample exactly zero) for 10 s, which is what a muted track delivers and a live microphone, however quiet, does not.
 */
export type MicState = 'ok' | 'muted' | 'ended' | 'dead' | 'denied';

export const MIC_DEAD_AFTER_MS = 10_000;

export class MicMonitor {
  private state: MicState = 'ok';
  private trackMuted = false;
  private ended = false;
  private denied = false;
  private zeroSince: number | null = null;
  constructor(private readonly onChange: (s: MicState) => void) {}

  get current(): MicState {
    return this.state;
  }
  private compute(): MicState {
    if (this.denied) return 'denied';
    if (this.ended) return 'ended';
    if (this.trackMuted) return 'muted';
    if (this.zeroSince !== null && this.lastNow - this.zeroSince >= MIC_DEAD_AFTER_MS) return 'dead';
    return 'ok';
  }
  private lastNow = 0;
  private update(): void {
    const s = this.compute();
    if (s !== this.state) {
      this.state = s;
      this.onChange(s);
    }
  }
  setDenied(): void {
    this.denied = true;
    this.update();
  }
  setMuted(muted: boolean): void {
    this.trackMuted = muted;
    this.update();
  }
  setEnded(): void {
    this.ended = true;
    this.update();
  }
  /** The loudest sample (absolute, 0 to 1) in the latest slice of the track, at time `nowMs`. */
  energy(maxAbs: number, nowMs: number): void {
    this.lastNow = nowMs;
    if (maxAbs > 0) this.zeroSince = null;
    else this.zeroSince ??= nowMs;
    this.update();
  }
}
