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
  | { type: 'start'; callId?: string; streamId?: string; mediaFormat?: { encoding?: unknown; sampleRate?: unknown } }
  | { type: 'media'; payload: Buffer }
  | { type: 'cleared' }
  | { type: 'other' };

export type Headers = Record<string, string | string[] | undefined>;

/**
 * Optional extras for a refused webhook: where to write the one diagnostic line, and the request facts the diagnostic
 * compares against. Passing it never changes the accept/reject decision.
 */
export interface VerifyContext {
  /** Called with ONE secret-free line when the webhook is refused (and for the one-line warning when no time field could be read). */
  log?: (line: string) => void;
  /** Called with ONE secret-free line when the webhook is accepted. */
  info?: (line: string) => void;
  /** The request's Host header (for the host_header_based candidate). */
  host?: string;
  /** The request's raw query string, without the `?` (for the with_query_string candidate). */
  query?: string;
}

export type RefusalStep =
  | 'no_token' | 'no_nonce' | 'v1_mismatch' | 'v3_mismatch' | 'no_timestamp' | 'stale_timestamp' | 'replayed_nonce' | 'nonce_table_full';

export interface VobizClient {
  /** The Answer reply: a two-way mu-law 8 kHz stream that keeps the call alive. */
  answerXml(streamUrl: string, statusUrl?: string): string;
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

/**
 * The SHAPE of one stream message, never a value: the event name (only if it is a plain word), the sorted key names at the
 * top and inside start / media / mediaFormat, and the type and length of the format fields.
 */
export function messageShape(raw: string): string {
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== 'object') return 'not_an_object';
    const keys = (o: unknown) => (o && typeof o === 'object' ? Object.keys(o as object).sort().map((k) => k.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30)).join(',') : '-');
    const ty = (v: unknown) => (typeof v === 'string' ? `string(${v.length})` : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    const ev = typeof j.event === 'string' && /^[A-Za-z_]{1,20}$/.test(j.event) ? j.event : typeof j.event;
    const parts = [`event=${ev}`, `top=[${keys(j)}]`];
    if (j.start && typeof j.start === 'object') {
      parts.push(`start=[${keys(j.start)}]`);
      const mf = j.start.mediaFormat;
      if (mf && typeof mf === 'object') parts.push(`mediaFormat=[${Object.keys(mf).sort().map((k) => `${k.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30)}:${ty(mf[k])}`).join(',')}]`);
      else parts.push(`mediaFormat=${ty(mf)}`);
    }
    if (j.media && typeof j.media === 'object') {
      parts.push(`media=[${Object.keys(j.media).sort().map((k) => `${k.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30)}:${ty(j.media[k])}`).join(',')}]`);
    }
    return parts.join(' ');
  } catch {
    return 'not_json';
  }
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
    const at = parseTime(raw, i.now);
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
    shapesOf(i.form),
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
  /** The longest one call may last, in ms: bounds how old a hang-up's SessionStart may be. Default 20 minutes. */
  callMaxMs?: number;
}

const IST_MS = 5.5 * 3600_000;

/**
 * A time field as epoch milliseconds: epoch seconds, epoch millis, ISO 8601, or "YYYY-MM-DD HH:MM:SS" with an optional
 * fraction. Without a zone the clock time is tried as UTC and as IST (+05:30) and the one closer to `nowMs` is taken.
 * NaN if it is none of those.
 */
export function parseTime(raw: string | undefined, nowMs: number): number {
  if (raw === undefined) return NaN;
  const r = raw.trim();
  if (/^\d{9,16}$/.test(r)) {
    const n = Number(r);
    return n > 1e12 ? n : n * 1000;
  }
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?\s*(Z|[+-]\d\d:?\d\d)?$/.exec(r);
  if (!m) return NaN;
  const ms = m[7] ? Number(`0.${m[7]}`) * 1000 : 0;
  const clock = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) + Math.floor(ms);
  if (!Number.isFinite(clock)) return NaN;
  if (m[8]) {
    if (m[8] === 'Z') return clock;
    const sign = m[8][0] === '-' ? -1 : 1;
    const hh = Number(m[8].slice(1, 3));
    const mm = Number(m[8].slice(-2));
    return clock - sign * (hh * 60 + mm) * 60_000;
  }
  const asUtc = clock;
  const asIst = clock - IST_MS;
  return Math.abs(nowMs - asIst) < Math.abs(nowMs - asUtc) ? asIst : asUtc;
}

