import type { Lang, LineId } from '@naadi/core';
import type { LiveCallSocket, OpenAIClient } from '../agent/openai.js';
import { openingHint, readExactly } from '../agent/prompts.js';
import type { AgentSession, AgentTimers } from '../agent/session.js';
import { OWN_WORDS_GRACE_MS, type AgentTransport, type OperatorHooks } from '../agent/transport.js';
import { bufferToPcm, downsample24to8, frameStats, inboundFormat, inboundToPcm24, inboundToUlaw8k, peak, ulawEncode, type InboundFormat } from './g711.js';
import { operatorLines } from './operator-lines.js';
import { messageShape, type VobizClient } from './vobiz.js';

/**
 * One phone call: Vobiz's stream socket on one side, a GPT-Live WebSocket on the other, and the incident's
 * `AgentSession` in the middle. Every sound the caller hears passes through here, so it can be dropped. The bridge
 * never touches the machine: it relays audio, tells the session what was heard, and hangs up.
 */

export type { LiveFormat } from '../agent/prompts.js';
import type { LiveFormat } from '../agent/prompts.js';

/** Loudness above which a frame of the Live voice counts as speech (0 to 1). */
export const LOUD = 0.02;
/** A line counts as heard to the end this long after its audio went quiet. */
export const QUIET_MS = 600;
/** A line that has not begun within this long was not heard at all. */
export const START_WITHIN_MS = 4000;
/** How long Live may take to start before the other format is tried. */
export const LIVE_READY_MS = 10_000;

export interface CallBridgeDeps {
  vobiz: VobizClient;
  openai: OpenAIClient;
  agent: AgentSession;
  /** The operator's tools (send_link, end_call) for this call's session. */
  operator?: OperatorHooks;
  /** Vobiz's call id, for hanging up. Never logged. */
  callId: string;
  liveConfig: (format: LiveFormat) => object;
  /** The operator's first words, asked of the Live voice once the call and Live are both up. */
  opening: string;
  sendToVobiz: (text: string) => void;
  /** Closes the stream socket. */
  endVobiz: () => void;
  now: () => number;
  timers: AgentTimers;
  /** The longest a call may last. */
  maxMs: number;
  /** How long a dropped Live session may take to come back. */
  reconnectMs?: number;
  /** The call is ended if no voice is heard this long after the stream starts, or after a reconnect (default 6 s). */
  noVoiceMs?: number;
  /** The stream is closed if neither a `start` nor any frame arrives this long after it opened (default 30 s). */
  startWaitMs?: number;
  /** A one-line description of the stream socket (ready state, frames and bytes seen), for the log when no start comes. */
  socketState?: () => string;
  onEnded?: (reason: string) => void;
  /** One INFO line per call event (never a transcript, a number or a value). Optional. */
  log?: (line: string) => void;
  /** A short id for this call in the log lines (derived from the call id, never the id itself). */
  tag?: string;
}

/** The caller's own voice, on the inbound frames: how loud counts as speech, and how long a pause ends a turn. */
export const CALLER_LOUD = 0.012;
/** Barge-in needs a clearly louder voice than a quiet line does (echo of the operator's own voice must not cut it off). */
export const BARGE_LOUD = 0.05;
export const CALLER_TURN_GAP_MS = 700;
/** Before compressions start the operator is never silent longer than this (no caller turn), or this long after a caller turn. */
export const SILENCE_NO_TURN_MS = 6000;
export const SILENCE_AFTER_TURN_MS = 2500;
/** A caller turn this long (loud audio) starts the machine even if no transcript has arrived. */
export const CALLER_HEARD_MS = 300;
const SILENCE_TICK_MS = 500;
const MAX_SILENCE_PROMPTS = 4;

/** Sustained caller speech this long over operator audio that is still queued at Vobiz: the queue is cleared (barge-in). */
export const BARGE_IN_MS = 240;
/** After a barge-in clear, operator frames already in flight are dropped for this long. */
export const BARGE_DROP_MS = 350;


/** At least this share of a line's words, in order, must be in what the Live voice said for it to be that line. */
export const LINE_MATCH = 0.8;

const wordsOf = (t: string): string[] => t.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);

