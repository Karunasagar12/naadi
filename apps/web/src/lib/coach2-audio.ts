import { line as lineText, periodMs, DEFAULT_BPM, type Lang, type LineId } from '@naadi/core';
import { COUNT_OFF_MS, COUNT_ON_MS } from './coach2-count';

/**
 * Sound for the live coach (no tick, no generated clips). The spoken count uses the browser's
 * speechSynthesis (no voices are generated or fetched for it); fixed-line clips come from the existing
 * /api/voice endpoint. The count is a clock: this file only decides which word falls when, never
 * whether CPR runs.
 */

export const COUNT_WORDS: Record<'en' | 'hi', readonly [string, string, string, string]> = {
  en: ['one', 'two', 'three', 'four'],
  hi: ['एक', 'दो', 'तीन', 'चार'],
};
const SPEECH_LANG: Record<'en' | 'hi', string> = { en: 'en-IN', hi: 'hi-IN' };

export interface DueWord {
  beat: 1 | 2 | 3 | 4;
  /** Time of the beat on the counting clock (ms since counting began). */
  atMs: number;
}

/**
 * The beats that fall in (prevMs, nowMs] on the counting clock: nothing when `counting` is false and
 * nothing during the 10 s rests. Each burst restarts at "one". Pass prevMs = -1 for the first window.
 */
export function countWordsDue(prevMs: number, nowMs: number, counting: boolean, bpm = DEFAULT_BPM): DueWord[] {
  if (!counting || nowMs <= prevMs) return [];
  const period = periodMs(bpm);
  const cycle = COUNT_ON_MS + COUNT_OFF_MS;
  const out: DueWord[] = [];
  for (let c = Math.max(0, Math.floor(prevMs / cycle)); c * cycle <= nowMs; c++) {
    for (let k = 0; k * period < COUNT_ON_MS; k++) {
      const t = c * cycle + k * period;
      if (t > prevMs && t <= nowMs) out.push({ beat: ((k % 4) + 1) as DueWord['beat'], atMs: t });
    }
  }
  return out;
}

/** The count drops to 40% while a clip or the Live voice can be heard, and is never switched off. */
export function countVolume(a: { clip: boolean; live: boolean }): number {
  return a.clip || a.live ? 0.4 : 1;
}

export function speechVoiceFor(lang: Lang): SpeechSynthesisVoice | null {
  if (lang !== 'en' && lang !== 'hi') return null;
  if (typeof speechSynthesis === 'undefined') return null;
  const want = SPEECH_LANG[lang].slice(0, 2);
  return speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(want)) ?? null;
}

/** False when the phone has no voice for the language: the screen then shows the visual count only. */
export function canSpeakCount(lang: Lang): boolean {
  return speechVoiceFor(lang) !== null;
}

export function speakCountWord(lang: 'en' | 'hi', beat: 1 | 2 | 3 | 4, volume: number) {
  const voice = speechVoiceFor(lang);
  if (!voice) return;
  const u = new SpeechSynthesisUtterance(COUNT_WORDS[lang][beat - 1]);
  u.voice = voice;
  u.lang = voice.lang;
  u.volume = volume;
  u.rate = 1.15;
  speechSynthesis.speak(u);
}

/** Speak a line's text with the phone's voice, then call `onEnd` (also when no voice exists). */
export function speakText(text: string, lang: Lang, onEnd: () => void) {
  if (typeof speechSynthesis === 'undefined') return onEnd();
  const u = new SpeechSynthesisUtterance(text);
  const voice = speechVoiceFor(lang);
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  }
  u.onend = onEnd;
  u.onerror = onEnd;
  speechSynthesis.speak(u);
}

export interface PlayEvent {
  line: LineId;
  lang: Lang;
  confirmationId?: number;
}

export interface ClipAudio {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onended: ((this: any, ev: Event) => any) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((this: any, ev: any) => any) | null;
  play(): Promise<unknown>;
  pause(): void;
}

export interface ClipDeps {
  fetch: (url: string) => Promise<Response>;
  createAudio: (url: string) => ClipAudio;
  objectUrl: { create: (b: Blob) => string; revoke: (u: string) => void };
  speak: (text: string, lang: Lang, onEnd: () => void) => void;
  muteLive: (muted: boolean) => void;
  onClipEnded: (line: LineId) => void;
  onPlayed: (confirmationId: number) => void;
  lineText?: (lang: Lang, id: LineId) => string;
}

/**
 * Plays a fixed line as a clip. It mutes the Live voice while the clip plays. When the clip ends it
 * reports `clipEnded`, and `played` too if the server asked with a confirmationId (that is what lets the
 * server accept a stop reply: the question really finished). If the clip cannot be fetched or played, the
 * line's own text is spoken by the phone instead and reported the same way.
 */
export class ClipPlayer {
  playing = false;
  private current = 0;
  constructor(private readonly d: ClipDeps) {}

  async play(ev: PlayEvent): Promise<void> {
    const id = ++this.current;
    this.playing = true;
    this.d.muteLive(true);
    let done = false;
    let fellBack = false;
    let url: string | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (url) this.d.objectUrl.revoke(url);
      if (id === this.current) {
        this.playing = false;
        this.d.muteLive(false);
      }
      this.d.onClipEnded(ev.line);
      if (ev.confirmationId !== undefined) this.d.onPlayed(ev.confirmationId);
    };
    const fallback = () => {
      if (done || fellBack) return;
      fellBack = true;
      const text = (this.d.lineText ?? lineText)(ev.lang, ev.line);
      this.d.speak(text, ev.lang, finish);
    };
    try {
      const res = await this.d.fetch(`/api/voice/${ev.lang}/${ev.line}`);
      if (!res.ok) return fallback();
      url = this.d.objectUrl.create(await res.blob());
      const audio = this.d.createAudio(url);
      audio.onended = finish;
      audio.onerror = fallback;
      await audio.play().catch(fallback);
    } catch {
      fallback();
    }
  }
}
