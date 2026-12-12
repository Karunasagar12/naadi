import type { AudioEngine } from './audio';

/**
 * Brings sound back after the phone was locked or the app was backgrounded.
 * Browsers (iOS above all) suspend the audio context then, and may refuse to resume it
 * without a tap. This only resumes the context: the beat is scheduled from that context's
 * own clock, which stands still while suspended, so beats carry on rather than restart,
 * and elapsed CPR time (wall clock) is untouched. It never starts or stops the beat.
 */
export class AudioResume {
  private listeners = new Set<() => void>();
  private _needsTap = false;
  private active = false;

  constructor(private readonly audio: Pick<AudioEngine, 'ctx' | 'unlock' | 'running'>) {}

  /** True when sound is still off after trying, so a tap is needed. */
  get needsTap() {
    return this._needsTap;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  start() {
    if (this.active) return;
    this.active = true;
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('pageshow', this.check);
  }

  stop() {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('pageshow', this.check);
  }

  /** A tap on the overlay: a user gesture, so the browser lets sound resume. */
  async tap() {
    await this.tryResume();
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') void this.tryResume();
  };

  private check = () => {
    void this.tryResume();
  };

  private async tryResume() {
    try {
      await this.audio.unlock();
    } catch {
      /* refused without a gesture: fall through to the overlay */
    }
    this.set(!this.audio.running);
  }

  private set(v: boolean) {
    if (v === this._needsTap) return;
    this._needsTap = v;
    for (const l of this.listeners) l();
  }
}
