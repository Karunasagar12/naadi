import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { diagnoseWebhook, realVobiz, signV1, signV3 } from '../src/call/vobiz.js';

const TOKEN = 'SECRET-TOKEN-9f3a1c77';
const URL_ = 'https://naadi.example.test/api/call/answer';
const NONCE = 'NONCE-VALUE-aa11bb22cc33';
const NOW = Date.parse('2026-12-13T10:00:00Z');
const form = { CallUUID: 'UUID-0123-SECRETCALL', From: '919812345678', To: '918000000000', timestamp: String(Math.floor(NOW / 1000) - 10) };

const v2 = (url: string) => createHmac('sha256', TOKEN).update(url + NONCE).digest('base64');
const good = () => ({
  'x-vobiz-signature': signV1(TOKEN, URL_, form),
  'x-vobiz-signature-v2': v2(URL_),
  'x-vobiz-signature-v3': signV3(TOKEN, URL_, NONCE),
  'x-vobiz-signature-v3-nonce': NONCE,
  'content-type': 'application/x-www-form-urlencoded',
  host: 'naadi.example.test',
  'x-plivo-extra': 'zzz',
});
const run = (over: Record<string, any> = {}, step: any = 'v1_mismatch', extra: Record<string, any> = {}) =>
  diagnoseWebhook({ token: TOKEN, step, headers: { ...good(), ...over }, form, url: URL_, now: NOW, ...extra });

describe('diagnoseWebhook', () => {
  it('is one line and never carries the token, a signature, the nonce or a form value', () => {
    const h = { ...good(), 'x-vobiz-signature': 'WRONGSIG-aaaa' };
    const out = run(h);
    expect(out).not.toContain('\n');
    const secrets = [TOKEN, NONCE, 'WRONGSIG-aaaa', h['x-vobiz-signature-v2'], h['x-vobiz-signature-v3'], signV1(TOKEN, URL_, form), ...Object.values(form), '919812345678', 'UUID-0123'];
    for (const s of secrets) expect(out).not.toContain(s);
    expect(out).toContain('step=v1_mismatch');
    expect(out).toContain('fields=[CallUUID,From,To,timestamp] count=4');
    expect(out).toContain('x-plivo-extra');
    expect(out).toContain('content_type=application/x-www-form-urlencoded');
    expect(out).toContain(`len_v1=13`);
    expect(out).toContain('timestamp=seconds age_s=10');
    expect(out).toContain(`signed_url=${URL_}`);
  });

  it('strips a query string from the signed url', () => {
    const out = diagnoseWebhook({ token: TOKEN, step: 'v1_mismatch', headers: good(), form, url: `${URL_}?a=SECRETQ`, now: NOW });
    expect(out).not.toContain('SECRETQ');
  });

  it('reports the winning candidate and v1 variant, as labels only', () => {
    expect(run()).toContain('v1_match=as_configured/sorted_kv_amp,');
    expect(run()).toContain('v2_match=as_configured');
    expect(run()).toContain('v3_match=as_configured');
  });

  it('finds a slash, scheme, port, host-header and query variant', () => {
    const slash = run({ 'x-vobiz-signature-v3': signV3(TOKEN, URL_ + '/', NONCE) });
    expect(slash).toContain('v3_match=trailing_slash_added');
    const http = run({ 'x-vobiz-signature-v3': signV3(TOKEN, URL_.replace('https', 'http'), NONCE) });
    expect(http).toContain('v3_match=http_scheme');
    const port = run({ 'x-vobiz-signature-v3': signV3(TOKEN, 'https://naadi.example.test:443/api/call/answer', NONCE) });
    expect(port).toContain('v3_match=with_port_443');
    const host = run({ 'x-vobiz-signature-v3': signV3(TOKEN, 'https://other.test/api/call/answer', NONCE) }, 'v3_mismatch', { host: 'other.test' });
    expect(host).toContain('v3_match=host_header_based');
    const q = run({ 'x-vobiz-signature-v3': createHmac('sha256', TOKEN).update(`${URL_}?x=1.${NONCE}`).digest('base64') }, 'v3_mismatch', { query: 'x=1' });
    expect(q).toContain('v3_match=with_query_string');
    expect(q).not.toContain('x=1');
  });

  it('tries the Plivo concat style and the received order for V1', () => {
    const concat = createHmac('sha1', TOKEN).update(URL_ + Object.keys(form).sort().map((k) => k + (form as any)[k]).join('')).digest('base64');
    expect(run({ 'x-vobiz-signature': concat })).toContain('v1_match=as_configured/sorted_concat');
    const unsorted = { To: 'a', From: 'b', timestamp: form.timestamp };
    const sig = createHmac('sha1', TOKEN).update(URL_ + Object.keys(unsorted).map((k) => `${k}=${(unsorted as any)[k]}`).join('&')).digest('base64');
    const out = diagnoseWebhook({ token: TOKEN, step: 'v1_mismatch', headers: { ...good(), 'x-vobiz-signature': sig }, form: unsorted, url: URL_, now: NOW });
    expect(out).toContain('v1_match=as_configured/unsorted_kv_amp');
  });

  it('says none when nothing matches, and copes with no token, no headers and odd timestamps', () => {
    expect(run({ 'x-vobiz-signature': 'bad', 'x-vobiz-signature-v3': 'bad' })).toContain('v1_match=none v2_match=none v3_match=none'.replace('v2_match=none', 'v2_match=as_configured'));
    const bare = diagnoseWebhook({ token: '', step: 'no_token', headers: {}, form: { timestamp: 'garbage' }, url: URL_, now: NOW });
    expect(bare).toContain('step=no_token');
    expect(bare).toContain('timestamp=other age_s=n/a');
    expect(bare).toContain('headers=[]');
    expect(bare).toContain('v1_match=none');
  });
});

