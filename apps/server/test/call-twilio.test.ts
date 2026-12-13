import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeSms, realSms } from '../src/call/twilio.js';

const CREDS = { accountSid: 'ACtest123', apiKeySid: 'SKtest456', apiKeySecret: 'SECRET-NEVER-LEAK', from: '+15005550006' };
const PHONE = '+919812345678';

describe('twilio sms', () => {
  let srv: Server | null = null;
  afterEach(() => void srv?.close());
  const serve = async (status: number) => {
    const seen: Array<{ url?: string; auth?: string; ctype?: string; body: string }> = [];
    srv = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen.push({ url: req.url, auth: req.headers.authorization, ctype: req.headers['content-type'], body: b });
        res.statusCode = status;
        res.end(`{"to":"${PHONE}","message":"bad ${CREDS.apiKeySecret}"}`);
      });
    });
    await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
    return { seen, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` };
  };

  it('posts form-encoded To, From, Body with basic auth from the API key', async () => {
    const { seen, base } = await serve(201);
    const r = await realSms({ ...CREDS, base }).send(PHONE, 'Naadi CPR coach: tap, then press Start. https://x/y?i=1&t=2');
    expect(r).toEqual({ ok: true });
    expect(seen[0]!.url).toBe('/2010-04-01/Accounts/ACtest123/Messages.json');
    expect(seen[0]!.ctype).toContain('application/x-www-form-urlencoded');
    expect(seen[0]!.auth).toBe(`Basic ${Buffer.from('SKtest456:SECRET-NEVER-LEAK').toString('base64')}`);
    const p = new URLSearchParams(seen[0]!.body);
    expect(p.get('To')).toBe(PHONE);
    expect(p.get('From')).toBe(CREDS.from);
    expect(p.get('Body')).toBe('Naadi CPR coach: tap, then press Start. https://x/y?i=1&t=2');
  });
  it('returns ok false on any non-2xx, and never throws or leaks', async () => {
    for (const status of [400, 401, 429, 500]) {
      const { base } = await serve(status);
      const r = await realSms({ ...CREDS, base }).send(PHONE, 'hi');
      expect(r).toEqual({ ok: false });
      srv!.close();
    }
  });
  it('returns ok false when the network fails', async () => {
    expect(await realSms({ ...CREDS, base: 'http://127.0.0.1:1' }).send(PHONE, 'hi')).toEqual({ ok: false });
  });
  it('the fake records what was sent', async () => {
    const f = fakeSms();
    expect(await f.send(PHONE, 'x')).toEqual({ ok: true });
    f.fail = true;
    expect(await f.send(PHONE, 'y')).toEqual({ ok: false });
    expect(f.sent).toEqual([{ to: PHONE, body: 'x' }, { to: PHONE, body: 'y' }]);
  });
});
