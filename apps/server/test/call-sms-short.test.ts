import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPERATOR_LINES } from '../src/call/operator-lines.js';
import { Operator } from '../src/call/operator.js';
import { CODE_RE, ShortLinks } from '../src/call/shortlinks.js';
import { fakeSms, realSms } from '../src/call/twilio.js';

/** GSM 03.38 basic and extension tables: the only characters a one-segment text may use. */
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€';
const TRIAL_PREFIX = 'Sent from your Twilio trial account - ';
const gsmUnits = (t: string): number | null => {
  let n = 0;
  for (const c of t) {
    if (GSM_BASIC.includes(c)) n += 1;
    else if (GSM_EXT.includes(c)) n += 2;
    else return null;
  }
  return n;
};

describe('every text the phone line can send is one GSM-7 segment, with the trial prefix and the longest link', () => {
  // A 62-character host; the budget leaves room for hosts up to about 70 characters.
  const HOSTS = ['naadiserver-production.up.railway.app', `${'a'.repeat(50)}.example.com`];
  for (const host of HOSTS) {
    for (const lang of ['en', 'hi'] as const) {
      for (const kind of ['sms', 'dropped'] as const) {
        it(`${kind} in ${lang} on ${host.length}-character host`, async () => {
          const sms = fakeSms();
          const sl = new ShortLinks();
          const op = new Operator({ publicUrl: `https://${host}/`, sms, phone: () => '+919876501234', incidentId: 'inc', incidentToken: 'tok', linkTimeoutMs: 1, shortCode: (l) => sl.make({ incidentId: 'inc', token: 'tok', lang: l }) });
          await (kind === 'sms' ? op.sendLink(lang) : op.sendDropped(lang));
          const body = sms.sent[0]!.body;
          const units = gsmUnits(TRIAL_PREFIX + body);
          expect(units, `characters outside GSM-7 in: ${body}`).not.toBeNull();
          expect(units!).toBeLessThanOrEqual(150);
          expect(body).not.toContain('?');
          expect(body).not.toContain('#');
          expect(body).toMatch(/ https:\/\/[^ ]+\/c\/[A-Za-z0-9]{8}$/); // the link goes last
        });
      }
    }
  }
  it('the lines themselves are GSM-7', () => {
    for (const l of ['en', 'hi'] as const) for (const t of [OPERATOR_LINES[l].sms, OPERATOR_LINES[l].dropped]) expect(gsmUnits(t)).not.toBeNull();
  });
});

describe('ShortLinks', () => {
  it('makes 8-character alphanumeric codes, all different, and finds them again', () => {
    const sl = new ShortLinks();
    const codes = new Set<string>();
    for (let i = 0; i < 2000; i++) codes.add(sl.make({ incidentId: `i${i}`, token: 't', lang: 'en' }));
    expect(codes.size).toBe(2000);
    for (const c of codes) expect(c).toMatch(CODE_RE);
    const c = sl.make({ incidentId: 'x', token: 'y', lang: 'hi' });
    expect(sl.get(c)).toEqual({ incidentId: 'x', token: 'y', lang: 'hi' });
    expect(sl.get('nope')).toBeUndefined();
    expect(sl.get('../../..')).toBeUndefined();
  });
  it('is bounded: the oldest goes first', () => {
    const sl = new ShortLinks(3);
    const a = sl.make({ incidentId: 'a', token: 't', lang: 'en' });
    for (const i of ['b', 'c', 'd']) sl.make({ incidentId: i, token: 't', lang: 'en' });
    expect(sl.get(a)).toBeUndefined();
  });
});

describe('realSms reports only status, error code and segments', () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  const mk = () => realSms({ accountSid: 'ACx', apiKeySid: 'SKx', apiKeySecret: 'secret', from: '+15550001111' });
  it('a queued message', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'queued', num_segments: '1', error_code: null, to: '+919876501234', body: 'SECRET BODY' }), { status: 201 })) as any;
    const r = await mk().send('+919876501234', 'hi');
    expect(r).toEqual({ ok: true, status: 'queued', segments: 1 });
    expect(JSON.stringify(r)).not.toMatch(/9198|SECRET/);
  });
  it('a refusal carries only the numeric code', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ code: 21608, message: 'The number +919876501234 is unverified', status: 400 }), { status: 400 })) as any;
    const r = await mk().send('+919876501234', 'hi');
    expect(r).toEqual({ ok: false, code: 21608 });
  });
});

