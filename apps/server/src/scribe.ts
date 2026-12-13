import { LANGS, keyterms, type Lang } from '@naadi/core';
import { WebSocket } from 'ws';

/**
 * ElevenLabs Scribe v3 realtime, behind the same small interface as the Sarvam session:
 * 16 kHz PCM in, ready / partial / speech_start / speech_end / final out. Protocol read from
 * https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime on 28 Nov.
 */

export const SCRIBE_URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime';

const ISO3: Record<string, Lang> = { hin: 'hi', eng: 'en', tam: 'ta', tel: 'te', kan: 'kn', mal: 'ml', ben: 'bn', mar: 'mr' };

/** Scribe names languages in ISO 639-1 or 639-3 ("ta", "tam"), sometimes with a region. */
export function langFromScribe(code: unknown): Lang | null {
  if (typeof code !== 'string' || !code) return null;
  const c = code.toLowerCase().split(/[-_]/)[0]!;
  if ((LANGS as readonly string[]).includes(c)) return c as Lang;
  return ISO3[c] ?? null;
}

export function scribeUrl(base: string, lang: Lang | null, env: NodeJS.ProcessEnv = process.env): string {
  const p = new URLSearchParams({
    model_id: env.ELEVENLABS_STT_MODEL?.trim() || 'scribe_v3_live',
    audio_format: 'pcm_16000',
    commit_strategy: 'vad',
    vad_silence_threshold_secs: '0.8',
    include_timestamps: 'true',
    include_language_detection: 'true',
  });
  if (lang) p.set('language_code', lang);
  // Keyterms cost extra and their query encoding isn't documented, so they're opt-in until tested live.
  if (lang && env.SCRIBE_KEYTERMS === '1') {
    let used = 0;
    for (const t of keyterms(lang)) {
      if (used + t.length > 1000) break;
      used += t.length;
      p.append('keyterms', t);
    }
  }
  return `${base}?${p}`;
}

/** Refusals that retrying can't fix: the app drops to buttons. */
const FATAL = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request']);
/** Upstream trouble worth a fresh session without bothering the phone. */
const RENEW = new Set(['session_time_limit_exceeded', 'insufficient_audio_activity']);

export type ScribeOut =
  | { kind: 'ready' }
  | { kind: 'partial'; text: string }
  | { kind: 'speech_start' }
  | { kind: 'speech_end' }
  /** `words`: Scribe's own word times in seconds of audio it was sent (this session's audio clock), when it gave them. */
  | { kind: 'final'; text: string; lang: Lang | null; words?: ScribeWord[] }
  /** The audio clock restarted (a fresh upstream session): earlier word times no longer mean anything. */
  | { kind: 'clock_reset' }
  | { kind: 'error'; error: string };

export interface ScribeWord {
  start: number;
  end: number;
}

/**
 * The words' start and end seconds from a timestamped transcript. Spacing and audio-event entries are not words. If any word has
 * no valid pair (finite, ordered), the whole transcript has no usable word times (undefined): it is never tied to the audio clock
 * by its other words, because the first remaining word would then be taken as the start of an utterance that began earlier.
 */
export function wordTimes(raw: unknown): ScribeWord[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ScribeWord[] = [];
  for (const w of raw as Array<Record<string, unknown> | null>) {
    if (!w || typeof w !== 'object') return undefined;
    if (w.type !== undefined && w.type !== 'word') continue;
    if (typeof w.start !== 'number' || typeof w.end !== 'number' || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end < w.start) return undefined;
    out.push({ start: w.start, end: w.end });
  }
  return out.length ? out : undefined;
}

export interface ScribeSession {
  audio(buf: Buffer): void;
  /**
   * `audio`, with a way to end the current segment (`commit`) and the audio-clock second the frame starts at (null when the frame
   * was not accepted). Used by the agent coach's text sessions, which need to know where each word sits in the audio they sent.
   */
  sendAudio(buf: Buffer, commit?: boolean): number | null;
  setLang(l: Lang): void;
  close(): void;
}