/** True when 80% of `line`'s words appear, in order, among the words of `said`. */
export function saidLine(said: string, line: string): boolean {
  const want = wordsOf(line);
  if (want.length === 0) return true;
  const got = wordsOf(said);
  let i = 0;
  let hit = 0;
  for (const w of got) {
    if (i < want.length && w === want[i]) {
      i++;
      hit++;
    }
  }
  return hit / want.length >= LINE_MATCH;
}

interface Say {
  resolve: () => void;
  reject: (why?: string) => void;
  /** The line asked for, and how much of the Live voice's transcript existed when it was asked. */
  text: string;
  from: number;
  started: boolean;
  /** How much loud audio (ms) was forwarded to the caller since this line was asked for, and how much a line this long needs. */
  loudMs: number;
  need: number;
  startH: unknown;
}

export class CallBridge implements AgentTransport {
  readonly kind = 'call' as const;
  private sock: LiveCallSocket | null = null;
  private format: LiveFormat = 'pcmu';
  private streamId: string | null = null;
  private greeted = false;
  private finished = false;
  private reconnecting = false;
  private startedAt: number;
  private mutedUntil = 0;
  /** When the last loud audio sent to the caller will have finished playing (the playout clock). */
  private lastLoudEnd: number | null = null;
  /** When everything sent to the caller will have played: Live streams faster than real time and Vobiz plays from a buffer. */
  private playEnd = 0;
  private voiceH: unknown = null;
  private capH: unknown = null;
  private startH: unknown = null;
  private quietH: unknown = null;
  private readonly says: Say[] = [];
  /** Everything the Live voice has said, word by word (its own transcript). */
  private transcript = '';
  /** How many characters have been trimmed off the front of `transcript`, so a line's start stays comparable. */
  private trimmed = 0;
  private closing: { resolve: () => void } | null = null;
  // ----- call log and the caller's turns
  private streamAt = 0;
  private firstAudioLogged = false;
  private callerTurn: { start: number; lastLoud: number; loudMs: number; bargeMs: number; barged: boolean; words0: number } | null = null;
  /** A finished caller turn waiting for the operator's first audio after it. */
  private awaiting: { dur: number; endAt: number } | null = null;
  private fallbackUsed = false;
  private dropUntil = 0;
  // ----- the caller's inbound audio, as Vobiz says it is
  private inFmt: InboundFormat = { encoding: 'mulaw', sampleRate: 8000 };
  private inDeclared = false;
  private inFrames = 0;
  private inBytes = 0;
  private inPeak = 0;
  private inFirstLen = 0;
  private inChecked = false;
  private msgSeen = 0;
  private sizeGuess: InboundFormat | null = null;
  private backstopDone = false;
  private bsFrames = 0;
  private bsDeclared = { peak: 0, clip: 0, dsum: 0, asum: 0 };
  private bsAlt = { peak: 0, clip: 0, dsum: 0, asum: 0 };
  // ----- the silence watchdog
  private silenceH: unknown = null;
  private lastCallerLoud = 0;
  private lastPromptAt = 0;
  private prompts = 0;

  /** A call event line whose text is already a safe shape string (letters, digits and the punctuation of a shape). */
  private eventRaw(name: string, text: string): void {
    try {
      this.d.log?.(`call ${this.d.tag ?? '-'} ${name} ${text.replace(/[^A-Za-z0-9_.:,()=\[\] -]/g, '_').slice(0, 400)}`);
    } catch {
      /* logging never breaks a call */
    }
  }

  /** One call event line: `call <tag> <event> k=v ...`. Values are numbers or plain words, never text the caller said. */
  event(name: string, fields: Record<string, string | number> = {}): void {
    const l = this.d.log;
    if (!l) return;
    try {
      const kv = Object.entries(fields).map(([k, v]) => `${k}=${typeof v === 'string' ? v.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 40) : v}`).join(' ');
      l(`call ${this.d.tag ?? '-'} ${name}${kv ? ' ' + kv : ''}`);
    } catch {
      /* logging never breaks a call */
    }
  }

  /** The session sent a written line because the voice produced nothing in time: the next reply is a fallback. */
  noteFallback(): void {
    this.fallbackUsed = true;
  }

