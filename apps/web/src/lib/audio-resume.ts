import type { AudioEngine } from './audio';

/**
 * Brings sound back after the phone was locked or the app was backgrounded.
 * Browsers (iOS above all) suspend the audio context then, and may refuse to resume it
 * without a tap. This only resumes the context: the beat is scheduled from that context's
 * own clock, which stands still while suspended, so beats carry on rather than restart,
 * and elapsed CPR time (wall clock) is untouched. It never starts or stops the beat.
 */
/** How long to wait for `resume()` before deciding sound is off: iOS may never settle it. */
const RESUME_WAIT_MS = 1000;

/** `overlay`: full screen, after coming back. `banner`: small chip, after a tap that did not bring sound back. */
export type ResumeMode = 'none' | 'overlay' | 'banner';

export class AudioResume {
  private listeners = new Set<() => void>();
  private _mode: ResumeMode = 'none';
  private active = false;

  constructor(private readonly audio: Pick<AudioEngine, 'ctx' | 'unlock' | 'running'>) {}

  get mode() {
    return this._mode;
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
    this.audio.ctx.addEventListener?.('statechange', this.onState);
  }

  stop() {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('pageshow', this.check);
    this.audio.ctx.removeEventListener?.('statechange', this.onState);
  }

  /**
   * A tap (a user gesture, so the browser may allow sound). It always closes the full-screen
   * overlay; if sound is still off, a small banner with a retry stays so controls are never covered.
   */
  async tap() {
    this.set('banner');
    await this.tryResume(true);
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') void this.tryResume(false);
  };

  private check = () => {
    void this.tryResume(false);
  };

  /** The context came back by itself (a call ended, the phone unlocked). */
  private onState = () => {
    if (this.audio.running) this.set('none');
  };

  private async tryResume(fromTap: boolean) {
    let timer: number | undefined;
    try {
      await Promise.race([
        this.audio.unlock(),
        new Promise<void>((r) => {
          timer = window.setTimeout(r, RESUME_WAIT_MS);
        }),
      ]);
    } catch (e) {
      console.warn('Naadi: could not resume sound:', e instanceof Error ? e.message : e);
    } finally {
      clearTimeout(timer);
    }
    if (!this.active) return;
    if (this.audio.running) this.set('none');
    else this.set(fromTap || this._mode === 'banner' ? 'banner' : 'overlay');
  }

  private set(m: ResumeMode) {
    if (m === this._mode) return;
    this._mode = m;
    for (const l of this.listeners) l();
  }
}
