import type { Lang, LineId } from '@naadi/core';
import type { LiveCallSocket, OpenAIClient } from '../agent/openai.js';
import { readExactly } from '../agent/prompts.js';
import type { AgentSession, AgentTimers } from '../agent/session.js';
import type { AgentTransport, OperatorHooks } from '../agent/transport.js';
import { bufferToPcm, downsample24to8, pcmToBuffer, peak, ulawDecode, ulawEncode, upsample8to24 } from './g711.js';
import { operatorLines } from './operator-lines.js';
import type { VobizClient } from './vobiz.js';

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
  /** The stream is closed if no valid `start` arrives this long after it opened (default 2 s). */
  startWaitMs?: number;
  onEnded?: (reason: string) => void;
}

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

  constructor(private readonly d: CallBridgeDeps) {
    this.startedAt = d.now();
    // A stream that never sends a valid start is not a call we can answer: closed, and its slot freed.
    this.startH = d.timers.set(() => {
      this.startH = null;
      if (!this.streamId) this.finish('no_start');
    }, d.startWaitMs ?? 2000);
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
    this.sock.send({ type: 'session.instructions.append', delegation_id: null, content: readExactly(this.d.opening) });
    // The opening goes through the same hearing check as every fixed line. And a call where Live never speaks is a call
    // the caller will redial: it is ended rather than left in silence.
    this.sayFixed('GREETING', 'en', this.d.opening).catch(() => {});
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
      const m = this.d.vobiz.parse(raw);
      if (m.type === 'start') {
        // The stream key was issued for one CallUUID: a stream that says it is another call is not this call.
        if (m.callId !== this.d.callId) {
          this.finish('call_mismatch');
          return;
        }
        this.streamId = m.streamId;
        if (this.startH != null) this.d.timers.clear(this.startH);
        this.startH = null;
        this.greet();
      } else if (m.type === 'media') {
        // Nothing reaches Live until a valid start has been seen: otherwise the caller could be heard but never answered.
        const s = this.sock;
        if (!s || !this.streamId || m.payload.length === 0) return;
        s.sendAudio(this.format === 'pcmu' ? m.payload : pcmToBuffer(upsample8to24(ulawDecode(m.payload))));
      }
    } catch {
      /* a bad frame never ends the call */
    }
  }

  /** The stream socket closed: the call is over. The incident keeps its state for a web join. */
  onVobizClosed(): void {
    this.finish('call_closed');
  }

  // ---------- the Live side ----------

  private onLiveAudio(from: LiveCallSocket, audio: Buffer): void {
    try {
      if (this.finished || from !== this.sock || audio.length === 0) return;
      const ulaw = this.format === 'pcmu' ? audio : ulawEncode(downsample24to8(bufferToPcm(audio)));
      if (this.d.now() < this.mutedUntil || !this.streamId) return;
      this.d.sendToVobiz(this.d.vobiz.play(this.streamId, ulaw));
      // 8 kHz mu-law is one byte per 1/8 ms: when this frame will have been played, behind everything already queued.
      this.playEnd = Math.max(this.d.now(), this.playEnd) + ulaw.length / 8;
      if (peak(ulaw) > LOUD) {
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

  sayFixed(_line: LineId, _lang: Lang, text: string): Promise<void> {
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
