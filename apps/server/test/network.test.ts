import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { netState } from '../src/sim.js';
import { Store } from '../src/store.js';

let dir: string;
let app: FastifyInstance;
let store: Store;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-net-'));
  // One simulated minute = 20 ms, so a whole rescue plays out in well under a second.
  const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', CONSOLE_PIN: '4321', COOKIE_SECRET: 'x'.repeat(32), NET_MINUTE_MS: '20' });
  config.netMinuteMs = 20;
  store = new Store(dir, config.retentionMs);
  app = await buildApp({ config, store, synth: null });
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function login() {
  const res = await app.inject({ method: 'POST', url: '/api/console/login', payload: { pin: '4321' } });
  return String(res.headers['set-cookie']).split(';')[0]!;
}
async function create() {
  const res = await app.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'practice', lang: 'ta' } });
  return res.json() as { id: string; token: string };
}
const act = (cookie: string, id: string, action: string, responderId?: string) =>
  app.inject({ method: 'POST', url: `/api/staff/incidents/${id}/act`, headers: { cookie }, payload: { action, responderId } });

describe('rescue network', () => {
  it('needs the staff sign-in, and phones cannot post network events', async () => {
    const inc = await create();
    expect((await app.inject({ method: 'POST', url: `/api/staff/incidents/${inc.id}/act`, payload: { action: 'dispatch_ambulance' } })).statusCode).toBe(401);
    const forged = await app.inject({
      method: 'POST',
      url: `/api/incidents/${inc.id}/events`,
      headers: { 'x-incident-token': inc.token },
      payload: { events: [{ cid: 'x', at: 1, kind: 'net', ev: { net: 'ambulance', status: 'arrived' } }] },
    });
    expect(forged.json()).toMatchObject({ stored: 0, skipped: 1 });
    expect(store.get(inc.id)!.events.some((e) => e.kind === 'net')).toBe(false);
  });

  it('never simulates the network for a live session, even signed in', async () => {
    const cookie = await login();
    const res = await app.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'live', lang: 'ta' } });
    const live = res.json() as { id: string; token: string };
    expect((await act(cookie, live.id, 'dispatch_ambulance')).statusCode).toBe(403);
    const own = await app.inject({ method: 'POST', url: `/api/incidents/${live.id}/demo-act`, headers: { 'x-incident-token': live.token }, payload: { action: 'dispatch_ambulance' } });
    expect(own.statusCode).toBe(403);
  });

  it('lets the demo page drive only its own practice run, with no PIN', async () => {
    const mine = await create();
    const other = await create();
    const ok = await app.inject({ method: 'POST', url: `/api/incidents/${mine.id}/demo-act`, headers: { 'x-incident-token': mine.token }, payload: { action: 'dispatch_ambulance' } });
    expect(ok.statusCode).toBe(200);
    const cross = await app.inject({ method: 'POST', url: `/api/incidents/${other.id}/demo-act`, headers: { 'x-incident-token': mine.token }, payload: { action: 'dispatch_ambulance' } });
    expect(cross.statusCode).toBe(404);
  });

  it('shows only practice sessions to the public judges PIN', async () => {
    const d2 = mkdtempSync(path.join(tmpdir(), 'naadi-pub-'));
    const config = loadConfig({ DATA_DIR: d2, WEB_DIR: '', CONSOLE_PIN: '108108', COOKIE_SECRET: 'y'.repeat(32) });
    const st = new Store(d2, config.retentionMs);
    const pub = await buildApp({ config, store: st, synth: null });
    try {
      const live = (await pub.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'live', lang: 'ta' } })).json() as { id: string };
      const prac = (await pub.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'practice', lang: 'ta' } })).json() as { id: string };
      const li = await pub.inject({ method: 'POST', url: '/api/console/login', payload: { pin: '108108' } });
      const cookie = String(li.headers['set-cookie']).split(';')[0]!;
      const list = (await pub.inject({ url: '/api/console/incidents', headers: { cookie } })).json() as { incidents: Array<{ id: string }> };
      expect(list.incidents.map((i) => i.id)).toEqual([prac.id]);
      expect((await pub.inject({ url: `/api/console/incidents/${live.id}`, headers: { cookie } })).statusCode).toBe(404);
      // The public PIN only watches: it can't dispatch or land an ambulance in anyone's practice run.
      expect((await pub.inject({ url: '/api/console/me', headers: { cookie } })).json()).toEqual({ ok: true, viewOnly: true });
      const tamper = await pub.inject({ method: 'POST', url: `/api/staff/incidents/${prac.id}/act`, headers: { cookie }, payload: { action: 'ambulance_arrived' } });
      expect(tamper.statusCode).toBe(403);
    } finally {
      await pub.close();
      rmSync(d2, { recursive: true, force: true });
    }
  });

  it('plays a whole rescue: responders, ambulance countdown and arrival, hospital ready', async () => {
    const cookie = await login();
    const inc = await create();
    expect((await act(cookie, inc.id, 'alert_responders')).statusCode).toBe(200);
    expect((await act(cookie, inc.id, 'alert_responders')).statusCode).toBe(409);
    expect((await act(cookie, inc.id, 'dispatch_ambulance')).statusCode).toBe(200);
    expect((await act(cookie, inc.id, 'prealert_hospital')).statusCode).toBe(200);
    await sleep(20 * 12);
    const s = netState(store.get(inc.id)!);
    expect(s.responders.find((r) => r.role === 'security')?.status).toBe('declined');
    expect(s.responders.find((r) => r.role === 'nurse')?.status).toBe('arrived');
    expect(s.ambulance.status).toBe('arrived');
    expect(s.hospital.status).toBe('ready');
    expect(s.approved.sort()).toEqual(['alert_responders', 'dispatch_ambulance', 'prealert_hospital']);
    // Every write was meaningful: no duplicate arrivals left behind by the timers.
    const arrivals = store.get(inc.id)!.events.filter((e) => e.kind === 'net' && e.ev.net === 'ambulance' && e.ev.status === 'arrived');
    expect(arrivals).toHaveLength(1);
  });

  it('stops the simulation when the incident ends', async () => {
    const cookie = await login();
    const inc = await create();
    await act(cookie, inc.id, 'dispatch_ambulance');
    await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/events`, headers: { 'x-incident-token': inc.token }, payload: { events: [{ cid: 'e', at: Date.now(), kind: 'ended' }] } });
    const before = store.get(inc.id)!.events.length;
    await sleep(20 * 12);
    expect(store.get(inc.id)!.events.length).toBe(before);
  });

  it('streams network events to the family phone with its token only', async () => {
    const cookie = await login();
    const inc = await create();
    await act(cookie, inc.id, 'dispatch_ambulance');
    expect((await app.inject({ method: 'GET', url: `/api/incidents/${inc.id}/net` })).statusCode).toBe(404);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/incidents/${inc.id}/net`, { headers: { 'x-incident-token': inc.token }, signal: ctl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = '';
    const t0 = Date.now();
    while (!text.includes('event: net') && Date.now() - t0 < 2000) text += new TextDecoder().decode((await reader.read()).value);
    ctl.abort();
    expect(text).toContain('event: snapshot');
    expect(text).toContain('"status":"dispatched"');
    expect(text).toContain('event: net');
    expect(text).not.toContain('"kind":"location"');
  });

  it('takes scripted demo lines on practice sessions only, through the real matcher', async () => {
    const inc = await create();
    const said = await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/script`, headers: { 'x-incident-token': inc.token }, payload: { text: 'அப்பா மூச்சு விடல', lang: 'ta' } });
    expect(said.json()).toEqual({ intent: 'NOT_BREATHING' });
    const ev = store.get(inc.id)!.events.find((e) => e.kind === 'utterance');
    expect(ev).toMatchObject({ source: 'script', intent: 'NOT_BREATHING' });
    expect(store.get(inc.id)!.events.find((e) => e.kind === 'translation')).toMatchObject({ en: "Dad isn't breathing" });
    const live = (await app.inject({ method: 'POST', url: '/api/incidents', payload: { mode: 'live', lang: 'ta' } })).json() as { id: string; token: string };
    const refused = await app.inject({ method: 'POST', url: `/api/incidents/${live.id}/script`, headers: { 'x-incident-token': live.token }, payload: { text: 'அப்பா மூச்சு விடல', lang: 'ta' } });
    expect(refused.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/incidents/${inc.id}/script`, payload: { text: 'x', lang: 'ta' } })).statusCode).toBe(404);
  });
});
