import { BeatClock, LANG_META, line as lineText, type Lang, type LineId } from '@naadi/core';
import { serverConfig } from './api';

/**
 * Everything the coach plays: the compression beat, scheduled on the audio clock so it
 * never drifts, and the spoken lines, from recorded voice packs or the phone's own voice.
 */

type SpeakingListener = (speaking: boolean) => void;

interface Manifest {
  langs: string[];
  ext: string;
}

/** How long a line may take to arrive before the phone's own voice reads it. */
const VOICE_WAIT_MS = 1800;

let manifestPromise: Promise<Manifest> | null = null;
function loadManifest(): Promise<Manifest> {
  manifestPromise ??= fetch('/audio/manifest.json')
    .then((r) => (r.ok ? (r.json() as Promise<Manifest>) : { langs: [], ext: 'mp3' }))
    .catch(() => ({ langs: [], ext: 'mp3' }));
  return manifestPromise;
}

export class AudioEngine {
  readonly ctx: AudioContext;
  private master: GainNode;
  private tickBus: GainNode;
  private voiceBus: GainNode;
  private tick: AudioBuffer;
  private accent: AudioBuffer;
  private clock: BeatClock | null = null;
  private beatTimer: number | null = null;
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  private queue: Promise<void> = Promise.resolve();
  private gen = 0;
  private current: { stop: () => void } | null = null;
  private listeners = new Set<SpeakingListener>();
  private speakingCount = 0;
  /** False when neither a voice pack nor a phone voice exists for the language. */
  voiceOk = true;

  constructor() {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.tickBus = this.ctx.createGain();
    this.tickBus.gain.value = 0.9;
    this.tickBus.connect(this.master);
    this.voiceBus = this.ctx.createGain();
    this.voiceBus.connect(this.master);
    this.tick = this.makeTick(1250, 0.9);
    this.accent = this.makeTick(1650, 1);
    void loadManifest();
  }

  /** Call inside a tap: browsers only allow sound after a user gesture. */
  unlock(): Promise<void> {
    return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume();
  }

  get running() {
    return this.ctx.state === 'running';
  }

