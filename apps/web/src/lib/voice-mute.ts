/**
 * The one owner of the Live voice element's `muted`: it is muted while a fixed-line clip plays OR inside
 * a mute window the server asked for. Both paths recompute from the same two facts, so neither can undo
 * the other, and overlapping mutes extend to the later end.
 * The server can also end a window early (`release`, after an accepted stop): then only a playing clip keeps it muted.
 */
export interface MuteTarget {
  muted: boolean;
}

export interface MuterLike {
  muteFor(ms: number): void;
  /** End a mute window now (the server's accepted stop). A playing clip still mutes until it ends. */
  release(): void;
  /** Keep the voice muted whatever else happens, until released (a page opened from a call link). */
  hold?(on: boolean): void;
  setClip(playing: boolean): void;
  dispose(): void;
}

export class VoiceMuter implements MuterLike {
  private clip = false;
  private held = false;
  private until = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly el: MuteTarget,
    private readonly now: () => number = () => Date.now(),
  ) {}

  setClip(playing: boolean) {
    this.clip = playing;
    this.apply();
  }

  hold(on: boolean) {
    this.held = on;
    this.apply();
  }

  muteFor(ms: number) {
    this.until = Math.max(this.until, this.now() + ms);
    this.apply();
  }

  release() {
    this.until = 0;
    this.apply();
  }

  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private apply() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const left = this.until - this.now();
    this.el.muted = this.held || this.clip || left > 0;
    if (left > 0) this.timer = setTimeout(() => this.apply(), left + 1);
  }
}
