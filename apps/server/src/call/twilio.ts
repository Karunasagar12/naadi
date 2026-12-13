/**
 * Sends the link by SMS through Twilio's REST API over `fetch` (no SDK). Behind `SmsClient`, so tests use
 * `fakeSms()`. The credentials are used only in the Authorization header. `send` never throws, and nothing
 * it returns or raises contains the credentials, the phone number or the response body.
 */

/** What a send reports back. Only Twilio's status word, its numeric error code and the segment count: no body, no number. */
export interface SmsResult {
  ok: boolean;
  status?: string;
  code?: number;
  segments?: number;
}

export interface SmsClient {
  send(to: string, body: string): Promise<SmsResult>;
}

export interface RealSmsOptions {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  from: string;
  /** Override for tests. */
  base?: string;
}

export function realSms(o: RealSmsOptions): SmsClient {
  const base = (o.base ?? 'https://api.twilio.com').replace(/\/$/, '');
  return {
    async send(to, body) {
      try {
        const res = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(o.accountSid)}/Messages.json`, {
          method: 'POST',
          headers: {
            authorization: `Basic ${Buffer.from(`${o.apiKeySid}:${o.apiKeySecret}`).toString('base64')}`,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ To: to, From: o.from, Body: body }).toString(),
          signal: AbortSignal.timeout(10_000),
        });
        let j: any = null;
        try {
          j = await res.json();
        } catch {
          /* no readable body: the HTTP result alone */
        }
        const r: SmsResult = { ok: res.ok };
        if (typeof j?.status === 'string' && /^[a-z_]{1,20}$/.test(j.status)) r.status = j.status;
        const code = res.ok ? j?.error_code : j?.code;
        if (Number.isInteger(Number(code)) && code !== null && code !== undefined && code !== '') r.code = Number(code);
        const seg = Number(j?.num_segments);
        if (Number.isInteger(seg) && seg > 0 && seg < 100) r.segments = seg;
        return r;
      } catch {
        return { ok: false };
      }
    },
  };
}

export interface FakeSms extends SmsClient {
  sent: Array<{ to: string; body: string }>;
  /** Make sends fail. */
  fail: boolean;
}

export function fakeSms(): FakeSms {
  const f: FakeSms = {
    sent: [],
    fail: false,
    async send(to, body) {
      f.sent.push({ to, body });
      return { ok: !f.fail };
    },
  };
  return f;
}
