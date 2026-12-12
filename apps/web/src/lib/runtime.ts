import {
  DEMO_LANG,
  DEMO_SCRIPT,
  LINE_IDS,
  matchIntent,
  buildHandover,
  decideNoMatch,
  NO_MATCH_MEMORY_START,
  initialState,
  step,
  ui,
  type CoachEvent,
  type CoachState,
  type Effect,
  type HandoverEvent,
  type HandoverSummary,
  type Intent,
  type Lang,
  type LineId,
  type Mode,
  type TimerId,
  type NetworkState,
  type NoMatchMemory,
} from '@naadi/core';
import type { AudioEngine } from './audio';
import { IncidentSync, fetchHandoverAudio, serverConfig, type IncidentHandle } from './api';
import { SttClient, type Heard, type SttStatus } from './stt';
import { NetClient } from './net';

export interface Caption {
  lang: Lang;
  line: LineId;
  startedAt: number;
  durationMs: number;
}

export interface View {
  state: CoachState;
  caption: Caption | null;
  heard: { text: string; at: number; matched: boolean } | null;
  partial: string | null;
  langGrid: boolean;
  stt: SttStatus;
  /** Listening has failed (denied, unavailable or given up) and has not come back; stays true through retries. */
  listeningOff: boolean;
  voiceOk: boolean;
  online: boolean;
  alertAt: number | null;
  handover: HandoverSummary | null;
  incident: IncidentHandle | null;
  /** Who is coming: helpers, the ambulance, the hospital (simulated in the prototype). */
  net: NetworkState | null;
  located: boolean;
}

/** How many times speech can push a question's no-answer wait back by 6 s. */
const MAX_NOISE_EXTENSIONS = 2;

/** Speech that begins, or is final, within this long of Naadi's own voice ending is treated as its echo. */
const ECHO_WINDOW_MS = 700;

const BUTTON_LABEL: Record<Intent, Parameters<typeof ui>[1]> = {
  YES: 'yes',
  NO: 'no',
  UNSURE: 'notSure',
  NOT_BREATHING: 'notBreathing',
  BREATHING: 'breathing',
  TIRED: 'tired',
  SCARED: 'scared',
  AMBULANCE: 'ambulance',
  ARRIVED: 'ambulance',
  REPEAT: 'repeat',
};

/**
 * Runs one coaching session: feeds events to the pure state machine and carries out its
 * effects with real audio, timers, the microphone, location and the network.
 * Nothing here can stop the beat on its own; only the machine decides that.
 */
export class CoachRuntime {
  private s: CoachState;
  private view: View;
  private listeners = new Set<() => void>();
  private timers = new Map<TimerId, number>();
  private speechGen = 0;
  private records: HandoverEvent[] = [];
  private sync: IncidentSync;
  private stt: SttClient | null = null;
  private net: NetClient | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private disposed = false;
  private scriptTimers: number[] = [];
  private started = false;
  private connected = false;
  /** Bumps on every phase change, so the no-match reply is once per question. */
  private episode = 0;
  /** Bumps whenever CPR starts afresh, so the no-match allowance resets after a recovery. */
  private stretch = 0;
  private noMatch: NoMatchMemory = NO_MATCH_MEMORY_START;
  /** NO_VOICE is spoken once per session, however often listening drops. */
  private toldNoVoice = false;
  private noVoicePending = false;
  private noVoiceQueued = false;
  private noVoiceCutOffs = 0;
  /** When Naadi last stopped speaking, and whether the current utterance began under its voice: both mean an echo, not a rescuer. */
  private spokeEndAt = 0;
  private echoSuspect = false;
  private offSpeaking: (() => void) | null = null;

  constructor(
    readonly mode: Mode,
    private readonly startLang: Lang | null,
    private readonly audio: AudioEngine,
    /** Practice only: the rescuer's words come from the demo script instead of the microphone. */
    readonly scripted = false,
  ) {
    const lang = startLang;
    this.s = initialState(lang ?? 'en');
    this.sync = new IncidentSync(mode, lang);
    this.view = {
      state: this.s,
      caption: null,
      heard: null,
      partial: null,
      langGrid: false,
      stt: 'off',
      listeningOff: false,
      voiceOk: true,
      online: true,
      alertAt: null,
      handover: null,
      incident: null,
      located: false,
      net: null,
    };
    this.sync.onChange(() => {
      this.patch({ online: this.sync.online, incident: this.sync.handle });
      // Started offline? Bring up listening and the network once the session reaches the server.
      if (this.sync.handle && this.started) void this.connect(this.sync.handle);
      if (this.sync.online) this.stt?.reconnect();
    });
    if (lang) audio.preload(lang, LINE_IDS);
    this.offSpeaking = audio.onSpeaking((speaking) => {
      if (!speaking) this.spokeEndAt = Date.now();
    });
  }