  constructor(private readonly d: CallBridgeDeps) {
    this.startedAt = d.now();
    // A stream that never sends a valid start is not a call we can answer: closed, and its slot freed.
    this.startH = d.timers.set(() => {
      this.startH = null;
      if (this.streamId) return;
      // Vobiz may open the socket before the caller's leg is connected: say what the socket looked like before giving up.
      try {
        this.event('no_start_state', { waited_ms: d.startWaitMs ?? 30_000, state: this.d.socketState?.() ?? 'unknown', msgs: this.msgSeen });
      } catch {
        /* logging never breaks a call */
      }
      this.finish('no_start');
    }, d.startWaitMs ?? 30_000);
  }

  // ---------- starting ----------

  /** Opens Live (mu-law first, PCM if refused) and starts the agent on it. False if the call had to be ended. */
  async start(): Promise<boolean> {
    let r = await this.open('pcmu');
    if (!r) r = await this.open('pcm24');
    if (this.finished) {
      r?.sock.close();
      return false;
    }
    if (!r) {
      this.finish('live_unavailable');
      return false;
    }
    this.sock = r.sock;
    if (this.streamAt) this.event('live_ready', { ms: this.d.now() - this.streamAt });
    try {
      this.d.agent.startCall(r.sock, this, { sessionId: r.id, maxMs: this.d.maxMs, ...(this.d.operator ? { operator: this.d.operator } : {}) });
    } catch {
      r.sock.close();
      this.finish('live_unavailable');
      return false;
    }
    this.greet();
    const cap = Math.max(0, this.d.maxMs - 8000);
    this.capH = this.d.timers.set(() => this.capLine(), cap);
    return true;
  }

  /** A moment before the call cap, with compressions running: one closing line, then the hangup. */
  private capLine(): void {
    this.capH = null;
    if (this.finished || !this.sock || !this.d.agent.agentState.coach.beatOn) return;
    void this.closeWithLine(operatorLines(this.d.agent.language).timeLimit, 7000, 'time_limit');
  }

  private async open(format: LiveFormat, readyMs = LIVE_READY_MS): Promise<{ sock: LiveCallSocket; id: string } | null> {
    let sock: LiveCallSocket;
    try {
      sock = this.d.openai.connectLive(this.d.liveConfig(format));
    } catch {
      return null;
    }
    let h: unknown = null;
    try {
      const id = await Promise.race([
        sock.ready,
        new Promise<never>((_, rej) => (h = this.d.timers.set(() => rej(new Error('live start timed out')), readyMs))),
      ]);
      this.format = format;
      sock.onAudio((b) => this.onLiveAudio(sock, b));
      sock.onEvent((ev) => this.onLiveEvent(sock, ev));
      return { sock, id };
    } catch {
      try {
        sock.close();
      } catch {
        /* nothing to close */
      }
      return null;
    } finally {
      if (h != null) this.d.timers.clear(h);
    }
  }

  private greet(): void {
    if (this.greeted || !this.streamId || !this.sock || this.finished) return;
    this.greeted = true;
    // The opening is the voice's own short greeting (the written line is only an example of it, and the fallback if
    // the voice has produced nothing within the grace): a person picks up, they do not read.
    this.sock.send({ type: 'session.thinking.append', delegation_id: null, content: openingHint(this.d.opening) });
    this.sayFixed('GREETING', 'en', this.d.opening, {
      graceMs: OWN_WORDS_GRACE_MS,
      onSilent: () => {
        this.fallbackUsed = true;
        this.sock?.send({ type: 'session.instructions.append', delegation_id: null, content: readExactly(this.d.opening) });
      },
    }).catch(() => {});
    this.armVoice();
  }

  private armVoice(): void {
    if (this.voiceH != null) this.d.timers.clear(this.voiceH);
    this.voiceH = this.d.timers.set(() => {
      this.voiceH = null;
      if (this.finished) return;
      this.d.agent.noteCall('no_voice: the operator\'s voice was never heard, call ended');
      this.finish('no_voice');
    }, this.d.noVoiceMs ?? 6000);
  }

  // ---------- the call's side ----------