/** A zone-less "YYYY-MM-DD HH:MM:SS[.ffffff]" read as UTC, in epoch ms. */
function at0(raw: string): number {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d+))?$/.exec(raw.trim())!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) + (m[7] ? Math.floor(Number(`0.${m[7]}`) * 1000) : 0);
}

/** The SHAPE of a value, never the value: its digit count, or a pattern such as dddd-dd-dd dd:dd:dd. */
export function shapeOf(raw: string | undefined): string {
  if (raw === undefined) return 'absent';
  if (raw === '') return 'empty';
  if (/^\d+$/.test(raw)) return `digits(${raw.length})`;
  return raw.slice(0, 40).replace(/[0-9A-Za-z]/g, (c) => (/\d/.test(c) ? 'd' : c === 'T' || c === 'Z' ? c : 'a')) + (raw.length > 40 ? '...' : '');
}

const TIME_FIELDS = ['SessionStart', 'EndTime', 'StartTime', 'AnswerTime'] as const;
const shapesOf = (form: Record<string, string>) => TIME_FIELDS.map((k) => `${k}=${shapeOf(form[k])}`).join(' ');

/** Only a plain event name is ever written to a log. */
const eventName = (form: Record<string, string>) => (form.Event && /^[A-Za-z_]{1,30}$/.test(form.Event) ? form.Event : 'other');

/** The one INFO line for an accepted webhook: the event name and the shapes of its time fields, no values. */
export function acceptedLine(form: Record<string, string>): string {
  return `vobiz webhook accepted event=${eventName(form)} ${shapesOf(form)}`;
}