describe('the operator logs the text result without the number or the text', () => {
  it('link_sms_requested then link_sms_result with status, error code and segments', async () => {
    const events: string[] = [];
    const sms = { send: async () => ({ ok: true, status: 'queued', segments: 1 }) };
    const op = new Operator({ publicUrl: 'https://h.test', sms, phone: () => '+919876501234', incidentId: 'i', incidentToken: 't', linkTimeoutMs: 1, event: (n, f) => events.push(`${n} ${JSON.stringify(f ?? {})}`) });
    await op.sendLink('en');
    expect(events).toEqual(['link_sms_requested {}', 'link_sms_result {"ok":1,"status":"queued","num_segments":1}']);
    expect(events.join()).not.toMatch(/9198/);
  });
});

describe('the request log never carries the short code or the stream key', () => {
  it('redactUrl', async () => {
    const { redactUrl } = await import('../src/app.js');
    expect(redactUrl('/c/AbCd1234')).toBe('/c/[code]');
    expect(redactUrl('/c/AbCd1234?x=1')).toBe('/c/[code]?x=1');
    expect(redactUrl('/api/call/stream?c=inc123&k=SECRETKEY_abc')).toBe('/api/call/stream?c=[redacted]&k=[redacted]');
    expect(redactUrl('/api/health')).toBe('/api/health');
  });

  it('the serialized "incoming request" line has neither', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const { Store } = await import('../src/store.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'naadi-log-'));
    const lines: string[] = [];
    const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: 'https://naadi.test' });
    const app = await buildApp({ config, store: new Store(dir, config.retentionMs), synth: null, logger: { level: 'info', stream: { write: (s: string) => void lines.push(s) } } });
    try {
      await app.inject({ method: 'GET', url: '/c/ZzYyXxWw' });
      await app.inject({ method: 'GET', url: '/api/call/stream?c=incSECRET1&k=STREAMKEY99' });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
    const all = lines.join('\n');
    expect(all).toContain('/c/[code]');
    expect(all).not.toContain('ZzYyXxWw');
    expect(all).not.toContain('STREAMKEY99');
    expect(all).not.toContain('incSECRET1');
  });
});

describe('short-link codes survive a restart', () => {
  it('written beside the incidents, read back by a new ShortLinks, private file, dropped when the incident is gone', async () => {
    const { mkdtempSync, rmSync, statSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'naadi-sl-'));
    const file = path.join(dir, 'shortlinks.json');
    try {
      const a = new ShortLinks(100, file);
      const c1 = a.make({ incidentId: 'inc1', token: 'tok1', lang: 'en' });
      const c2 = a.make({ incidentId: 'gone', token: 'tok2', lang: 'hi' });
      a.flush();
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const b = new ShortLinks(100, file, (id) => id !== 'gone');
      expect(b.get(c1)).toEqual({ incidentId: 'inc1', token: 'tok1', lang: 'en' });
      expect(b.get(c2)).toBeUndefined();
      const c = new ShortLinks(100, file);
      expect(c.get(c2)).toEqual({ incidentId: 'gone', token: 'tok2', lang: 'hi' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a debounced write happens by itself within a moment; a corrupt or missing file is an empty one', async () => {
    const { mkdtempSync, rmSync, writeFileSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'naadi-sl-'));
    const file = path.join(dir, 'shortlinks.json');
    try {
      const a = new ShortLinks(100, file);
      a.make({ incidentId: 'i', token: 't', lang: 'en' });
      await new Promise((r) => setTimeout(r, 250));
      expect(existsSync(file)).toBe(true);
      writeFileSync(file, '{ not json');
      expect(new ShortLinks(100, file).get('AAAAAAAA')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