export function scribeSession(opts: {
  key: string;
  url: string;
  lang: Lang | null;
  out: (m: ScribeOut) => void;
  /** 4003: no retry (key, quota). 4002: try again later. 1000: closed by us. */
  done: (code: number, reason: string) => void;
  log?: { warn: (o: object, msg: string) => void };
  now?: () => number;
}): ScribeSession {
  const now = opts.now ?? Date.now;
  let lang = opts.lang;
  let ws: WebSocket | null = null;
  let closed = false;
  let readyOnce = false;
  let talking = false;
  let pending: { text: string; timer: NodeJS.Timeout } | null = null;
  let lastFinal = '';
  let lastFinalAt = 0;
  /**
   * Scribe sends each commit twice: plain, then with timestamps. Only that echo, which lands
   * within moments, is a duplicate. The same word said again later ("No." ... "No.") is a
   * new answer and must reach the coach.
   */
  const ECHO_MS = 3000;
  const echo = (t: string) => t === lastFinal && now() - lastFinalAt < ECHO_MS;
  const queue: string[] = [];
  /**
   * Audio queued by `sendAudio` (the agent coach's text sessions) before the upstream session is ready. It is tied to the audio clock of
   * THAT session, so a reconnect drops it: replaying it into a fresh clock would map old speech onto later frames.
   */
  let tqueue: string[] = [];
  const renewals: number[] = [];

  const finish = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    if (pending) clearTimeout(pending.timer);
    ws?.removeAllListeners();
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.terminate();
    opts.done(code, reason);
  };

  /** Seconds of audio accepted into the current upstream session: the clock Scribe's word times are on. */
  let clock = 0;

  const emitFinal = (text: string, l: Lang | null, words?: ScribeWord[]) => {
    const t = text.trim();
    if (!t) return;
    lastFinal = t;
    lastFinalAt = now();
    opts.out({ kind: 'final', text: t, lang: l ?? lang, ...(words && words.length ? { words } : {}) });
  };

  const renew = (why: string) => {
    const t = now();
    while (renewals.length && t - renewals[0]! > 60_000) renewals.shift();
    if (renewals.length >= 3) return finish(4002, `upstream_${why}`);
    renewals.push(t);
    connect();
  };

  function connect() {
    if (closed) return;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => {});
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    const sock = new WebSocket(scribeUrl(opts.url, lang), { headers: { 'xi-api-key': opts.key } });
    ws = sock;
    // A fresh upstream session counts its audio from zero; audio queued for the old one is not replayed into it.
    tqueue = [];
    if (clock !== 0) {
      clock = 0;
      opts.out({ kind: 'clock_reset' });
    }
    sock.on('message', (data) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return;
      }
      const type = String(m.message_type ?? '');
      const text = typeof m.text === 'string' ? m.text : '';
      if (type === 'session_started') {
        for (const q of queue.splice(0)) sock.send(q);
        for (const q of tqueue.splice(0)) sock.send(q);
        if (!readyOnce) opts.out({ kind: 'ready' });
        readyOnce = true;
      } else if (type === 'partial_transcript') {
        if (!text.trim()) return;
        if (!talking) {
          talking = true;
          opts.out({ kind: 'speech_start' });
        }
        opts.out({ kind: 'partial', text });
      } else if (type === 'committed_transcript') {
        if (talking) {
          talking = false;
          opts.out({ kind: 'speech_end' });
        }
        if (!text.trim() || echo(text.trim())) return;
        // The language comes on the timestamped copy that follows; wait for it briefly.
        if (pending) {
          clearTimeout(pending.timer);
          emitFinal(pending.text, null);
        }
        pending = {
          text,
          timer: setTimeout(() => {
            const p = pending;
            pending = null;
            if (p) emitFinal(p.text, null);
          }, 700),
        };
      } else if (type === 'committed_transcript_with_timestamps') {
        const heard = langFromScribe(m.language_code);
        const words = wordTimes(m.words);
        if (pending) {
          clearTimeout(pending.timer);
          const p = pending;
          pending = null;
          emitFinal(text || p.text, heard, words);
        } else if (text.trim() && !echo(text.trim())) {
          emitFinal(text, heard, words);
        }
      } else if (type && type !== 'warning') {
        const err = String(m.error ?? type);
        opts.log?.warn({ type, err }, 'scribe error');
        if (FATAL.has(type)) {
          opts.out({ kind: 'error', error: type });
          finish(4003, type);
        } else if (RENEW.has(type)) renew(type);
        else if (type.endsWith('error') || ['rate_limited', 'resource_exhausted', 'queue_overflow', 'commit_throttled', 'chunk_size_exceeded'].includes(type)) {
          opts.out({ kind: 'error', error: type });
          if (type !== 'commit_throttled' && type !== 'chunk_size_exceeded') finish(4002, type);
        }
      }
    });
    sock.on('unexpected-response', (_req, res) => {
      opts.log?.warn({ status: res.statusCode }, 'scribe refused');
      opts.out({ kind: 'error', error: `upstream_http_${res.statusCode}` });
      finish(res.statusCode === 401 || res.statusCode === 402 || res.statusCode === 403 ? 4003 : 4002, 'upstream_refused');
    });
    sock.on('error', (err) => {
      if (sock !== ws) return;
      opts.log?.warn({ err: String(err) }, 'scribe socket error');
    });
    sock.on('close', (code) => {
      if (sock !== ws || closed) return;
      // 1008 policy / 4xxx from Scribe on a bad key: no point retrying.
      if (code === 1008 || (code >= 4000 && code < 4100)) return finish(4003, `upstream_closed_${code}`);
      renew(`closed_${code}`);
    });
  }

  connect();

  return {
    audio(buf) {
      if (closed || buf.length > 32000) return;
      const msg = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: buf.toString('base64'), commit: false, sample_rate: 16000 });
      if (ws?.readyState === WebSocket.OPEN && readyOnce) ws.send(msg);
      else if (queue.length < 30) queue.push(msg);
    },
    sendAudio(buf, commit = false) {
      if (closed || buf.length > 32000 || buf.length === 0) return null;
      const msg = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: buf.toString('base64'), commit, sample_rate: 16000 });
      if (ws?.readyState === WebSocket.OPEN && readyOnce) ws.send(msg);
      else if (tqueue.length < 30) tqueue.push(msg);
      else return null;
      const at = clock;
      clock += buf.length / 2 / 16000;
      return at;
    },
    setLang(l) {
      if (closed || l === lang) return;
      lang = l;
      // Scribe has no live config change, so a locked language means a fresh session that expects it.
      connect();
    },
    close: () => finish(1000, 'client_closed'),
  };
}