export function realVobiz(o: RealVobizOptions): VobizClient {
  const apiBase = (o.apiBase ?? 'https://api.vobiz.ai/api/v1').replace(/\/$/, '');
  const now = o.now ?? Date.now;
  const maxNonces = o.maxNonces ?? 20_000;
  const nonces = new Map<string, number>();

  /** Set by `check` when the webhook was accepted although its time field was missing, unreadable or outside the window. */
  let timeNote: { fields: string[]; why: 'missing' | 'unreadable' | 'outside_window' } | null = null;
  /** The measured offsets of the time field the freshness rule looked at, for the accepted INFO line. */
  let skew: { utc: number | null; ist: number | null; field: string } | null = null;

  /**
   * The decision: null when the webhook is accepted (and its nonce remembered), else the first step that failed.
   * Both signatures and a fresh nonce are required. The time fields (`timestamp`, else SessionStart / EndTime) are NOT
   * a reason to refuse: nobody has yet seen which zone Vobiz's clock is in, and a wrong guess would refuse every real
   * call. A field that is missing, unreadable or outside the five-minute window is accepted with one warning, and the
   * accepted line carries the measured offsets (read as UTC and as IST) so the next real call settles it.
   */
  function check(headers: Headers, form: Record<string, string>, url: string, t: number): RefusalStep | null {
    timeNote = null;
    skew = null;
    if (!o.authToken) return 'no_token';
    const nonce = first(headers['x-vobiz-signature-v3-nonce']);
    if (!nonce || nonce.length > 100) return 'no_nonce';
    if (!sameSig(first(headers['x-vobiz-signature']), signV1(o.authToken, url, form))) return 'v1_mismatch';
    if (!sameSig(first(headers['x-vobiz-signature-v3']), signV3(o.authToken, url, nonce))) return 'v3_mismatch';
    const FIVE = 5 * 60_000;
    const within = (at: number, ms: number) => Math.abs(t - at) <= ms;
    const hangup = baseUrl(url).endsWith('/hangup');
    const names = hangup ? ['timestamp', 'EndTime', 'SessionStart'] : ['timestamp', 'SessionStart'];
    const present = names.filter((k) => form[k] !== undefined);
    const field = present[0];
    if (!field) timeNote = { fields: [], why: 'missing' };
    else {
      const at = parseTime(form[field], t);
      if (!Number.isFinite(at)) timeNote = { fields: [field], why: 'unreadable' };
      else {
        const lim = hangup && field === 'SessionStart' ? (o.callMaxMs ?? 20 * 60_000) + FIVE : FIVE;
        if (!within(at, lim)) timeNote = { fields: [field], why: 'outside_window' };
        const clock = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?$/.test((form[field] ?? '').trim());
        // The raw clock read as UTC, and as IST (+05:30).
        const utc = clock ? at0(form[field]!) : at;
        skew = { utc: Math.round((t - utc) / 1000), ist: clock ? Math.round((t - (utc - IST_MS)) / 1000) : null, field };
      }
    }
    for (const [k, seen] of nonces) if (t - seen > NONCE_MS) nonces.delete(k);
    if (nonces.has(nonce)) return 'replayed_nonce';
    if (nonces.size >= maxNonces) return 'nonce_table_full';
    nonces.set(nonce, t);
    return null;
  }

  return {
    answerXml(streamUrl, statusUrl) {
      // maxRetries: each retry is a NEW websocket (and a new streamId). statusCallbackUrl: Vobiz reports why a stream sent nothing.
      const status = statusUrl ? ` maxRetries="3" statusCallbackUrl="${xmlEscape(statusUrl)}" statusCallbackMethod="POST"` : '';
      return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream bidirectional="true" keepCallAlive="true"${status} contentType="audio/x-mulaw;rate=8000">${xmlEscape(streamUrl)}</Stream>\n</Response>`;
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
      if (step === null) {
        try {
          if (timeNote && ctx?.log) {
            // Shapes only: which time fields arrived and what they look like, so the next round is not blind.
            const tried = ['timestamp', 'SessionStart', 'EndTime'].map((k) => `${k}=${shapeOf(form[k])}`).join(' ');
            ctx.log(`vobiz webhook accepted despite its time field (${timeNote.why}; signatures and nonce decided): ${tried}`);
          }
          ctx?.info?.(acceptedLine(form) + (skew ? ` skew_field=${skew.field} skew_utc_s=${skew.utc} skew_ist_s=${skew.ist ?? 'n/a'}` : ''));
        } catch {
          /* logging never changes the decision */
        }
        return true;
      }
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
        const ev = typeof j.event === 'string' ? j.event.toLowerCase() : '';
        if (ev === 'media') {
          const p = j.media?.payload ?? j.payload;
          return typeof p === 'string' ? { type: 'media', payload: Buffer.from(p, 'base64') } : { type: 'other' };
        }
        if (ev === 'start') {
          // Tolerant: any start event is a start. The ids and the format are read when they are there, in the shapes
          // seen so far (camelCase, snake_case, PascalCase), and the bridge fills in what is missing.
          const st = j.start && typeof j.start === 'object' ? j.start : j;
          const str = (...keys: string[]) => {
            for (const k of keys) if (typeof st[k] === 'string' && st[k]) return st[k] as string;
            return undefined;
          };
          const callId = str('callId', 'call_id', 'CallUUID', 'callUUID', 'callUuid');
          const streamId = str('streamId', 'stream_id', 'StreamId', 'streamSid', 'stream_sid');
          const mf = st.mediaFormat ?? st.media_format ?? st.MediaFormat;
          const mfo = mf && typeof mf === 'object' ? mf : undefined;
          return {
            type: 'start',
            ...(callId ? { callId } : {}),
            ...(streamId ? { streamId } : {}),
            ...(mfo ? { mediaFormat: { encoding: mfo.encoding ?? mfo.Encoding ?? mfo.contentType, sampleRate: mfo.sampleRate ?? mfo.sample_rate ?? mfo.rate } } : {}),
          };
        }
        if (ev === 'clearedaudio') return { type: 'cleared' };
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
