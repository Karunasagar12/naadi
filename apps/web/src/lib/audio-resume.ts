/**
 * Tap to resume sound. Browsers refuse to play after a screen lock or a call banner; a rejected
 * `play()` shows a prompt, and a tap retries from inside the gesture. Covers the Live voice element
 * and the fixed-line clips alike.
 */
export interface Playable {
  play(): Promise<unknown>;
}

export class AudioResume {
  blocked = false;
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
      await el.play();
      this.set(false);
    } catch {
      this.set(true);
    }
  }
}
