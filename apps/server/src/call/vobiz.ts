import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The only place the server talks to Vobiz, and the codec for its stream messages. Shapes are from Vobiz's own
 * documentation (docs/superpowers/specs/2026-12-12-vobiz-notes.md). Everything else depends on `VobizClient`, so
 * tests use `fakeVobiz()` and never touch the network.
 *
 * The auth token is used only as an HMAC key and in the hang-up request's header. It is never logged, and no
 * error thrown from here contains it, a call id, a header or a response body.
 */

export type StreamIn =
  | { type: 'start'; callId: string; streamId: string }
  | { type: 'media'; payload: Buffer }
  | { type: 'cleared' }
  | { type: 'other' };

export type Headers = Record<string, string | string[] | undefined>;

export interface VobizClient {
  /** The Answer reply: a two-way mu-law 8 kHz stream that keeps the call alive. */
  answerXml(streamUrl: string): string;
  /** The Answer reply that refuses the call. */
  hangupXml(): string;
  /** `form` is the decoded form body; `url` is the callback URL exactly as configured at Vobiz. */
  verifyWebhook(headers: Headers, form: Record<string, string>, url: string): boolean;
  /** Never throws. There is no inbound `stop`: the socket closing is the end of the stream. */
  parse(msg: string): StreamIn;
  play(streamId: string, payload: Buffer): string;
  clear(streamId: string): string;
  /** Ends the call through the REST API. Rejects without credentials, ids or bodies in the message. */
  hangup(callId: string): Promise<void>;
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const baseUrl = (u: string) => u.split('?')[0]!;
const MAX_MSG = 100_000;
/** Nonces are remembered this long (24 h, far past the five minutes of the timestamp window). */
const NONCE_MS = 24 * 3600_000;

export function signV1(token: string, url: string, form: Record<string, string>): string {
  const msg = baseUrl(url) + Object.keys(form).sort().map((k) => `${k}=${form[k]}`).join('&');
  return createHmac('sha1', token).update(msg).digest('base64');
}

export function signV3(token: string, url: string, nonce: string): string {
  return createHmac('sha256', token).update(`${baseUrl(url)}.${nonce}`).digest('base64');
}

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

function sameSig(a: string | undefined, b: string): boolean {
  if (!a || a.length > 200) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface RealVobizOptions {
  authId: string;
  authToken: string;
  /** Override for tests. */
  apiBase?: string;
  now?: () => number;
  /** How many nonces are remembered (each for 24 hours). Full of unexpired ones: nothing more is accepted. */
  maxNonces?: number;
}

/** Vobiz's `timestamp` field as milliseconds: seconds, milliseconds or an ISO date. NaN if it is none of them. */
function stampMs(raw: string): number {
  if (/^\d{9,16}$/.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? n : n * 1000;
  }
  return /^\d{4}-\d\d-\d\d/.test(raw) ? Date.parse(raw) : NaN;
}

export function realVobiz(o: RealVobizOptions): VobizClient {
  const apiBase = (o.apiBase ?? 'https://api.vobiz.ai/api/v1').replace(/\/$/, '');
  const now = o.now ?? Date.now;
  const maxNonces = o.maxNonces ?? 20_000;
  const nonces = new Map<string, number>();

  return {
    answerXml(streamUrl) {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">${xmlEscape(streamUrl)}</Stream>\n</Response>`;
    },
    hangupXml() {
      return '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup reason="rejected"/>\n</Response>';
    },
    /**
     * What Vobiz signs (docs/superpowers/specs/2026-12-12-vobiz-notes.md): V1 covers the base URL and every form field
     * but carries no nonce or time, so alone it can be replayed for ever; V3 covers the URL and a fresh nonce but not
     * the form, so alone it could be replayed with other fields. Both are sent on every voice callback. Both must be
     * right, the nonce must be new, and the signed `timestamp` field (covered by V1) must be present and at most five
     * minutes old.
     */
    verifyWebhook(headers, form, url) {
      if (!o.authToken) return false;
      const nonce = first(headers['x-vobiz-signature-v3-nonce']);
      if (!nonce || nonce.length > 100) return false;
      if (!sameSig(first(headers['x-vobiz-signature']), signV1(o.authToken, url, form))) return false;
      if (!sameSig(first(headers['x-vobiz-signature-v3']), signV3(o.authToken, url, nonce))) return false;
      const t = now();
      // Vobiz's callbacks carry a `timestamp` (covered by V1). Without it nothing bounds a replay: refused.
      const at = form.timestamp === undefined ? NaN : stampMs(form.timestamp);
      if (!Number.isFinite(at) || Math.abs(t - at) > 5 * 60_000) return false;
      for (const [k, at] of nonces) if (t - at > NONCE_MS) nonces.delete(k);
      if (nonces.has(nonce) || nonces.size >= maxNonces) return false;
      nonces.set(nonce, t);
      return true;
    },
    parse(msg) {
      try {
        if (typeof msg !== 'string' || msg.length > MAX_MSG) return { type: 'other' };
        const j = JSON.parse(msg);
        if (!j || typeof j !== 'object') return { type: 'other' };
        if (j.event === 'media') {
          const p = j.media?.payload;
          return typeof p === 'string' ? { type: 'media', payload: Buffer.from(p, 'base64') } : { type: 'other' };
        }
        if (j.event === 'start') {
          const { callId, streamId } = j.start ?? {};
          return typeof callId === 'string' && typeof streamId === 'string' ? { type: 'start', callId, streamId } : { type: 'other' };
        }
        if (j.event === 'clearedAudio') return { type: 'cleared' };
        return { type: 'other' };
      } catch {
        return { type: 'other' };
      }
    },
    play(streamId, payload) {
      return JSON.stringify({ event: 'playAudio', streamId, media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: payload.toString('base64') } });
    },
    clear(streamId) {
      return JSON.stringify({ event: 'clearAudio', streamId });
    },
    async hangup(callId) {
      let res: Response;
      try {
        res = await fetch(`${apiBase}/Account/${encodeURIComponent(o.authId)}/Call/${encodeURIComponent(callId)}/`, {
          method: 'DELETE',
          headers: { 'x-auth-id': o.authId, 'x-auth-token': o.authToken },
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new Error('vobiz hangup failed');
      }
      if (!res.ok) throw new Error(`vobiz hangup failed (${res.status})`);
    },
  };
}

export interface FakeVobiz extends VobizClient {
  hangups: string[];
  /** Make the next hangup reject. */
  failHangup: boolean;
  /** Valid V1 and V3 headers for this request, with the fake's token and a fresh nonce (or the one given). */
  sign(url: string, form: Record<string, string>, nonce?: string): Record<string, string>;
}

export const FAKE_VOBIZ_TOKEN = 'fake-vobiz-token';

export function fakeVobiz(now?: () => number): FakeVobiz {
  const real = realVobiz({ authId: 'MA_FAKE', authToken: FAKE_VOBIZ_TOKEN, ...(now ? { now } : {}) });
  let n = 0;
  const f: FakeVobiz = {
    ...real,
    hangups: [],
    failHangup: false,
    sign(url, form, nonce = `fake-nonce-${++n}-${Math.random().toString(36).slice(2)}`) {
      return {
        'x-vobiz-signature': signV1(FAKE_VOBIZ_TOKEN, url, form),
        'x-vobiz-signature-v3': signV3(FAKE_VOBIZ_TOKEN, url, nonce),
        'x-vobiz-signature-v3-nonce': nonce,
      };
    },
    async hangup(callId) {
      f.hangups.push(callId);
      if (f.failHangup) throw new Error('vobiz hangup failed');
    },
  };
  return f;
}