  /** One message from Vobiz's stream socket. Never throws. */
  onVobizMessage(raw: string): void {
    try {
      if (this.finished) return;
      // The shape (never the values) of the first messages of every call: what Vobiz really sends, so nobody has to guess.
      if (this.msgSeen < 3) {
        this.msgSeen++;
        this.eventRaw('socket_message', `n=${this.msgSeen} ${messageShape(raw)}`);
      }
      const m = this.d.vobiz.parse(raw);
      if (m.type === 'start') {
        // The stream key was issued for one CallUUID: a stream that says it is another call is not this call.
        if (m.callId !== undefined && m.callId !== this.d.callId) {
          this.finish('call_mismatch');
          return;
        }
        this.beginStream(m.streamId, m.mediaFormat, true);
      } else if (m.type === 'media') {
        // Media before (or without) a start: the call is bridged anyway, on the ids we issued and the default format.
        if (!this.streamId) this.beginStream(undefined, undefined, false);
        this.onCallerFrame(m.payload);
      }
    } catch {
      /* a bad frame never ends the call */
    }
  }

  /**
   * Vobiz retried the stream: a NEW socket (and a new streamId) for the same call. The session and the Live connection stay;
   * playAudio goes to the new socket and the next start event is accepted.
   */
  adoptSocket(send: (text: string) => void, end: () => void, attempt: number): boolean {
    if (this.finished) return false;
    this.d.sendToVobiz = send;
    this.d.endVobiz = end;
    this.streamId = null;
    this.msgSeen = 0;
    this.event('stream_reconnected', { attempt });
    return true;
  }

  /** Raw audio that arrived as a binary frame of a known frame size: media in the default format, on the ids we issued. */
  onVobizAudio(audio: Buffer): void {
    try {
      if (this.finished) return;
      if (!this.streamId) this.beginStream(undefined, undefined, false);
      this.onCallerFrame(audio);
    } catch {
      /* a bad frame never ends the call */
    }
  }

  /** The stream is up: from a `start` event, or (if none came) from the first media frame. */
  private beginStream(streamId: string | undefined, mediaFormat: { encoding?: unknown; sampleRate?: unknown } | undefined, fromStart: boolean): void {
    if (this.streamId) return;
    // Without a streamId from Vobiz the call id we issued stands in for it.
    this.streamId = streamId ?? this.d.callId;
    this.streamAt = this.d.now();
    this.inDeclared = !!mediaFormat && typeof mediaFormat.encoding === 'string' && mediaFormat.encoding !== '';
    this.inFmt = inboundFormat(mediaFormat);
    const enc = typeof mediaFormat?.encoding === 'string' ? mediaFormat.encoding : 'none';
    this.event(fromStart ? 'stream_started' : 'stream_started_without_start', {
      format: this.inDeclared ? 'declared' : 'unknown',
      encoding: enc,
      rate: typeof mediaFormat?.sampleRate === 'number' ? mediaFormat.sampleRate : 0,
      decoded_as: this.inFmt.encoding,
      ids: streamId ? 'vobiz' : 'issued',
    });
    this.armSilence();
    if (this.startH != null) this.d.timers.clear(this.startH);
    this.startH = null;
    this.greet();
  }

  /** One frame of the caller's voice, read in the format Vobiz declared (or the one its size says). */
  private onCallerFrame(payload: Buffer): void {
    const s = this.sock;
    if (!s || !this.streamId || payload.length === 0) return;
    if (this.inFrames === 0) {
      this.inFirstLen = payload.length;
      // 20 ms frames: 160 bytes of 8 kHz u-law, 320 of 8 kHz L16, 640 of 16 kHz L16.
      this.sizeGuess = payload.length === 320 ? { encoding: 'l16', sampleRate: 8000 } : payload.length === 640 ? { encoding: 'l16', sampleRate: 16000 } : null;
      if (!this.inDeclared && this.sizeGuess) {
        this.inFmt = this.sizeGuess;
        this.event('inbound_format_inferred', { decoded_as: 'l16', rate: this.inFmt.sampleRate, first_frame_bytes: payload.length });
      }
    }
    const ulaw = inboundToUlaw8k(payload, this.inFmt);
    this.inFrames++;
    this.inBytes += payload.length;
    const st = frameStats(ulaw);
    if (st.peak > this.inPeak) this.inPeak = st.peak;
    this.checkBackstop(payload, st);
    if (!this.inChecked && this.streamAt && this.d.now() - this.streamAt >= 3000) {
      this.inChecked = true;
      this.inboundEvent('inbound_audio_3s');
    }
    this.watchCaller(ulaw);
    s.sendAudio(this.format === 'pcmu' ? ulaw : inboundToPcm24(payload, this.inFmt));
  }

