import type { Intent, Lang } from '@naadi/core';
/** What the microphone feed needs from whatever plays sound: a context to run in, and whether it is speaking now. */
export interface SttAudio {
  readonly ctx: AudioContext;
  readonly speaking: boolean;
  onSpeaking(fn: (speaking: boolean) => void): () => void;
}

export type SttStatus = 'off' | 'connecting' | 'listening' | 'unavailable' | 'denied' | 'error';

export interface Heard {
  text: string;
  lang: Lang | null;
  intent: Intent | null;
  confidence: number | null;
}

interface Handlers {
  onStatus: (s: SttStatus) => void;
  onFinal: (h: Heard) => void;
  onPartial?: (text: string) => void;
  onSpeech?: (talking: boolean) => void;
}

/**
 * Microphone to the server's speech-to-text socket. Audio is muted while Naadi itself is
 * speaking, so the coach never hears its own words ("are they breathing?") as an answer.
 */
export class SttClient {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stopped = false;
  private retries = 0;
  private quietUntil = 0;
  private offSpeaking: (() => void) | null = null;
  private lang: Lang | null;
  private pingTimer: number | null = null;
  private retryTimer: number | null = null;

  constructor(
    private readonly audio: SttAudio,
    private readonly incident: { id: string; token: string },
    lang: Lang | null,
    private readonly h: Handlers,
  ) {
    this.lang = lang;
  }

  async start() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      this.h.onStatus('denied');
      return;
    }
    if (this.stopped) return this.release();
    const ctx = this.audio.ctx;
    try {
      await ctx.audioWorklet.addModule('/pcm-worklet.js');
    } catch {
      // The microphone was granted but cannot be used: let go of it (the indicator goes off) and say listening is not available.
      this.release();
      this.h.onStatus('error');
      return;
    }
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, 'pcm16-writer');
    this.source.connect(this.node);
    // The worklet must be pulled by the graph; route it to a silent gain.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(ctx.destination);
    this.offSpeaking = this.audio.onSpeaking((speaking) => {
      if (!speaking) this.quietUntil = performance.now() + 350;
    });
    this.node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const muted = this.audio.speaking || performance.now() < this.quietUntil;
      ws.send(muted ? new ArrayBuffer(e.data.byteLength) : e.data);
    };
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    this.h.onStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ id: this.incident.id, token: this.incident.token, lang: this.lang ?? 'auto' });
    const ws = new WebSocket(`${proto}//${location.host}/api/stt?${q}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onmessage = (e) => {
      let m: { type: string; text?: string; lang?: Lang | null; intent?: Intent | null; confidence?: number | null };
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.type === 'ready') {
        this.retries = 0;
        this.h.onStatus('listening');
      } else if (m.type === 'final' && m.text) {
        this.h.onFinal({ text: m.text, lang: m.lang ?? null, intent: m.intent ?? null, confidence: m.confidence ?? null });
      } else if (m.type === 'partial' && m.text) this.h.onPartial?.(m.text);
      else if (m.type === 'speech_start') this.h.onSpeech?.(true);
      else if (m.type === 'speech_end') this.h.onSpeech?.(false);
    };
    ws.onclose = (e) => {
      this.ws = null;
      if (this.stopped) return;
      if (e.code === 4001 || e.code === 4004) return this.h.onStatus('unavailable');
      if (e.code === 4003) return this.h.onStatus('error');
      // Keep trying while the session lasts: a dead zone in a stairwell should not end listening for good.
      this.retries++;
      this.h.onStatus(this.retries > 5 ? 'error' : 'connecting');
      this.retryTimer = window.setTimeout(() => this.connect(), Math.min(800 * this.retries, 10_000));
    };
    this.pingTimer ??= window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'ping' }));
    }, 20000);
  }

  /** The network is back: try again now rather than wait out the backoff. */
  reconnect() {
    if (this.stopped || !this.node) return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    if (this.retryTimer != null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retries = 0;
    this.connect();
  }

  setLang(lang: Lang) {
    this.lang = lang;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'lang', lang }));
  }

  private release() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  stop() {
    this.stopped = true;
    this.offSpeaking?.();
    if (this.pingTimer != null) clearInterval(this.pingTimer);
    if (this.retryTimer != null) clearTimeout(this.retryTimer);
    this.ws?.close(1000);
    this.node?.disconnect();
    this.source?.disconnect();
    this.release();
    this.h.onStatus('off');
  }
}
