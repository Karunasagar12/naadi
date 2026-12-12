import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { parseSttMessage } from '../src/sarvam.js';
import { Store, reportTokenOf } from '../src/store.js';

let dir: string;
let app: FastifyInstance;
let store: Store;
const translated: string[] = [];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-'));
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', CONSOLE_PIN: '4321', COOKIE_SECRET: 'x'.repeat(32) });
  store = new Store(dir, config.retentionMs);
  app = await buildApp({
    config,
    store,
    translate: async (t) => {
      translated.push(t);
      return `EN(${t})`;
    },
  });
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  translated.length = 0;
});

async function create(lang: string | null = 'ta') {
  const res = await app.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'live', lang } });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; token: string; reportUrl: string };
}
async function login() {
  const res = await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: '4321' } });
  expect(res.statusCode).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0]!;
}
const tick = () => new Promise((r) => setTimeout(r, 10));

describe('incidents API', () => {
  it('creates an incident with an unguessable token and a report link', async () => {
    const inc = await create();
    expect(inc.id.length).toBeGreaterThanOrEqual(8);
    expect(inc.token.length).toBeGreaterThanOrEqual(32);
    // The link the crew gets reads the report; it is not the key that writes to it.
    expect(inc.reportUrl).toMatch(new RegExp(`/r/${reportTokenOf(inc)}$`));
    expect(inc.reportUrl).not.toContain(inc.token);
  });

  it('rejects events without the right token', async () => {
    const inc = await create();
    const ev = { events: [{ cid: '1', at: 1, kind: 'phase', phase: 'CPR' }] };
    expect((await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: ev })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: ev, headers: { 'x-incident-token': 'nope' } })).statusCode,
    ).toBe(404);
  });

  it('stores events once, even when the phone retries', async () => {
    const inc = await create();
    const payload = {
      events: [
        { cid: '1', at: 1000, kind: 'phase', phase: 'CPR' },
        { cid: '2', at: 1001, kind: 'record', record: 'cpr_started' },
        { cid: '3', at: 1002, kind: 'location', lat: 13.08, lng: 80.27, accuracy: 12 },
      ],
    };
    const headers = { 'x-incident-token': inc.token };
    const a = await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload, headers });
    const b = await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload, headers });
    expect(a.json()).toEqual({ stored: 3, skipped: 0, received: 3 });
    expect(b.json()).toEqual({ stored: 0, skipped: 0, received: 3 });
    expect(store.get(inc.id)!.events).toHaveLength(3);
    expect(store.get(inc.id)!.phase).toBe('CPR');
  });

  it('validates event shapes', async () => {
    const inc = await create();
    const bad = { events: [{ cid: '1', at: 1, kind: 'location', lat: 400, lng: 0, accuracy: null }] };
    const res = await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: bad, headers: { 'x-incident-token': inc.token } });
    expect(res.json()).toEqual({ stored: 0, skipped: 1, received: 1 });
    const forged = { events: [{ cid: '1', at: 1, kind: 'translation', ref: 1, en: 'x' }] };
    expect(
      (await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: forged, headers: { 'x-incident-token': inc.token } })).json(),
    ).toMatchObject({ stored: 0, skipped: 1 });
    expect(store.get(inc.id)!.events).toHaveLength(0);
    // One bad event never costs the good ones next to it.
    const mixed = { events: [{ cid: '2', at: 2, kind: 'phase', phase: 'CPR' }, { cid: '3', at: 3, kind: 'nonsense' }, { cid: '4', at: 4, kind: 'record', record: 'cpr_started' }] };
    const m = await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: mixed, headers: { 'x-incident-token': inc.token } });
    expect(m.json()).toEqual({ stored: 2, skipped: 1, received: 3 });
    expect((await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, payload: { events: 'x' }, headers: { 'x-incident-token': inc.token } })).statusCode).toBe(400);
  });

  it('gives button taps an English label for the console without calling translation', async () => {
    const inc = await create('ta');
    await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: '1', at: 5, kind: 'utterance', text: 'இல்லை', lang: 'ta', source: 'button', intent: 'NO' }] },
    });
    await tick();
    const evs = store.get(inc.id)!.events;
    expect(evs.find((e) => e.kind === 'translation')).toMatchObject({ ref: 1, en: 'No' });
    expect(translated).toHaveLength(0);
  });
});

describe('paramedic report', () => {
  it('shows the timeline but never the location', async () => {
    const inc = await create();
    await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: '1', at: 1, kind: 'location', lat: 13, lng: 80, accuracy: 5 }, { cid: '2', at: 2, kind: 'record', record: 'cpr_started' }] },
    });
    const res = await app.inject({ url: `/api/report/${reportTokenOf(inc)}` });
    expect(res.statusCode).toBe(200);
    // The write token does not open the report: the two keys are separate.
    expect((await app.inject({ url: `/api/report/${inc.token}` })).statusCode).toBe(404);
    const body = res.body;
    expect(body).not.toContain('"lat"');
    expect(body).not.toContain(inc.token);
    expect(res.json().events).toHaveLength(1);
    expect((await app.inject({ url: '/api/report/wrong' })).statusCode).toBe(404);
  });

  it('keeps the family-language handover beside the English one on the report', async () => {
    const inc = await create();
    const family = { lang: 'ta', lines: ['9:30 PM: கைகளால் சிபிஆர் வழிகாட்டல் தொடங்கியது.'] };
    const res = await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: 'h', at: 3, kind: 'handover', lines: ['Hands-only CPR guidance started at 9:30 PM.'], family }] },
    });
    expect(res.statusCode).toBe(200);
    const ev = (await app.inject({ url: `/api/report/${reportTokenOf(inc)}` })).json().events[0];
    expect(ev.family).toEqual(family);
  });

  it('serves a QR code for the report', async () => {
    const inc = await create();
    const res = await app.inject({ url: `/api/report/${reportTokenOf(inc)}/qr.svg` });
    expect(res.headers['content-type']).toContain('image/svg+xml');
    expect(res.body).toContain('<svg');
  });
});