  /**
   * Backstop for a wrong declaration: for the first second, the frames are also read the way their size says. If the
   * declared reading is near-silence or clipped noise and the other reading is a clean signal, switch (and log it).
   */
  private checkBackstop(payload: Buffer, st: { peak: number; clip: number; dsum: number; asum: number }): void {
    if (this.backstopDone || !this.sizeGuess) return;
    const same = this.sizeGuess.encoding === this.inFmt.encoding && this.sizeGuess.sampleRate === this.inFmt.sampleRate;
    if (same) {
      this.backstopDone = true;
      return;
    }
    const alt = frameStats(inboundToUlaw8k(payload, this.sizeGuess));
    this.bsFrames++;
    this.bsDeclared.peak = Math.max(this.bsDeclared.peak, st.peak);
    this.bsDeclared.clip += st.clip;
    this.bsDeclared.dsum += st.dsum;
    this.bsDeclared.asum += st.asum;
    this.bsAlt.peak = Math.max(this.bsAlt.peak, alt.peak);
    this.bsAlt.clip += alt.clip;
    this.bsAlt.dsum += alt.dsum;
    this.bsAlt.asum += alt.asum;
    if (this.bsFrames < 45) return; // about a second of 20 ms frames
    this.backstopDone = true;
    const rough = (x: { dsum: number; asum: number }) => x.dsum / (x.asum + 1);
    // Garbage reads as near-silence, as clipping, or as noise (every sample jumps about as far as it is loud); a voice does not.
    const declaredBad = this.bsDeclared.peak < 0.01 || this.bsDeclared.clip / this.bsFrames > 0.3 || rough(this.bsDeclared) > 0.9;
    const altGood = this.bsAlt.peak >= 0.01 && this.bsAlt.clip / this.bsFrames <= 0.3 && rough(this.bsAlt) < 0.6;
    if (declaredBad && altGood) {
      this.event('inbound_format_switched', { from: this.inFmt.encoding, to: this.sizeGuess.encoding, rate: this.sizeGuess.sampleRate, declared_peak_pct: Math.round(this.bsDeclared.peak * 100), other_peak_pct: Math.round(this.bsAlt.peak * 100) });
      this.inFmt = this.sizeGuess;
    }
  }

  /** The stream socket closed: the call is over. The incident keeps its state for a web join. */
  onVobizClosed(): void {
    this.finish('call_closed');
  }

  // ---------- the Live side ----------

  private inboundEvent(name: string): void {
    this.event(name, { frames: this.inFrames, bytes: this.inBytes, first_frame_bytes: this.inFirstLen, max_peak_pct: Math.round(this.inPeak * 100), decoded_as: this.inFmt.encoding, rate: this.inFmt.sampleRate });
  }

  /** Before compressions start the caller never hears long silence: a written line is read if the voice has not spoken. */
  private armSilence(): void {
    if (this.silenceH != null || this.finished) return;
    this.silenceH = this.d.timers.set(() => {
      this.silenceH = null;
      this.silenceTick();
      if (!this.finished) this.armSilence();
    }, SILENCE_TICK_MS);
  }

