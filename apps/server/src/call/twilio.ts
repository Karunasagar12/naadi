/**
 * Sends the link by SMS through Twilio's REST API over `fetch` (no SDK). Behind `SmsClient`, so tests use
 * `fakeSms()`. The credentials are used only in the Authorization header. `send` never throws, and nothing
 * it returns or raises contains the credentials, the phone number or the response body.
 */

export interface SmsClient {
  send(to: string, body: string): Promise<{ ok: boolean }>;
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
        return { ok: res.ok };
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
