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
export function countWordsDue(prevMs: number, nowMs: number, counting: boolean, bpm = DEFAULT_BPM, continuous = false): DueWord[] {
  if (!counting || nowMs <= prevMs) return [];
  const period = periodMs(bpm);
  if (continuous) {
    // No rests: one unbroken clock, so the words never restart from 1 except on the beat that is "1".
    const out: DueWord[] = [];
    for (let k = Math.max(0, Math.floor(prevMs / period)); k * period <= nowMs; k++) {
      const t = k * period;
      if (t > prevMs && t <= nowMs) out.push({ beat: ((k % 4) + 1) as DueWord['beat'], atMs: t });
    }
    return out;
  }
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

/** A beat more than this late is not spoken: a stale number is worse than a missed one. */
export const MAX_LATE_MS = 150;

/**
 * Of the beats due since the last look, speak only the newest, and only if it is fresh and the speech engine
 * is free. After a locked screen or a background tab every missed beat is due at once; none of them is spoken.
 */
export function pickWordToSpeak(due: DueWord[], nowMs: number, engineBusy: boolean): DueWord | null {
  const newest = due[due.length - 1];
  if (!newest || engineBusy || nowMs - newest.atMs >= MAX_LATE_MS) return null;
  return newest;
}

export function speechEngineBusy(): boolean {
  return typeof speechSynthesis !== 'undefined' && (speechSynthesis.speaking || speechSynthesis.pending);
}

/**
 * One voice at a time: while a clip or the Live voice can be heard the SPOKEN count is silent, and it is back at full volume on the
 * next beat when the speech ends. Only the sound is affected: the numbers on screen and the pace are one clock that never pauses.
 */
export function countVolume(a: { clip: boolean; live: boolean }): number {
  return a.clip || a.live ? 0 : 1;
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

let cancelActiveSpeech: (() => void) | null = null;

/**
 * Speak a line's text with the phone's voice. `onEnd(true)` only when the speech finished by itself; with no
 * speech engine, no voice for the language, an error or a cancel it is `onEnd(false)`, so nothing that was not
 * heard is ever reported as heard. Returns a function that cuts the line off: it ignores the line's own end
 * event from then on (Safari fires `end`, not `error`, on cancel), cancels the engine, and only then reports.
 */
export function speakText(text: string, lang: Lang, onEnd: (ok: boolean) => void): (() => void) | void {
  const voice = speechVoiceFor(lang);
  if (typeof speechSynthesis === 'undefined' || !voice) return onEnd(false);
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  let over = false;
  const end = (ok: boolean) => {
    if (over) return;
    over = true;
    if (cancelActiveSpeech === cancel) cancelActiveSpeech = null;
    onEnd(ok);
  };
  const cancel = () => {
    if (over) return;
    over = true; // marked cut off first, so a later end event is ignored
    if (cancelActiveSpeech === cancel) cancelActiveSpeech = null;
    speechSynthesis.cancel();
    onEnd(false);
  };
  cancelActiveSpeech = cancel;
  u.onend = () => end(true);
  u.onerror = () => end(false);
  speechSynthesis.speak(u);
  return cancel;
}

/** Cancel everything the speech engine is saying. A fallback line being spoken is reported as not heard. */
export function cancelAllSpeech() {
  if (cancelActiveSpeech) cancelActiveSpeech();
  else if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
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
  duration?: number;
  play(): Promise<unknown>;
  pause(): void;
}

export interface ClipDeps {
  fetch: (url: string) => Promise<Response>;
  createAudio: (url: string) => ClipAudio;
  objectUrl: { create: (b: Blob) => string; revoke: (u: string) => void };
  /** May return a function that cuts the spoken line off (cancelling the engine). */
  speak: (text: string, lang: Lang, onEnd: (ok: boolean) => void) => (() => void) | void;
  muteLive: (muted: boolean) => void;
  onClipEnded: (line: LineId) => void;
  onPlayed: (confirmationId: number) => void;
  /** The browser refused to play (needs a tap): show the tap-to-resume prompt. */
  onBlocked?: () => void;
  lineText?: (lang: Lang, id: LineId) => string;
  /** English and Hindi on the web coach: the recorded line is fetched in the Live voice, and the phone's own speech is never used. */
  liveVoice?: boolean;
}

const BLOB_TIMEOUT_MS = 8000;
const UNKNOWN_DURATION_MS = 15_000;
const END_SLACK_MS = 3000;

/**
 * Plays a fixed line as a clip and mutes the Live voice while it plays.
 *
 * `clipEnded` is always reported when the line is over, however it ended. `played` (which lets the server
 * accept a stop reply to that question) is reported ONLY when the question was really heard: the clip's own
 * `ended` event, or the phone's own speech finishing without error. A blocked play(), a fetch or audio error
 * with no working speech, a cancelled speech, a timeout or a newer clip replacing this one all report
 * `clipEnded` only, so the server's confirmation stays unplayed and a stop cannot hang on a question nobody heard.
 */
export class ClipPlayer {
  playing = false;
  /** Which play this is (changes with every clip), and the length of the one playing when it is known. */
  token = 0;
  durationMs: number | null = null;
  private current = 0;
  private abortActive: (() => void) | null = null;
  /** The clip playing is a confirming question: nothing but a button may cut it off, so a clip that arrives waits here. */
  private confirming = false;
  private waiting: PlayEvent[] = [];
  constructor(private readonly d: ClipDeps) {}

  /**
   * The caller started speaking: a clip that is not the confirming question is cut off at once (so the phone's echo canceller
   * releases the microphone). The confirming question keeps playing.
   */
  duck(): boolean {
    if (!this.playing || this.confirming) return false;
    this.abortActive?.();
    return true;
  }

  async play(ev: PlayEvent): Promise<void> {
    if (this.playing && this.confirming) {
      this.waiting.push(ev); // queued behind the question
      return;
    }
    this.abortActive?.(); // a new play stops the previous clip
    this.confirming = ev.confirmationId !== undefined;
    const id = ++this.current;
    this.token = id;
    this.durationMs = null;
    this.playing = true;
    this.d.muteLive(true);
    let done = false;
    let fellBack = false;
    let url: string | null = null;
    let audio: ClipAudio | null = null;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let cancelSpeech: (() => void) | void;
    const finish = (heard: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(watchdog);
      if (this.abortActive === abort) this.abortActive = null;
      if (url) this.d.objectUrl.revoke(url);
      if (id === this.current) {
        this.playing = false;
        this.confirming = false;
        this.d.muteLive(false);
      }
      this.d.onClipEnded(ev.line);
      if (heard && ev.confirmationId !== undefined) this.d.onPlayed(ev.confirmationId);
      if (id === this.current && this.waiting.length) {
        const next = this.waiting.shift()!;
        void this.play(next);
      }
    };
    const abort = () => {
      // A line being spoken is cut off BEFORE Live is unmuted, so the two are never audible together.
      cancelSpeech?.();
      try {
        audio?.pause();
      } catch {
        /* already gone */
      }
      finish(false);
    };
    this.abortActive = abort;
    const fallback = () => {
      if (done || fellBack) return;
      fellBack = true;
      clearTimeout(watchdog);
      // Never the phone's own speech on the web coach in English or Hindi: the clip simply did not play (the server and the buttons carry on).
      if (this.d.liveVoice && (ev.lang === 'en' || ev.lang === 'hi')) return finish(false);
      const text = (this.d.lineText ?? lineText)(ev.lang, ev.line);
      cancelSpeech = this.d.speak(text, ev.lang, (ok) => finish(ok));
      watchdog = setTimeout(abort, UNKNOWN_DURATION_MS + END_SLACK_MS);
    };
    try {
      const res = await this.d.fetch(`/api/voice/${ev.lang}/${ev.line}${this.d.liveVoice && (ev.lang === 'en' || ev.lang === 'hi') ? '?voice=live' : ''}`);
      if (done) return;
      if (!res.ok) return fallback();
      const blob = await Promise.race([res.blob(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('blob timeout')), BLOB_TIMEOUT_MS))]);
      if (done) return;
      url = this.d.objectUrl.create(blob);
      audio = this.d.createAudio(url);
      audio.onended = () => finish(true);
      audio.onerror = fallback;
      // The watchdog is armed BEFORE play(): a play() that never settles (a stalled load, a call banner) must not keep the clip
      // "playing" (and the Live voice muted) for ever.
      watchdog = setTimeout(abort, UNKNOWN_DURATION_MS + END_SLACK_MS);
      try {
        await audio.play();
      } catch {
        // Refused (screen lock, no tap yet): ask for a tap. Nothing was heard.
        this.d.onBlocked?.();
        return finish(false);
      }
      if (done) return;
      const ms = audio.duration && Number.isFinite(audio.duration) ? audio.duration * 1000 : UNKNOWN_DURATION_MS;
      if (id === this.current) this.durationMs = ms;
      clearTimeout(watchdog);
      watchdog = setTimeout(abort, ms + END_SLACK_MS); // pauses the stalled clip first, then unmutes Live
    } catch {
      fallback();
    }
  }
}

