/**
 * Tap to resume sound. Browsers refuse to play after a screen lock or a call banner; a rejected
 * `play()` shows a prompt, and a tap retries from inside the gesture. Covers the Live voice element
 * and the fixed-line clips alike.
 */
export interface Playable {
  play(): Promise<unknown>;
}

/** The count's AudioContext: 'suspended' or 'interrupted' after a screen lock or call banner. */
export interface Resumable {
  state: string;
  resume(): Promise<unknown>;
}

export class AudioResume {
  blocked = false;
  private contexts = new Set<Resumable>();
  private listeners = new Set<(blocked: boolean) => void>();

  subscribe(fn: (blocked: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(b: boolean) {
    if (this.blocked === b) return;
    this.blocked = b;
    this.listeners.forEach((l) => l(b));
  }

  /** Also cover an AudioContext: the same prompt and tap resume it. */
  watch(c: Resumable) {
    this.contexts.add(c);
  }

  /** Ask every watched context that is not running to resume. Never plays the element. */
  async resumeContexts(): Promise<void> {
    await Promise.all(
      [...this.contexts].filter((c) => c.state !== 'running').map((c) => c.resume().catch(() => undefined)),
    );
  }

  private contextsRunning(): boolean {
    return [...this.contexts].every((c) => c.state === 'running');
  }

  markBlocked() {
    this.set(true);
  }

  async attempt(el: Playable): Promise<void> {
    try {
      await el.play();
    } catch {
      this.set(true);
    }
  }

  async tap(el: Playable): Promise<void> {
    try {
      await this.resumeContexts();
      await el.play();
      this.set(!this.contextsRunning());
    } catch {
      this.set(true);
    }
  }
}