  // ---------- subscription for React ----------

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.view;

  private patch(p: Partial<View>) {
    this.view = { ...this.view, ...p };
    for (const l of this.listeners) l();
  }

  // ---------- lifecycle ----------

  async start() {
    void this.keepAwake();
    document.addEventListener('visibilitychange', this.onVisible);
    this.dispatch({ type: 'START', mode: this.mode, lang: this.startLang, now: Date.now() });
    window.addEventListener('online', this.onOnline);
    const handle = await this.sync.start();
    this.started = true;
    if (handle) await this.connect(handle);
    else if (!this.scripted) this.patch({ stt: 'connecting' });
  }

  private onOnline = () => this.stt?.reconnect();

  /** Everything that needs the server: who is coming, and the microphone. Runs once. */
  private async connect(handle: NonNullable<IncidentSync['handle']>) {
    if (this.connected || this.disposed) return;
    this.connected = true;
    const cfg = await serverConfig();
    if (this.disposed) return;
    {
      this.net = new NetClient(handle, {
        state: (net) => this.patch({ net }),
        // News is spoken by the machine (only during CPR); an arrival is only ever a question to the rescuer.
        cue: (c) => this.dispatch('news' in c ? { type: 'NEWS', line: c.news, now: Date.now() } : { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: Date.now() }),
      });
      this.net.start();
    }
    if (this.scripted) {
      this.patch({ stt: 'off' });
      return;
    }
    if (handle && cfg.stt && typeof navigator.mediaDevices?.getUserMedia === 'function' && 'audioWorklet' in this.audio.ctx) {
      this.stt = new SttClient(this.audio, handle, this.s.langLocked ? this.s.lang : null, {
        onStatus: (stt) => this.onSttStatus(stt),
        onFinal: (h) => this.onHeard(h),
        onPartial: (text) => this.patch({ partial: text }),
        onSpeech: (talking) => this.onTalking(talking),
      });
      void this.stt.start();
    } else {
      this.onSttStatus(cfg.stt ? 'error' : 'unavailable');
    }
  }

  /** Listening went away for good (not a reconnect): say so once, by voice, besides the chip. Never touches the machine. */
  private onSttStatus(stt: SttStatus) {
    if (stt === 'denied' || stt === 'unavailable' || stt === 'error') this.patch({ stt, listeningOff: true });
    else if (stt === 'listening') {
      this.patch({ stt, listeningOff: false });
      this.noVoicePending = false; // recognition is back: no need to say it is gone
    }
    else this.patch({ stt });
    if (stt === 'denied' || stt === 'unavailable' || stt === 'error') this.noVoicePending = true;
    this.sayNoVoice();
  }

  /**
   * Waits until the first question is up (a phase change drops queued speech, and the language
   * is not known before that), then speaks NO_VOICE once.
   */
  private sayNoVoice() {
    if (!this.noVoicePending || this.toldNoVoice || this.noVoiceQueued || this.disposed) return;
    if (this.s.phase === 'IDLE' || this.s.phase === 'LISTEN') return;
    this.noVoiceQueued = true;
    // Told only when it plays to the end. A phase change (cancelSpeech) can drop it before it starts, or cut it off
    // mid-line; then it is queued again (a line cut off after starting is re-queued once, then left).
    const gen = this.speechGen;
    let started = false;
    void this.speak(this.s.lang, 'NO_VOICE', () => (started = true)).then(() => {
      this.noVoiceQueued = false;
      const completed = started && gen === this.speechGen;
      if (completed || (started && this.noVoiceCutOffs++ >= 1)) {
        this.toldNoVoice = true;
        this.noVoicePending = false;
      }
      this.sayNoVoice();
    });
  }

