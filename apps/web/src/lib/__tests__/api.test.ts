import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IncidentSync } from '../api';
import { INCIDENT, defaultServer, installBrowser, postedEvents, uninstallBrowser, type Browser } from './fakes';

describe('IncidentSync (offline queue)', () => {
  let b: Browser;
  beforeEach(() => {
    vi.useFakeTimers();
    b = installBrowser();
  });
  afterEach(() => {
    vi.useRealTimers();
    uninstallBrowser();
  });

  it('creates the incident on start and flushes queued events in order', async () => {
    const s = new IncidentSync('practice', 'en');
    s.push({ kind: 'phase', phase: 'LISTEN' });
    s.push({ kind: 'record', record: 'started' });
    const handle = await s.start();
    expect(handle).toEqual(INCIDENT);
    expect(s.online).toBe(true);
    expect(postedEvents(b.fetch).map((e) => e.kind)).toEqual(['phase', 'record']);
    const post = b.fetch.calls.find((c) => c.url.endsWith('/events'));
    expect((post?.init?.headers as Record<string, string>)['x-incident-token']).toBe('tok1');
    s.dispose();
  });

  it('goes offline when the server is unreachable, keeps events, and syncs them once it is back', async () => {
    b.fetch.setHandler(() => 'fail');
    const s = new IncidentSync('practice', 'en');
    const changes: boolean[] = [];
    s.onChange(() => changes.push(s.online));
    s.push({ kind: 'record', record: 'started' });
    expect(await s.start()).toBeNull();
    expect(s.online).toBe(false);
    expect(changes).toEqual([false]);

    s.push({ kind: 'phase', phase: 'CPR' }); // pushed while offline: queued, never lost
    b.fetch.setHandler(defaultServer());
    await vi.advanceTimersByTimeAsync(2100); // first backoff: 2 s
    expect(s.handle).toEqual(INCIDENT);
    expect(s.online).toBe(true);
    expect(postedEvents(b.fetch).map((e) => e.kind)).toEqual(['record', 'phase']);
    expect(changes.at(-1)).toBe(true);
    s.dispose();
  });

  it('retries a failed batch with the same cids so the server can de-duplicate', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    b.fetch.setHandler((url) => (url.endsWith('/events') ? { status: 503 } : { json: {} }));
    s.push({ kind: 'record', record: 'a' });
    await vi.advanceTimersByTimeAsync(200);
    expect(s.online).toBe(false);
    b.fetch.setHandler(defaultServer());
    await vi.advanceTimersByTimeAsync(2100);
    const batches = b.fetch.calls.filter((c) => c.url.endsWith('/events') && (c.body as { events: unknown[] }).events.length);
    const cids = batches.map((c) => (c.body as { events: { cid: string }[] }).events[0]?.cid);
    expect(cids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(cids).size).toBe(1);
    expect(s.online).toBe(true);
    s.dispose();
  });

  it('drops a batch the server rejects as unusable (400) instead of retrying forever', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    b.fetch.setHandler((url) => (url.endsWith('/events') ? { status: 400 } : { json: {} }));
    s.push({ kind: 'record', record: 'bad' });
    await vi.advanceTimersByTimeAsync(200);
    const n = b.fetch.calls.length;
    await vi.advanceTimersByTimeAsync(60_000 - 15_000); // heartbeat only fires with an empty queue
    expect(b.fetch.calls.filter((c) => (c.body as { events?: unknown[] })?.events?.length).length).toBe(1);
    expect(b.fetch.calls.length).toBeGreaterThanOrEqual(n);
    s.dispose();
  });

  it('sends in batches of at most 50', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    for (let i = 0; i < 120; i++) s.push({ kind: 'record', record: String(i) });
    await vi.advanceTimersByTimeAsync(200);
    const sizes = b.fetch.calls.filter((c) => c.url.endsWith('/events')).map((c) => (c.body as { events: unknown[] }).events.length);
    expect(sizes.filter(Boolean)).toEqual([50, 50, 20]);
    s.dispose();
  });

  it('the browser online event brings the queue back out; offline marks it down', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    b.window.dispatchEvent(new Event('offline'));
    expect(s.online).toBe(false);
    s.push({ kind: 'record', record: 'x' });
    b.window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(200); // a push already scheduled a flush at 150 ms; kick does not add a second
    expect(postedEvents(b.fetch).map((e) => e.kind)).toContain('record');
    expect(s.online).toBe(true);
    s.dispose();
  });

  it('the heartbeat flips online off when the server cannot be reached and on again when it can', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    b.fetch.setHandler(() => 'fail');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(s.online).toBe(false);
    b.fetch.setHandler(defaultServer());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(s.online).toBe(true);
    s.dispose();
  });

  it('a 4xx on the heartbeat is the server talking, so the network counts as fine', async () => {
    const s = new IncidentSync('practice', 'en');
    await s.start();
    b.fetch.setHandler(() => ({ status: 429 }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(s.online).toBe(true);
    s.dispose();
  });

  it('gives up a hung request after 8 s', async () => {
    b.fetch.setHandler(() => 'hang');
    const s = new IncidentSync('practice', 'en');
    const started = s.start();
    await vi.advanceTimersByTimeAsync(8000);
    expect(await started).toBeNull();
    expect(s.online).toBe(false);
    s.dispose();
  });
});
