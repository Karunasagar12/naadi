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

/**
 * Optional extras for a refused webhook: where to write the one diagnostic line, and the request facts the diagnostic
 * compares against. Passing it never changes the accept/reject decision.
 */
export interface VerifyContext {
  /** Called with ONE secret-free line, only when the webhook is refused. */
  log?: (line: string) => void;
  /** The request's Host header (for the host_header_based candidate). */
  host?: string;
  /** The request's raw query string, without the `?` (for the with_query_string candidate). */
  query?: string;
}

export type RefusalStep =
  | 'no_token' | 'no_nonce' | 'v1_mismatch' | 'v3_mismatch' | 'no_timestamp' | 'stale_timestamp' | 'replayed_nonce' | 'nonce_table_full';

export interface VobizClient {
  /** The Answer reply: a two-way mu-law 8 kHz stream that keeps the call alive. */
  answerXml(streamUrl: string): string;
  /** The Answer reply that refuses the call. */
  hangupXml(): string;
  /** `form` is the decoded form body; `url` is the callback URL exactly as configured at Vobiz. */
  verifyWebhook(headers: Headers, form: Record<string, string>, url: string, ctx?: VerifyContext): boolean;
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

// ---------- why a webhook was refused (diagnostic only) ----------

const hmac = (algo: 'sha1' | 'sha256', token: string, msg: string) => createHmac(algo, token).update(msg).digest('base64');
const eq = (a: string | undefined, b: string) => a !== undefined && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hdr = (h: Headers, name: string) => first(h[name]);

function stampShape(raw: string): 'seconds' | 'millis' | 'iso' | 'other' {
  if (/^\d{9,11}$/.test(raw)) return 'seconds';
  if (/^\d{12,16}$/.test(raw)) return 'millis';
  return /^\d{4}-\d\d-\d\d/.test(raw) ? 'iso' : 'other';
}

/** Candidate base URLs (query stripped), as labels. Duplicates of an earlier candidate are dropped. */
function candidates(url: string, host: string | undefined, query: string | undefined): Array<[string, string]> {
  const b = baseUrl(url);
  const out: Array<[string, string]> = [['as_configured', b]];
  const add = (label: string, u: string | null) => {
    if (u !== null && !out.some(([, x]) => x === u)) out.push([label, u]);
  };
  add('trailing_slash_added', b.endsWith('/') ? null : `${b}/`);
  add('trailing_slash_removed', b.endsWith('/') ? b.replace(/\/+$/, '') : null);
  add('http_scheme', b.startsWith('https://') ? `http://${b.slice(8)}` : null);
  add('with_port_443', /^https:\/\/[^/:]+(\/|$)/.test(b) ? b.replace(/^(https:\/\/[^/:]+)/, '$1:443') : null);
  if (host && /^[A-Za-z0-9.:-]{1,255}$/.test(host)) {
    const m = /^(https?):\/\/[^/]+(\/.*)?$/.exec(b);
    if (m) add('host_header_based', `${m[1]}://${host}${m[2] ?? ''}`);
  }
  add('with_query_string', query ? `${b}?${query}` : null);
  return out;
}

export interface DiagnoseInput {
  token: string;
  step: RefusalStep;
  headers: Headers;
  form: Record<string, string>;
  /** The URL signed against, as configured. */
  url: string;
  now: number;
  host?: string;
  query?: string;
}

/**
 * ONE log line saying why a webhook was refused. Pure. It carries names, counts, lengths, labels and ages only: never
 * the token, a signature, a nonce, or a form value (those include phone numbers).
 */
export function diagnoseWebhook(i: DiagnoseInput): string {
  const h = i.headers;
  const names = Object.keys(h).map((k) => k.toLowerCase());
  const sigHeaders = names.filter((k) => k.startsWith('x-vobiz') || k.startsWith('x-plivo')).sort();
  const nonceHeaders = sigHeaders.filter((k) => k.includes('nonce'));
  const ct = hdr(h, 'content-type');
  const fieldNames = Object.keys(i.form).sort();
  const lenOf = (n: string) => {
    const v = hdr(h, n);
    return v === undefined ? 'absent' : String(v.length);
  };
  const nonce = hdr(h, 'x-vobiz-signature-v3-nonce') ?? '';
  const raw = i.form.timestamp;
  let ts = 'absent';
  if (raw !== undefined) {
    const at = stampMs(raw);
    ts = `${stampShape(raw)} age_s=${Number.isFinite(at) ? Math.round((i.now - at) / 1000) : 'n/a'}`;
  }

  const cands = candidates(i.url, i.host, i.query);
  const v1h = hdr(h, 'x-vobiz-signature');
  const v2h = hdr(h, 'x-vobiz-signature-v2');
  const v3h = hdr(h, 'x-vobiz-signature-v3');
  const sorted = Object.keys(i.form).sort();
  const bodies: Array<[string, string]> = [
    ['sorted_kv_amp', sorted.map((k) => `${k}=${i.form[k]}`).join('&')],
    ['sorted_concat', sorted.map((k) => `${k}${i.form[k]}`).join('')],
    ['unsorted_kv_amp', Object.keys(i.form).map((k) => `${k}=${i.form[k]}`).join('&')],
  ];
  const v1: string[] = [];
  const v2: string[] = [];
  const v3: string[] = [];
  if (i.token) {
    for (const [cl, cu] of cands) {
      for (const [bl, body] of bodies) if (eq(v1h, hmac('sha1', i.token, cu + body))) v1.push(`${cl}/${bl}`);
      if (nonce && eq(v2h, hmac('sha256', i.token, cu + nonce))) v2.push(cl);
      if (nonce && eq(v3h, hmac('sha256', i.token, `${cu}.${nonce}`))) v3.push(cl);
    }
  }
  const list = (a: string[]) => (a.length ? a.join(',') : 'none');
  return [
    `vobiz webhook refused: step=${i.step}`,
    `headers=[${sigHeaders.join(',')}]`,
    `content_type=${ct === undefined ? 'absent' : ct}`,
    `fields=[${fieldNames.join(',')}] count=${fieldNames.length}`,
    `len_v1=${lenOf('x-vobiz-signature')} len_v2=${lenOf('x-vobiz-signature-v2')} len_v3=${lenOf('x-vobiz-signature-v3')}`,
    `nonce_headers=${nonceHeaders.map((n) => `${n}:${lenOf(n)}`).join(',') || 'none'}`,
    `timestamp=${ts}`,
    `signed_url=${baseUrl(i.url)}`,
    `v1_match=${list(v1)} v2_match=${list(v2)} v3_match=${list(v3)}`,
  ].join(' ');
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

  /** The decision: null when the webhook is accepted (and its nonce remembered), else the first step that failed. */
  function check(headers: Headers, form: Record<string, string>, url: string, t: number): RefusalStep | null {
    if (!o.authToken) return 'no_token';
    const nonce = first(headers['x-vobiz-signature-v3-nonce']);
    if (!nonce || nonce.length > 100) return 'no_nonce';
    if (!sameSig(first(headers['x-vobiz-signature']), signV1(o.authToken, url, form))) return 'v1_mismatch';
    if (!sameSig(first(headers['x-vobiz-signature-v3']), signV3(o.authToken, url, nonce))) return 'v3_mismatch';
    // Vobiz's callbacks carry a `timestamp` (covered by V1). Without it nothing bounds a replay: refused.
    const at = form.timestamp === undefined ? NaN : stampMs(form.timestamp);
    if (!Number.isFinite(at)) return 'no_timestamp';
    if (Math.abs(t - at) > 5 * 60_000) return 'stale_timestamp';
    for (const [k, seen] of nonces) if (t - seen > NONCE_MS) nonces.delete(k);
    if (nonces.has(nonce)) return 'replayed_nonce';
    if (nonces.size >= maxNonces) return 'nonce_table_full';
    nonces.set(nonce, t);
    return null;
  }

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
    verifyWebhook(headers, form, url, ctx) {
      const t = now();
      const step = check(headers, form, url, t);
      if (step === null) return true;
      if (ctx?.log) {
        try {
          ctx.log(diagnoseWebhook({ token: o.authToken, step, headers, form, url, now: t, ...(ctx.host ? { host: ctx.host } : {}), ...(ctx.query ? { query: ctx.query } : {}) }));
        } catch {
          /* a diagnostic never changes the decision */
        }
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
