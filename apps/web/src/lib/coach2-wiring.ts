import type { Lang, LineId } from '@naadi/core';
import { ClipPlayer, canSpeakCount, countVolume, countWordsDue, pickWordToSpeak, speakText, speechEngineBusy, speakCountWord, type ClipAudio } from './coach2-audio';
import { VoiceMuter, type MuteTarget } from './voice-mute';

/**
 * The pieces of the live coach that touch sound, built as plain objects so a test can drive them without a
 * DOM: the clip player and the server's mute share one owner of `audioEl.muted`, and the count loop speaks
 * at most the newest word.
 */

export interface ClipWiringDeps {
  audioEl: MuteTarget;
  outbox: { clipEnded: (line: LineId) => void; played: (id: number) => void; clipFailed?: (line: LineId) => void };
  onBlocked: () => void;
  fetch: (url: string) => Promise<Response>;
  createAudio: (url: string) => ClipAudio;
  objectUrl: { create: (b: Blob) => string; revoke: (u: string) => void };
  speak?: (text: string, lang: Lang, onEnd: (ok: boolean) => void) => void;
  liveVoice?: boolean;
  liveUp?: () => boolean;
}

export function createClipWiring(d: ClipWiringDeps) {
  const muter = new VoiceMuter(d.audioEl);
  const clips = new ClipPlayer({
    fetch: d.fetch,
    createAudio: d.createAudio,
    objectUrl: d.objectUrl,
    speak: d.speak ?? speakText,
    // Never writes audioEl.muted itself: the muter is the only owner.
    muteLive: (m) => muter.setClip(m),
    onClipEnded: (l) => d.outbox.clipEnded(l),
    onPlayed: (id) => d.outbox.played(id),
    onBlocked: d.onBlocked,
    ...(d.liveVoice ? { liveVoice: true } : {}),
    ...(d.liveUp ? { liveUp: d.liveUp } : {}),
    ...(d.outbox.clipFailed ? { onClipFailed: (l: LineId) => d.outbox.clipFailed!(l) } : {}),
  });
  return { muter, clips };
}

export interface CountSpeakerDeps {
  speak: (beat: 1 | 2 | 3 | 4, volume: number) => void;
  busy: () => boolean;
  volume: () => number;
  canSpeak: () => boolean;
  continuous?: boolean;
}

/** One call per animation frame with the time on the counting clock. Speaks at most the newest fresh word. */
export class CountSpeaker {
  private prev = -1;
  constructor(private readonly d: CountSpeakerDeps) {}

  tick(ms: number) {
    const due = countWordsDue(this.prev, ms, true, undefined, this.d.continuous);
    this.prev = ms;
    if (!this.d.canSpeak()) return;
    if (this.d.volume() <= 0) return; // ducked: another voice has the floor, the next beat after it is spoken
    const w = pickWordToSpeak(due, ms, this.d.busy());
    if (w) this.d.speak(w.beat, this.d.volume());
  }
}

export function browserCountSpeaker(lang: 'en' | 'hi', volume: () => number, continuous = false): CountSpeaker {
  return new CountSpeaker({ speak: (beat, v) => speakCountWord(lang, beat, v), busy: speechEngineBusy, volume, canSpeak: () => canSpeakCount(lang), continuous });
}

export { countVolume };
