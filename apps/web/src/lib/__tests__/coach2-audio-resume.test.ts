import { describe, expect, it, vi } from 'vitest';
import { AudioResume } from '../coach2-audio-resume';

const ctxOf = (state: string, becomes = 'running') => {
  const c = { state, resume: vi.fn(async () => void (c.state = becomes)) };
  return c;
};
const el = (ok = true) => ({ play: vi.fn(async () => (ok ? undefined : Promise.reject(new Error('NotAllowed')))) });

describe('AudioResume covers the count context too', () => {
  it('a tap resumes a suspended count context as well as the element, and clears the prompt', async () => {
    const r = new AudioResume();
    const c = ctxOf('suspended');
    r.watch(c);
    r.markBlocked();
    await r.tap(el());
    expect(c.resume).toHaveBeenCalled();
    expect(r.blocked).toBe(false);
  });
  it('the prompt stays if the count context will not run', async () => {
    const r = new AudioResume();
    r.watch(ctxOf('suspended', 'suspended'));
    r.markBlocked();
    await r.tap(el());
    expect(r.blocked).toBe(true);
  });
  it('resumeContexts (on visibilitychange and pageshow) leaves a running context alone and never plays the element', async () => {
    const r = new AudioResume();
    const run = ctxOf('running');
    const sus = ctxOf('interrupted');
    r.watch(run);
    r.watch(sus);
    await r.resumeContexts();
    expect(run.resume).not.toHaveBeenCalled();
    expect(sus.resume).toHaveBeenCalled();
  });
  it('a context that throws on resume is survived', async () => {
    const r = new AudioResume();
    r.watch({ state: 'suspended', resume: async () => Promise.reject(new Error('x')) });
    await expect(r.resumeContexts()).resolves.toBeUndefined();
  });
});