describe('108 console', () => {
  it('needs the PIN', async () => {
    expect((await app.inject({ url: '/api/console/incidents' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: '0000' } })).statusCode).toBe(401);
    const cookie = await login();
    expect(cookie).toMatch(/^naadi_console=/);
    const list = await app.inject({ url: '/api/console/incidents', headers: { cookie } });
    expect(list.statusCode).toBe(200);
  });

  it('sets a strict, http-only cookie', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: '4321' } });
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
  });

  it('sees location and the live transcript, but not the token', async () => {
    const inc = await create();
    await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: '1', at: 1, kind: 'location', lat: 13, lng: 80, accuracy: 5 }] },
    });
    const cookie = await login();
    const list = (await app.inject({ url: '/api/console/incidents', headers: { cookie } })).json();
    expect(list.incidents[0]).toMatchObject({ id: inc.id, location: { lat: 13, lng: 80 } });
    const one = await app.inject({ url: `/api/console/incidents/${inc.id}`, headers: { cookie } });
    expect(one.body).not.toContain(inc.token);
  });

  it('takes an empty batch as a heartbeat that the console can see', async () => {
    const inc = await create();
    const before = Date.now();
    const res = await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [] },
    });
    expect(res.json()).toEqual({ stored: 0, skipped: 0, received: 0 });
    const cookie = await login();
    const list = (await app.inject({ url: '/api/console/incidents', headers: { cookie } })).json();
    expect(list.incidents[0].seenAt).toBeGreaterThanOrEqual(before);
    const detail = (await app.inject({ url: `/api/console/incidents/${inc.id}`, headers: { cookie } })).json();
    expect(detail.events).toHaveLength(0);
  });

  it('rate-limits PIN guesses', async () => {
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: 'x' } })).statusCode;
    expect(last).toBe(429);
  });

  it('rate-limits PIN guesses behind a proxy, even with a made-up X-Forwarded-For each time', async () => {
    let last = 0;
    for (let i = 0; i < 20; i++)
      last = (
        await app.inject({
          method: 'POST',
          url: '/api/console/login',
          payload: { pin: 'x' },
          headers: { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.7, 10.0.0.3` },
        })
      ).statusCode;
    expect(last).toBe(429);
    // Someone else, behind the same proxy, can still try.
    const other = await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: 'x' }, headers: { 'x-forwarded-for': '203.0.113.8, 10.0.0.3' } });
    expect(other.statusCode).toBe(401);
  });
});

describe('store', () => {
  it('survives a restart and purges old incidents', async () => {
    const inc = await create();
    await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: '1', at: 1, kind: 'phase', phase: 'CPR' }] },
    });
    const again = new Store(dir, 24 * 3600_000);
    expect(again.get(inc.id)?.phase).toBe('CPR');
    expect(again.byReportToken(reportTokenOf(inc))?.id).toBe(inc.id);
    const later = new Store(dir, 24 * 3600_000, () => Date.now() + 25 * 3600_000);
    expect(later.get(inc.id)).toBeUndefined();
    expect(readFileSync(path.join(dir, 'incidents.jsonl'), 'utf8')).toBe('');
  });

  it('ignores a torn last line', async () => {
    await create();
    const f = path.join(dir, 'incidents.jsonl');
    const { appendFileSync } = await import('node:fs');
    appendFileSync(f, '{"op":"event","id":"x","ev');
    expect(() => new Store(dir, 3600_000)).not.toThrow();
  });
});

describe('security headers', () => {
  it('sends a strict CSP and no-referrer', async () => {
    const res = await app.inject({ url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });
  it('reports voice as off without keys, and never hints at the PIN', async () => {
    const cfg = (await app.inject({ url: '/api/config' })).json();
    expect(cfg).toMatchObject({ stt: false, tts: false });
    expect(JSON.stringify(cfg)).not.toMatch(/pin/i);
  });
  it('tells the web how long a simulated minute is', async () => {
    const cfg = (await app.inject({ url: '/api/config' })).json();
    expect(cfg.netMinuteMs).toBe(loadConfig({}).netMinuteMs);
  });
});

describe('speech to text messages', () => {
  it('reads the documented final transcript', () => {
    expect(parseSttMessage(JSON.stringify({ event: 'transcript.final', text: 'மூச்சு இல்ல', language: 'ta-IN', language_confidence: 0.92 }))).toEqual({
      kind: 'final',
      text: 'மூச்சு இல்ல',
      bcp47: 'ta-IN',
      confidence: 0.92,
    });
  });
  it('reads the older data-wrapped shape', () => {
    expect(parseSttMessage(JSON.stringify({ type: 'data', data: { transcript: 'haan', language_code: 'hi-IN' } }))).toMatchObject({ kind: 'final', text: 'haan', bcp47: 'hi-IN' });
  });
  it('ignores junk', () => {
    expect(parseSttMessage('not json').kind).toBe('other');
  });
});