  dispose() {
    this.disposed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const t of this.scriptTimers) clearTimeout(t);
    this.audio.stopBeat();
    this.audio.cancelSpeech();
    this.offSpeaking?.();
    this.stt?.stop();
    this.net?.stop();
    void this.wakeLock?.release().catch(() => undefined);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onOnline);
    this.sync.dispose();
  }

  end() {
    this.sync.push({ kind: 'ended' });
    this.dispose();
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') void this.keepAwake();
  };

  private async keepAwake() {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      if (wl) this.wakeLock = await wl.request('screen');
    } catch {
      /* not supported or denied: the coach still works */
    }
  }

  // ---------- input ----------

  /** A button press: the same as saying it, and logged in the family's words. */
  /** `label` is the button the family pressed, so the console shows "Not responding" rather than the bare "No" it means. */
  tap(intent: Intent, label: Parameters<typeof ui>[1] = BUTTON_LABEL[intent]) {
    const lang = this.s.lang;
    this.sync.push({ kind: 'utterance', text: ui(lang, label), lang, source: 'button', intent });
    this.dispatch({ type: 'INTENT', intent, source: 'button', now: Date.now() });
  }

  ready() {
    this.dispatch({ type: 'READY', now: Date.now() });
  }

  /** The crew stepped back or the patient got worse: back to hands on the chest. */
  resume() {
    this.patch({ handover: null });
    this.dispatch({ type: 'RESUME', now: Date.now() });
  }

  chooseLang(lang: Lang) {
    this.audio.preload(lang, LINE_IDS);
    this.stt?.setLang(lang);
    this.sync.push({ kind: 'lang', lang });
    this.dispatch({ type: 'LANG', lang, now: Date.now() });
  }

  private onHeard(h: Heard) {
    this.patch({ heard: { text: h.text, at: Date.now(), matched: h.intent != null }, partial: null });
    const now = Date.now();
    // First words also tell us the language, unless the family already picked one.
    if (h.lang && !this.s.langLocked && (h.confidence == null || h.confidence >= 0.5)) {
      this.audio.preload(h.lang, LINE_IDS);
      this.stt?.setLang(h.lang);
      this.sync.push({ kind: 'lang', lang: h.lang });
      if (h.intent) {
        // Switch language silently, then act on what they said.
        this.s = { ...this.s, lang: h.lang, langLocked: true };
      } else {
        this.dispatch({ type: 'LANG', lang: h.lang, now });
        this.echoSuspect = false; // that utterance is done
        return;
      }
    }
    if (h.intent) this.dispatch({ type: 'INTENT', intent: h.intent, source: 'voice', now });
    else this.replyNoMatch(now);
    this.echoSuspect = false; // that utterance is done
  }

  /** Nothing matched: one short "say it again, or tap a button", rate-limited. Speech only; no event reaches the machine. */
  private replyNoMatch(now: number) {
    if (this.scripted) return; // the demo's rescuer is a script, not a person who needs prompting
    // A final just after (or begun during) Naadi's own voice is its echo, not the rescuer.
    if (this.echoSuspect || now - this.spokeEndAt < ECHO_WINDOW_MS) return;
    const d = decideNoMatch({ phase: this.s.phase, episode: this.episode, stretch: this.stretch, now, speaking: this.audio.speaking, questionSpoken: this.timers.has('answer') }, this.noMatch);
    this.noMatch = d.memory;
    if (d.reply) void this.speak(this.s.lang, 'NO_MATCH');
  }

  // ---------- scripted demo ----------

  private scheduleScript(phase: CoachState['phase']) {
    for (const t of this.scriptTimers) clearTimeout(t);
    this.scriptTimers = [];
    const gen = this.speechGen;
    for (const line of DEMO_SCRIPT.filter((l) => l.phase === phase)) {
      const fire = () => {
        if (this.disposed || this.s.phase !== phase) return;
        void this.audio.idle().then(() => this.s.phase === phase && this.sayScripted(line.text));
      };
      if (phase === 'CPR') this.scriptTimers.push(window.setTimeout(fire, line.afterMs));
      else
        void this.audio.idle().then(() => {
          if (gen === this.speechGen) this.scriptTimers.push(window.setTimeout(fire, line.afterMs));
        });
    }
  }

  /** Say a scripted line: matched here like speech, and logged on the server marked as scripted. */
  private sayScripted(text: string) {
    if (this.disposed) return;
    const lang = this.s.langLocked ? this.s.lang : null;
    const handle = this.sync.handle;
    if (handle)
      void fetch(`/api/incidents/${handle.id}/script`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-incident-token': handle.token },
        body: JSON.stringify({ text, lang: lang ?? DEMO_LANG }),
      }).catch(() => undefined);
    const m = matchIntent(text, lang);
    this.onHeard({ text, lang: DEMO_LANG, intent: m?.intent ?? null, confidence: 1 });
  }

  /** Pushes of the "no answer" timer so far for the open question (capped, reset whenever a fresh answer wait starts). */
  private noiseExtensions = 0;

  /**
   * While someone is talking, don't let the "no answer" timer fire under them. Capped at
   * MAX_NOISE_EXTENSIONS per question so a noisy room can't hold the question open forever.
   */
  private onTalking(talking: boolean) {
    if (talking) this.echoSuspect = this.audio.speaking || Date.now() - this.spokeEndAt < ECHO_WINDOW_MS;
    if (talking && this.timers.has('answer') && this.noiseExtensions < MAX_NOISE_EXTENSIONS) {
      this.noiseExtensions++;
      this.clearTimer('answer');
      this.setTimer('answer', 6000);
    }
  }

  // ---------- the machine ----------

  dispatch(e: CoachEvent) {
    if (this.disposed) return;
    const before = this.s;
    const { state, effects } = step(before, e);
    this.s = state;
    if (state.phase !== before.phase) {
      this.episode++;
      if (state.phase === 'CPR' && before.phase !== 'CONFIRM_BREATHING' && before.phase !== 'CONFIRM_AMBULANCE') this.stretch++;
      // New state, new words: drop anything still queued from the last one.
      this.speechGen++;
      this.audio.cancelSpeech();
      this.sync.push({ kind: 'phase', phase: state.phase });
      if (this.scripted) this.scheduleScript(state.phase);
    }
    this.patch({ state });
    for (const fx of effects) this.run(fx);
    this.sayNoVoice(); // queued behind this state's own lines
  }

  private run(fx: Effect) {
    switch (fx.type) {
      case 'say':
        void this.speak(fx.lang, fx.line);
        break;
      case 'ask': {
        const gen = this.speechGen;
        void this.speak(fx.lang, fx.line).then(() => {
          if (gen === this.speechGen) this.startTimer('answer', fx.timeoutMs);
        });
        break;
      }
      case 'timer':
        if (fx.afterSpeech) {
          const gen = this.speechGen;
          void this.audio.idle().then(() => {
            if (gen === this.speechGen) this.startTimer(fx.id, fx.ms);
          });
        } else this.startTimer(fx.id, fx.ms);
        break;
      case 'clearTimer':
        this.clearTimer(fx.id);
        break;
      case 'beat':
        if (fx.on) this.audio.startBeat();
        else this.audio.stopBeat();
        break;
      case 'alert':
        this.patch({ alertAt: Date.now() });
        this.locate();
        break;
      case 'langGrid':
        this.patch({ langGrid: fx.show });
        break;
      case 'record':
        this.records.push({ at: Date.now(), kind: fx.kind, detail: fx.detail });
        this.sync.push({ kind: 'record', record: fx.kind, detail: fx.detail });
        break;
      case 'handover': {
        const summary = buildHandover(this.s, Date.now(), this.records);
        this.patch({ handover: summary });
        this.sync.push({ kind: 'handover', lines: summary.lines, ...(summary.family ? { family: summary.family } : {}) });
        break;
      }
    }
  }

  private speak(lang: Lang, line: LineId, onStart?: () => void) {
    return this.audio.say(lang, line, (durationMs) => {
      onStart?.();
      this.patch({ caption: { lang, line, startedAt: performance.now(), durationMs }, voiceOk: this.audio.voiceOk });
    });
  }

  /** Read the handover aloud in English for the crew, with the server voice when there is one. */
  readHandover() {
    const h = this.view.handover;
    if (!h) return;
    const handle = this.sync.handle;
    void this.audio.sayText(h.spoken, 'en', handle ? () => fetchHandoverAudio(handle, h.spoken, 'en') : undefined);
  }

  /** Start a timer the machine asked for. A fresh "answer" wait gets a fresh noise allowance. */
  private startTimer(id: TimerId, ms: number) {
    if (id === 'answer') this.noiseExtensions = 0;
    this.setTimer(id, ms);
  }

  private setTimer(id: TimerId, ms: number) {
    this.clearTimer(id);
    this.timers.set(
      id,
      window.setTimeout(() => {
        this.timers.delete(id);
        this.dispatch({ type: 'TIMER', id, now: Date.now() });
      }, ms),
    );
  }

  private clearTimer(id: TimerId) {
    const t = this.timers.get(id);
    if (t != null) clearTimeout(t);
    this.timers.delete(id);
  }

  private locate() {
    if (!('geolocation' in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        this.sync.push({
          kind: 'location',
          lat: Math.round(p.coords.latitude * 1e5) / 1e5,
          lng: Math.round(p.coords.longitude * 1e5) / 1e5,
          accuracy: p.coords.accuracy != null ? Math.round(p.coords.accuracy) : null,
        });
        this.patch({ located: true });
      },
      () => this.patch({ located: false }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }

  get beatPhase() {
    return this.audio.beatPhase();
  }
}
