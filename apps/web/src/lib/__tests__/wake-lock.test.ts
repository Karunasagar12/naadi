import { describe, expect, it, vi } from 'vitest';
import { WakeLockKeeper } from '../wake-lock';

function env(over: { supported?: boolean; reject?: boolean } = {}) {
  const sentinels: { released: boolean; release: () => Promise<void> }[] = [];
  const request = vi.fn(async () => {
    if (over.reject) throw new Error('denied');
    const s = { released: false, release: async () => { s.released = true; } };
    sentinels.push(s);
    return s;
  });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as 'visible' | 'hidden' });
  return { nav: over.supported === false ? {} : { wakeLock: { request } }, doc, request, sentinels };
}

describe('WakeLockKeeper', () => {
  it('requests a screen lock on start and again when the page becomes visible', async () => {
    const e = env();
    const k = new WakeLockKeeper(e.nav, e.doc);
    await k.start();
    expect(e.request).toHaveBeenCalledWith('screen');
    e.doc.visibilityState = 'hidden';
    e.doc.dispatchEvent(new Event('visibilitychange'));
    expect(e.request).toHaveBeenCalledTimes(1);
    e.doc.visibilityState = 'visible';
    e.doc.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(e.request).toHaveBeenCalledTimes(2);
  });
  it('stop releases the lock and stops listening', async () => {
    const e = env();
    const k = new WakeLockKeeper(e.nav, e.doc);
    await k.start();
    await k.stop();
    expect(e.sentinels[0]!.released).toBe(true);
    e.doc.dispatchEvent(new Event('visibilitychange'));
    expect(e.request).toHaveBeenCalledTimes(1);
  });
  it('is harmless when unsupported or denied', async () => {
    await new WakeLockKeeper(env({ supported: false }).nav, env().doc).start();
    await new WakeLockKeeper(env({ reject: true }).nav, env().doc).start();
  });
});
