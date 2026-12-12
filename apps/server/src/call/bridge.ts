import type { Lang, LineId } from '@naadi/core';
import type { LiveCallSocket, OpenAIClient } from '../agent/openai.js';
import { readExactly } from '../agent/prompts.js';
import type { AgentSession, AgentTimers } from '../agent/session.js';
import type { AgentTransport, OperatorHooks } from '../agent/transport.js';
import { bufferToPcm, downsample24to8, pcmToBuffer, peak, ulawDecode, ulawEncode, upsample8to24 } from './g711.js';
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
  onEnded?: (reason: string) => void;
}

interface Say {
  resolve: () => void;
  reject: () => void;
  started: boolean;
  /** Requested while another sentence was being spoken: begins only after a quiet gap. */
  needQuiet: boolean;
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
  private lastLoudAt: number | null = null;
  private quietH: unknown = null;
  private readonly says: Say[] = [];
  private closing: { resolve: () => void } | null = null;

  constructor(private readonly d: CallBridgeDeps) {
    this.startedAt = d.now();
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
    return true;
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
        this.greet();
      } else if (m.type === 'media') {
        const s = this.sock;
        if (!s || m.payload.length === 0) return;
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
      if (peak(ulaw) > LOUD) this.heardLoud();
    } catch {
      /* one bad frame is dropped */
    }
  }

  private heardLoud(): void {
    const t = this.d.now();
    this.lastLoudAt = t;
    for (const s of this.says) {
      if (!s.started && !s.needQuiet) {
        s.started = true;
        if (s.startH != null) this.d.timers.clear(s.startH);
        s.startH = null;
      }
    }
    if (this.quietH != null) this.d.timers.clear(this.quietH);
    this.quietH = this.d.timers.set(() => this.quiet(), QUIET_MS);
  }

  /** The Live voice has been quiet for QUIET_MS. */
  private quiet(): void {
    this.quietH = null;
    for (const s of this.says.splice(0)) {
      if (s.started) s.resolve();
      else {
        s.needQuiet = false;
        this.says.push(s);
      }
    }
  }

  // ---------- AgentTransport ----------

  sayFixed(_line: LineId, _lang: Lang, _text: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const t = this.d.now();
      const say: Say = {
        resolve,
        reject: () => reject(new Error('not heard')),
        started: false,
        needQuiet: this.lastLoudAt !== null && t - this.lastLoudAt < QUIET_MS,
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
      s.reject();
    }
    if (this.quietH != null) this.d.timers.clear(this.quietH);
    this.quietH = null;
    this.lastLoudAt = null;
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
    this.closing = null;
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