  private silenceTick(): void {
    const t = this.d.now();
    const sock = this.sock;
    if (this.finished || !sock || !this.streamId || !this.greeted) return;
    if (this.d.agent.agentState.coach.beatOn || this.closing) return;
    // The caller is talking (a "turn" that never ends for 12 s is line noise, not a person: it does not hold the watchdog back).
    if (this.callerTurn && t - this.callerTurn.lastLoud <= CALLER_TURN_GAP_MS && this.callerTurn.lastLoud - this.callerTurn.start < 12_000) return;
    if (t < this.playEnd) return; // the operator is talking
    if (this.says.length > 0) return; // a line is still waiting for its own words
    if (this.prompts >= MAX_SILENCE_PROMPTS || t - this.lastPromptAt < 4000) return;
    const noisy = this.callerTurn !== null && this.callerTurn.lastLoud - this.callerTurn.start >= 12_000;
    const quietSince = Math.max(this.playEnd, this.streamAt, noisy ? this.callerTurn!.start + 12_000 : this.lastCallerLoud);
    const due = this.awaiting ? t - this.awaiting.endAt >= SILENCE_AFTER_TURN_MS : t - quietSince >= SILENCE_NO_TURN_MS;
    if (!due) return;
    const l = operatorLines(this.d.agent.language);
    const text = this.prompts === 0 ? l.firstQuestion : l.stillHere;
    this.prompts++;
    this.lastPromptAt = t;
    this.fallbackUsed = true;
    this.event('silence_prompt', { n: this.prompts, after: this.awaiting ? 'caller_turn' : 'no_turn' });
    sock.send({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
  }

  /** The caller's inbound frames: where their turns begin and end, and barge-in over operator audio still queued. */
  private watchCaller(ulaw: Buffer): void {
    const t = this.d.now();
    const loud = peak(ulaw) > CALLER_LOUD;
    const cur = this.callerTurn;
    if (cur && t - cur.lastLoud > CALLER_TURN_GAP_MS) this.endCallerTurn();
    if (!loud) return;
    if (!this.callerTurn) {
      // A turn that began before the operator answered the last one: that reply never came.
      if (this.awaiting) {
        this.event('caller_turn', { dur_ms: this.awaiting.dur, reply_ms: 'none', reply: 'none' });
        this.awaiting = null;
      }
      this.callerTurn = { start: t, lastLoud: t, loudMs: 0, bargeMs: 0, barged: false, words0: this.d.agent.transcriptWords };
      this.fallbackUsed = false; // a fallback line counts for the reply to the turn that was open when it was sent
    }
    const turn = this.callerTurn;
    turn.lastLoud = t;
    this.lastCallerLoud = t;
    if (peak(ulaw) > BARGE_LOUD) turn.bargeMs += ulaw.length / 8;
    turn.loudMs += ulaw.length / 8;
    // Barge-in: the caller talks over a voice whose audio is still queued at Vobiz. Live stops generating by itself, but
    // what it already streamed would play on for seconds: clear it now, and drop what is still in flight.
    if (!turn.barged && turn.bargeMs >= BARGE_IN_MS && this.streamId && this.playEnd > t + 150) {
      turn.barged = true;
      this.playEnd = t;
      this.dropUntil = t + BARGE_DROP_MS;
      this.d.sendToVobiz(this.d.vobiz.clear(this.streamId));
      this.event('barge_in');
    }
  }

  private endCallerTurn(): void {
    const c = this.callerTurn;
    this.callerTurn = null;
    if (!c) return;
    this.awaiting = { dur: Math.round(c.lastLoud - c.start), endAt: c.lastLoud };
    if (c.loudMs >= CALLER_HEARD_MS) this.d.agent.callerHeard();
    // A turn of 500 ms or more with no transcript words within 4 s: say so in the log.
    if (c.loudMs >= 500) {
      const before = c.words0; // words that arrived while the caller was still speaking count too
      const dur = Math.round(c.lastLoud - c.start);
      this.d.timers.set(() => {
        if (!this.finished && this.d.agent.transcriptWords === before) this.event('transcript_missing', { dur_ms: dur });
      }, 4000);
    }
  }

  /** Loud operator audio went out. */
  private operatorLoud(): void {
    const t = this.d.now();
    if (!this.firstAudioLogged && this.streamAt) {
      this.firstAudioLogged = true;
      this.event('first_operator_audio', { ms: t - this.streamAt });
    }
    if (this.callerTurn && t - this.callerTurn.lastLoud > CALLER_TURN_GAP_MS) this.endCallerTurn();
    if (this.awaiting && !this.callerTurn) {
      this.event('caller_turn', { dur_ms: this.awaiting.dur, reply_ms: Math.round(t - this.awaiting.endAt), reply: this.fallbackUsed ? 'fallback' : 'live' });
      this.awaiting = null;
    }
  }

  private onLiveAudio(from: LiveCallSocket, audio: Buffer): void {
    try {
      if (this.finished || from !== this.sock || audio.length === 0) return;
      const ulaw = this.format === 'pcmu' ? audio : ulawEncode(downsample24to8(bufferToPcm(audio)));
      if (this.d.now() < this.mutedUntil || this.d.now() < this.dropUntil || !this.streamId) return;
      this.d.sendToVobiz(this.d.vobiz.play(this.streamId, ulaw));
      // 8 kHz mu-law is one byte per 1/8 ms: when this frame will have been played, behind everything already queued.
      this.playEnd = Math.max(this.d.now(), this.playEnd) + ulaw.length / 8;
      if (peak(ulaw) > LOUD) {
        this.operatorLoud();
        for (const say of this.says) say.loudMs += ulaw.length / 8;
        this.heardLoud(this.playEnd);
      }
    } catch {
      /* one bad frame is dropped */
    }
  }

  /** The Live voice's own transcript: what it actually said, which is what decides whether a line was heard. */
  private onLiveEvent(from: LiveCallSocket, ev: any): void {
    if (from !== this.sock || !ev || ev.type !== 'session.output_transcript.delta' || typeof ev.delta !== 'string') return;
    this.transcript += ev.delta;
    if (this.transcript.length > 20_000) {
      this.trimmed += this.transcript.length - 10_000;
      this.transcript = this.transcript.slice(-10_000);
    }
  }

  private heardLoud(endsAt: number): void {
    const t = this.d.now();
    this.lastLoudEnd = endsAt;
    if (this.voiceH != null) this.d.timers.clear(this.voiceH);
    this.voiceH = null;
    for (const s of this.says) {
      if (!s.started) {
        s.started = true;
        if (s.startH != null) this.d.timers.clear(s.startH);
        s.startH = null;
      }
    }
    if (this.quietH != null) this.d.timers.clear(this.quietH);
    this.quietH = this.d.timers.set(() => this.quiet(), Math.max(0, endsAt - t) + QUIET_MS);
  }

  /** The Live voice has been quiet for QUIET_MS. */
  private quiet(): void {
    this.quietH = null;
    for (const s of this.says.splice(0)) {
      if (s.started) {
        // Words in the transcript AND audio forwarded to the caller for 70% of the line's length: neither alone is the line.
        if (s.loudMs >= s.need && saidLine(this.transcript.slice(Math.max(0, s.from - this.trimmed)), s.text)) s.resolve();
        else s.reject('not_the_line');
      } else {
        this.says.push(s);
      }
    }
  }

  // ---------- AgentTransport ----------

  sayFixed(_line: LineId, _lang: Lang, text: string, own?: { graceMs: number; onSilent: () => void }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const t = this.d.now();
      // Asking for a line clears what the caller was about to hear and restarts the playout clock, and any line still
      // waiting is superseded: nothing earlier is credited to this one.
      for (const old of this.says.splice(0)) {
        if (old.startH != null) this.d.timers.clear(old.startH);
        old.reject('superseded');
      }
      if (this.quietH != null) this.d.timers.clear(this.quietH);
      this.quietH = null;
      this.lastLoudEnd = null;
      this.playEnd = t;
      if (this.streamId && t >= this.mutedUntil) this.d.sendToVobiz(this.d.vobiz.clear(this.streamId));
      const say: Say = {
        resolve,
        reject: (why = 'not_heard') => reject(new Error(why)),
        text,
        from: this.trimmed + this.transcript.length,
        started: false,
        loudMs: 0,
        need: Math.max(1, wordsOf(text).length * 300 * 0.7),
        startH: null,
      };
      say.startH = this.d.timers.set(() => {
        const i = this.says.indexOf(say);
        if (i >= 0) this.says.splice(i, 1);
        say.reject();
      }, START_WITHIN_MS);
      this.says.push(say);
      if (own) {
        // The voice has the grace to start in its own words; if it has not by then the written line is read instead.
        const g = this.d.timers.set(() => {
          if (!say.started && this.says.includes(say) && !this.finished) own.onSilent();
        }, own.graceMs);
        const done = () => this.d.timers.clear(g);
        const r0 = say.resolve;
        say.resolve = () => { done(); r0(); };
        const j0 = say.reject;
        say.reject = (why?: string) => { done(); j0(why); };
      }
    });
  }

