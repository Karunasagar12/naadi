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
/** V3 nonces are remembered this long, so a captured request cannot be replayed. */
const NONCE_MS = 5 * 60_000;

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
}

export function realVobiz(o: RealVobizOptions): VobizClient {
  const apiBase = (o.apiBase ?? 'https://api.vobiz.ai/api/v1').replace(/\/$/, '');
  const now = o.now ?? Date.now;
  const nonces = new Map<string, number>();

  return {
    answerXml(streamUrl) {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">${xmlEscape(streamUrl)}</Stream>\n</Response>`;
    },
    hangupXml() {
      return '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup reason="rejected"/>\n</Response>';
    },
    verifyWebhook(headers, form, url) {
      if (!o.authToken) return false;
      // V1 covers the form fields. It is the one preferred.
      if (sameSig(first(headers['x-vobiz-signature']), signV1(o.authToken, url, form))) return true;
      // V3 covers the url and a nonce. A nonce is accepted once.
      const nonce = first(headers['x-vobiz-signature-v3-nonce']);
      if (nonce && nonce.length <= 100 && sameSig(first(headers['x-vobiz-signature-v3']), signV3(o.authToken, url, nonce))) {
        const t = now();
        for (const [k, at] of nonces) if (t - at > NONCE_MS) nonces.delete(k);
        if (nonces.has(nonce)) return false;
        nonces.set(nonce, t);
        if (nonces.size > 5000) nonces.delete(nonces.keys().next().value!);
        return true;
      }
      return false;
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
  /** A valid V1 signature for this request, with the fake's token. */
  sign(url: string, form: Record<string, string>): string;
}

export const FAKE_VOBIZ_TOKEN = 'fake-vobiz-token';

export function fakeVobiz(): FakeVobiz {
  const real = realVobiz({ authId: 'MA_FAKE', authToken: FAKE_VOBIZ_TOKEN });
  const f: FakeVobiz = {
    ...real,
    hangups: [],
    failHangup: false,
    sign: (url, form) => signV1(FAKE_VOBIZ_TOKEN, url, form),
    async hangup(callId) {
      f.hangups.push(callId);
      if (f.failHangup) throw new Error('vobiz hangup failed');
    },
  };
  return f;
}