  /** A short, woody click: a decaying sine with a little noise for the attack. */
  private makeTick(freq: number, level: number): AudioBuffer {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * 0.06);
    const buf = this.ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 70);
      const noise = (Math.random() * 2 - 1) * Math.exp(-t * 400) * 0.35;
      d[i] = level * env * (0.8 * Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(2 * Math.PI * freq * 2.01 * t)) + noise;
    }
    return buf;
  }

  // ---------------- beat ----------------

  startBeat(bpm = 110) {
    if (this.clock) return;
    this.clock = new BeatClock(this.ctx.currentTime * 1000 + 80, bpm);
    const pump = () => {
      if (!this.clock) return;
      const horizon = document.hidden ? 1500 : 140;
      for (const b of this.clock.due(this.ctx.currentTime * 1000, horizon)) {
        const src = this.ctx.createBufferSource();
        src.buffer = b.accent ? this.accent : this.tick;
        src.connect(this.tickBus);
        src.start(b.at / 1000);
      }
    };
    pump();
    this.beatTimer = window.setInterval(pump, 25);
  }

  stopBeat() {
    this.clock = null;
    if (this.beatTimer != null) clearInterval(this.beatTimer);
    this.beatTimer = null;
  }

  get beating() {
    return this.clock != null;
  }

  /** 0..1 through the current beat, read from the audio clock so the orb and the click agree. */
  beatPhase(): number {
    if (!this.clock) return 0;
    const lat = ((this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0) * 1000;
    return this.clock.phase(this.ctx.currentTime * 1000 - lat);
  }

  // ---------------- voice ----------------

  onSpeaking(fn: SpeakingListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get speaking() {
    return this.speakingCount > 0;
  }

  private setSpeaking(delta: number) {
    const was = this.speaking;
    this.speakingCount = Math.max(0, this.speakingCount + delta);
    if (was !== this.speaking) {
      // Duck the beat under the voice so words stay clear.
      this.tickBus.gain.setTargetAtTime(this.speaking ? 0.35 : 0.9, this.ctx.currentTime, 0.05);
      for (const l of this.listeners) l(this.speaking);
    }
  }

  /** A recorded line from the repo's voice pack, else the server's voice, else null (the phone speaks it). */
  private packBuffer(lang: Lang, id: LineId): Promise<AudioBuffer | null> {
    const key = `${lang}/${id}`;
    let p = this.buffers.get(key);
    if (!p) {
      p = (async () => {
        const m = await loadManifest();
        let url: string | null = null;
        if (m.langs.includes(lang)) url = `/audio/${lang}/${id}.${m.ext}`;
        else if ((await serverConfig()).voices) url = `/api/voice/${lang}/${id}`;
        if (!url) return null;
        try {
          const res = await fetch(url);
          if (!res.ok) return null;
          return await this.ctx.decodeAudioData(await res.arrayBuffer());
        } catch {
          return null;
        }
      })();
      // A failed fetch is tried again next time rather than remembered.
      p.then((b) => b ?? this.buffers.delete(key)).catch(() => this.buffers.delete(key));
      this.buffers.set(key, p);
    }
    return p;
  }

  /** Fetch and decode a language's lines ahead of time, so the first words play instantly. */
  preload(lang: Lang, ids: LineId[]) {
    for (const id of ids) void this.packBuffer(lang, id);
  }

  /**
   * Queue a line. Resolves when it has finished (or was cancelled), with how long it lasted.
   * `onStart` fires when it actually begins, with its expected duration, for the caption.
   */
  say(lang: Lang, id: LineId, onStart?: (durationMs: number) => void): Promise<void> {
    const gen = this.gen;
    const job = this.queue.then(async () => {
      if (gen !== this.gen) return;
      // Never keep a rescuer waiting on the network: after a moment the phone speaks instead.
      const buf = await Promise.race([this.packBuffer(lang, id), new Promise<null>((r) => setTimeout(() => r(null), VOICE_WAIT_MS))]);
      if (gen !== this.gen) return;
      if (buf) return this.playBuffer(buf, gen, onStart);
      return this.speakWithPhone(lang, lineText(lang, id), gen, onStart);
    });
    this.queue = job.catch(() => undefined);
    return this.queue;
  }

  /** Speak free text (the handover summary), with the server's voice when `fetchAudio` gives one. */
  sayText(text: string, lang: Lang, fetchAudio?: () => Promise<ArrayBuffer | null>): Promise<void> {
    const gen = this.gen;
    const job = this.queue.then(async () => {
      if (gen !== this.gen) return;
      if (fetchAudio) {
        try {
          const bytes = await fetchAudio();
          if (bytes) {
            const buf = await this.ctx.decodeAudioData(bytes);
            if (gen === this.gen) return this.playBuffer(buf, gen);
            return;
          }
        } catch {
          /* fall through to the phone's voice */
        }
      }
      return this.speakWithPhone(lang, text, gen);
    });
    this.queue = job.catch(() => undefined);
    return this.queue;
  }

  private playBuffer(buf: AudioBuffer, gen: number, onStart?: (ms: number) => void): Promise<void> {
    return new Promise((resolve) => {
      if (gen !== this.gen) return resolve();
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.voiceBus);
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        this.current = null;
        this.setSpeaking(-1);
        resolve();
      };
      src.onended = end;
      this.current = {
        stop: () => {
          try {
            src.stop();
          } catch {
            /* already stopped */
          }
          end();
        },
      };
      this.voiceOk = true; // a real voice is speaking, whatever happened to an earlier line
      this.setSpeaking(1);
      onStart?.(buf.duration * 1000);
      src.start();
    });
  }

  private phoneVoice(lang: Lang): SpeechSynthesisVoice | null {
    if (!('speechSynthesis' in window)) return null;
    const want = LANG_META[lang].bcp47.toLowerCase();
    const base = lang;
    const voices = speechSynthesis.getVoices();
    return (
      voices.find((v) => v.lang.toLowerCase().replace('_', '-') === want) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(base + '-') || v.lang.toLowerCase() === base) ??
      null
    );
  }

  private speakWithPhone(lang: Lang, text: string, gen: number, onStart?: (ms: number) => void): Promise<void> {
    const estimate = Math.max(1500, text.split(/\s+/).length * 420);
    const voice = this.phoneVoice(lang);
    if (!voice) {
      // No voice for this language on this phone: show the words and keep time, rather than mispronounce.
      this.voiceOk = false;
      return new Promise((resolve) => {
        this.setSpeaking(1);
        onStart?.(estimate);
        const t = window.setTimeout(() => {
          this.current = null;
          this.setSpeaking(-1);
          resolve();
        }, estimate);
        this.current = {
          stop: () => {
            clearTimeout(t);
            this.current = null;
            this.setSpeaking(-1);
            resolve();
          },
        };
      });
    }
    return new Promise((resolve) => {
      if (gen !== this.gen) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = 1;
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        this.current = null;
        this.setSpeaking(-1);
        resolve();
      };
      // Some Android voices never fire onend; never let that stall the coach.
      const guard = window.setTimeout(end, estimate * 2 + 2000);
      u.onend = end;
      u.onerror = end;
      this.current = {
        stop: () => {
          speechSynthesis.cancel();
          end();
        },
      };
      this.setSpeaking(1);
      onStart?.(estimate);
      speechSynthesis.speak(u);
    });
  }

  /** Drop whatever is playing and queued: a new state's words replace the old ones. */
  cancelSpeech() {
    this.gen++;
    this.current?.stop();
    this.current = null;
    this.queue = Promise.resolve();
  }

  /** Resolves when everything queued so far has been spoken. */
  idle(): Promise<void> {
    return this.queue;
  }

  close() {
    this.stopBeat();
    this.cancelSpeech();
    void this.ctx.close();
  }
}

let shared: AudioEngine | null = null;
/** One engine per page; create it inside the tap that starts a session. */
export function audioEngine(): AudioEngine {
  if (!shared || shared.ctx.state === 'closed') shared = new AudioEngine();
  return shared;
}