  mute(ms: number): void {
    const t = this.d.now();
    const was = t < this.mutedUntil;
    this.mutedUntil = Math.max(this.mutedUntil, t + ms);
    // What was being said is cut off: it was not heard to the end.
    for (const s of this.says.splice(0)) {
      if (s.startH != null) this.d.timers.clear(s.startH);
      s.reject('muted');
    }
    if (this.quietH != null) this.d.timers.clear(this.quietH);
    this.quietH = null;
    this.lastLoudEnd = null;
    this.playEnd = t; // what was queued is cleared
    if (!was && this.streamId) this.d.sendToVobiz(this.d.vobiz.clear(this.streamId));
  }

  /** The agent's Live session ended: lost (try once to bring it back) or over (limit, idle, closed). */
  close(reason: string): void {
    if (this.finished) return;
    if (reason === 'lost') void this.reconnect();
    else this.finish(reason);
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting || this.finished) return;
    this.reconnecting = true;
    this.sock = null;
    const r = await this.open(this.format, this.d.reconnectMs ?? 20_000);
    if (this.finished) {
      r?.sock.close();
      return;
    }
    if (!r) {
      this.lose();
      return;
    }
    try {
      this.d.agent.reviveCall(r.sock, { sessionId: r.id, maxMs: Math.max(1000, this.d.maxMs - (this.d.now() - this.startedAt)) });
      this.sock = r.sock;
      this.playEnd = this.d.now();
      this.armVoice(); // the new session must be heard too
      this.reconnecting = false;
    } catch {
      r.sock.close();
      this.lose();
    }
  }

  /** Live could not be brought back: a call with no voice is worse than a dropped call the caller will redial. */
  private lose(): void {
    if (this.finished) return;
    this.d.agent.noteCall('agent_lost_on_call');
    this.finish('agent_lost_on_call');
  }

  // ---------- ending ----------

  /**
   * The handover's last words: the Live voice reads `text`, and the call is hung up once it was heard to the end,
   * or after `maxMs` at the latest. The session no longer holds this socket's floor, so nothing it says counts.
   */
  async closeWithLine(text: string, maxMs: number, reason = 'handover'): Promise<void> {
    if (this.finished) return;
    if (reason === 'handover') this.event('handover');
    const sock = this.sock;
    if (!sock) return this.end(reason);
    sock.send({ type: 'session.instructions.append', delegation_id: null, content: readExactly(text) });
    await new Promise<void>((resolve) => {
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        this.d.timers.clear(cap);
        resolve();
      };
      const cap = this.d.timers.set(go, maxMs);
      this.sayFixed('HANDOVER', 'en', text).then(go, go);
    });
    this.end(reason);
  }

  /** Ends the call from our side: Live closed, Vobiz hung up, the stream closed. Idempotent. */
  end(reason: string): void {
    this.finish(reason);
  }

  private finish(reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.inboundEvent('inbound_audio_total');
    if (this.silenceH != null) this.d.timers.clear(this.silenceH);
    this.silenceH = null;
    this.event('ended', { reason, total_s: Math.round((this.d.now() - this.startedAt) / 1000) });
    const sock = this.sock;
    this.sock = null;
    for (const s of this.says.splice(0)) {
      if (s.startH != null) this.d.timers.clear(s.startH);
      s.reject();
    }
    if (this.quietH != null) this.d.timers.clear(this.quietH);
    this.quietH = null;
    if (this.voiceH != null) this.d.timers.clear(this.voiceH);
    if (this.capH != null) this.d.timers.clear(this.capH);
    if (this.startH != null) this.d.timers.clear(this.startH);
    this.voiceH = this.capH = this.startH = null;
    this.closing = null;
    // A call that ends with compressions running and no screen: the link is texted again at once (a no-op otherwise).
    if (reason !== 'handover' && reason !== 'operator_ended') this.d.agent.callDropped();
    // The Live voice ends; the machine and the count carry on in the incident (buttons only).
    this.d.agent.releaseLive(reason);
    // The call's own Live socket is closed here as well: after a handover the session no longer owns it.
    if (sock) {
      try {
        sock.send({ type: 'session.close' });
        sock.close();
      } catch {
        /* already gone */
      }
    }
    if (reason !== 'call_closed') {
      // The error never carries the call id or credentials.
      this.d.vobiz.hangup(this.d.callId).catch(() => {});
    }
    try {
      this.d.endVobiz();
    } catch {
      /* already closed */
    }
    try {
      this.d.onEnded?.(reason);
    } catch {
      /* a listener never breaks the end */
    }
  }
}
