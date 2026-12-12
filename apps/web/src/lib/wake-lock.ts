/** Keeps the screen on while the live coach runs (a phone on the floor must not lock mid-CPR), and asks again when the page returns. */
interface Sentinel {
  release(): Promise<void>;
}
export interface WakeNav {
  wakeLock?: { request(type: 'screen'): Promise<Sentinel> };
}
export interface WakeDoc extends EventTarget {
  visibilityState: string;
}

export class WakeLockKeeper {
  private sentinel: Sentinel | null = null;
  private on = false;
  constructor(
    private readonly nav: WakeNav = navigator as WakeNav,
    private readonly doc: WakeDoc = document,
  ) {}

  private onVisible = () => {
    if (this.on && this.doc.visibilityState === 'visible') void this.request();
  };

  private async request() {
    try {
      this.sentinel = (await this.nav.wakeLock?.request('screen')) ?? null;
    } catch {
      /* not supported or denied: the coach still works */
    }
  }

  async start() {
    this.on = true;
    this.doc.addEventListener('visibilitychange', this.onVisible);
    await this.request();
  }

  async stop() {
    this.on = false;
    this.doc.removeEventListener('visibilitychange', this.onVisible);
    try {
      await this.sentinel?.release();
    } catch {
      /* already released */
    }
    this.sentinel = null;
  }
}