/** A duck's hard cap: a recorded clip is never allowed to silence the spoken count for longer than its known length plus 2 s (12 s if unknown). */
export const DUCK_UNKNOWN_CAP_MS = 12_000;
export const DUCK_SLACK_MS = 2000;

export class ClipDuckCap {
  private since: number | null = null;
  private key = -1;
  /** True while the clip may duck the count. Resets with every new clip (`key`) and when nothing plays. */
  active(playing: boolean, key: number, durationMs: number | null, nowMs: number): boolean {
    if (!playing) {
      this.since = null;
      return false;
    }
    if (this.since === null || key !== this.key) {
      this.key = key;
      this.since = nowMs;
    }
    const cap = durationMs !== null ? durationMs + DUCK_SLACK_MS : DUCK_UNKNOWN_CAP_MS;
    return nowMs - this.since <= cap;
  }
}

/** The caller is speaking when the microphone is above this level for this many reads in a row (100 ms apart). */
export const CALLER_DUCK_LEVEL = 0.05;
export const CALLER_DUCK_READS = 3;

/** Feeds mic levels; true once when sustained caller speech begins (and again only after a quiet read). */
export class CallerDuck {
  private run = 0;
  private fired = false;
  read(maxAbs: number): boolean {
    if (maxAbs > CALLER_DUCK_LEVEL) {
      this.run++;
      if (this.run >= CALLER_DUCK_READS && !this.fired) {
        this.fired = true;
        return true;
      }
    } else {
      this.run = 0;
      this.fired = false;
    }
    return false;
  }
}