describe('verifyWebhook logs one line only when it refuses, and decides as before', () => {
  const mk = () => realVobiz({ authId: 'A', authToken: TOKEN, now: () => NOW, maxNonces: 1 });
  const lines = () => {
    const l: string[] = [];
    return { l, ctx: { log: (x: string) => l.push(x) } };
  };

  it('logs nothing for an accepted webhook', () => {
    const { l, ctx } = lines();
    expect(mk().verifyWebhook(good(), form, URL_, ctx)).toBe(true);
    expect(l).toHaveLength(0);
  });

  it('names the first failing step', () => {
    const cases: Array<[string, any, Record<string, string>, any]> = [
      ['no_nonce', { ...good(), 'x-vobiz-signature-v3-nonce': undefined }, form, null],
      ['v1_mismatch', { ...good(), 'x-vobiz-signature': 'x' }, form, null],
      ['v3_mismatch', { ...good(), 'x-vobiz-signature-v3': 'x' }, form, null],
    ];
    for (const [step, h, f] of cases) {
      const { l, ctx } = lines();
      expect(mk().verifyWebhook(h, f, URL_, ctx)).toBe(false);
      expect(l).toHaveLength(1);
      expect(l[0]).toContain(`step=${step}`);
    }
  });

  it('names no_token, stale_timestamp, replayed_nonce and nonce_table_full', () => {
    let o = lines();
    expect(realVobiz({ authId: 'A', authToken: '', now: () => NOW }).verifyWebhook(good(), form, URL_, o.ctx)).toBe(false);
    expect(o.l[0]).toContain('step=no_token');

    const old = { timestamp: String(Math.floor(NOW / 1000) - 3600) };
    o = lines();
    expect(mk().verifyWebhook({ ...good(), 'x-vobiz-signature': signV1(TOKEN, URL_, old) }, old, URL_, o.ctx)).toBe(false);
    expect(o.l[0]).toContain('step=stale_timestamp');
    expect(o.l[0]).toContain('age_s=3600');

    const v = mk();
    expect(v.verifyWebhook(good(), form, URL_)).toBe(true);
    o = lines();
    expect(v.verifyWebhook(good(), form, URL_, o.ctx)).toBe(false);
    expect(o.l[0]).toContain('step=replayed_nonce');

    const n2 = 'other-nonce';
    o = lines();
    expect(v.verifyWebhook({ ...good(), 'x-vobiz-signature-v3': signV3(TOKEN, URL_, n2), 'x-vobiz-signature-v3-nonce': n2 }, form, URL_, o.ctx)).toBe(false);
    expect(o.l[0]).toContain('step=nonce_table_full');
  });

  it('every refusal carries the shapes of SessionStart, EndTime, StartTime and AnswerTime, never their values', () => {
    const f = { ...form, SessionStart: '2026-12-14 10:00:00', EndTime: '1765700000', StartTime: '', Event: 'Hangup' };
    const out = diagnoseWebhook({ token: TOKEN, step: 'v1_mismatch', headers: good(), form: f, url: URL_, now: NOW });
    expect(out).toContain('SessionStart=dddd-dd-dd dd:dd:dd EndTime=digits(10) StartTime=empty AnswerTime=absent');
    expect(out).not.toContain('2026-12-14');
    expect(out).not.toContain('1765700000');
  });

  it('a throwing logger never changes the decision', () => {
    const ctx = { log: () => { throw new Error('boom'); } };
    expect(mk().verifyWebhook({ ...good(), 'x-vobiz-signature': 'x' }, form, URL_, ctx)).toBe(false);
    expect(mk().verifyWebhook(good(), form, URL_, ctx)).toBe(true);
  });
});