/** The level (0 to 1) above which the Live voice counts as audible, how long it must have been audible, and how long silent it must be. */
export const VOICE_AUDIBLE_LEVEL = 0.04;
export const VOICE_MIN_AUDIBLE_MS = 150;
export const VOICE_SILENT_MS = 400;

/**
 * Has the Live voice finished saying the confirming question? Armed only when the server says which question it asked (so the
 * voice that was audible before the ask can never count), it reports the id once the voice has been audible for a moment and then
 * silent for 400 ms. Pure: fed with levels and the time.
 */
export class VoiceEndDetector {
  private id: number | null = null;
  private firstLoud: number | null = null;
  private lastLoud: number | null = null;
  private loudMs = 0;
  private prev: number | null = null;

  arm(id: number): void {
    this.id = id;
    this.firstLoud = this.lastLoud = this.prev = null;
    this.loudMs = 0;
  }

  cancel(): void {
    this.id = null;
  }

  /** Returns the armed id exactly once, when the voice has been audible and is now silent. */
  feed(level: number, nowMs: number): number | null {
    if (this.id === null) return null;
    const dt = this.prev === null ? 0 : Math.min(500, nowMs - this.prev);
    this.prev = nowMs;
    if (level > VOICE_AUDIBLE_LEVEL) {
      this.firstLoud ??= nowMs;
      this.lastLoud = nowMs;
      this.loudMs += dt;
      return null;
    }
    if (this.lastLoud !== null && this.loudMs >= VOICE_MIN_AUDIBLE_MS && nowMs - this.lastLoud >= VOICE_SILENT_MS) {
      const id = this.id;
      this.id = null;
      return id;
    }
    return null;
  }
}
