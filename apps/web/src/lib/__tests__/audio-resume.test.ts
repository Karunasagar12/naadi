import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAudio, installBrowser, uninstallBrowser, type Browser } from './fakes';
import { AudioResume } from '../audio-resume';

describe('AudioResume', () => {
  let b: Browser;
  let audio: FakeAudio;
  let r: AudioResume;
  beforeEach(() => {
    vi.useFakeTimers();
    b = installBrowser();
    audio = new FakeAudio();
    r = new AudioResume(audio.asEngine());
    r.start();
  });
  afterEach(() => {
    r.stop();
    vi.useRealTimers();
    uninstallBrowser();
  });

  const hide = () => {
    b.document.visibilityState = 'hidden';
    b.document.dispatchEvent(new Event('visibilitychange'));
  };
  const show = async () => {
    b.document.visibilityState = 'visible';
    b.document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1100);
  };

  it('tries to resume when the page becomes visible, and shows nothing if that works', async () => {
    hide();
    audio.ctx.state = 'suspended';
    await show();
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
    expect(r.mode).toBe('none');
  });

  it('does not touch the audio while hidden', () => {
    audio.ctx.state = 'suspended';
    hide();
    expect(audio.ctx.resume).not.toHaveBeenCalled();
  });

  it('also tries on pageshow', async () => {
    audio.ctx.state = 'suspended';
    b.window.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(0);
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
  });

  it('shows the full-screen overlay when the context is still not running after resume', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    const seen = vi.fn();
    r.subscribe(seen);
    hide();
    await show();
    expect(r.mode).toBe('overlay');
    expect(seen).toHaveBeenCalled();
  });

  it('shows the overlay when resume() never settles (iOS), after about a second', async () => {
    audio.ctx.state = 'suspended';
    audio.ctx.resume.mockImplementation(() => new Promise<void>(() => undefined));
    b.document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(900);
    expect(r.mode).toBe('none');
    await vi.advanceTimersByTimeAsync(200);
    expect(r.mode).toBe('overlay');
  });

  it('shows the overlay and warns with the reason when resume() rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    audio.ctx.state = 'suspended';
    audio.ctx.resume.mockImplementation(() => Promise.reject(new Error('not allowed')));
    await show();
    expect(r.mode).toBe('overlay');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not resume'), 'not allowed');
    warn.mockRestore();
  });

  it('a tap that works closes the overlay and resumes the audio', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    await show();
    expect(r.mode).toBe('overlay');
    audio.resumeBlocked = false;
    await r.tap();
    expect(audio.ctx.state).toBe('running');
    expect(r.mode).toBe('none');
  });

  it('a tap ALWAYS closes the full-screen overlay, even when resume is refused: a small banner stays', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    await show();
    expect(r.mode).toBe('overlay');
    const p = r.tap();
    expect(r.mode).toBe('banner'); // closed at once, not after the resume attempt
    await vi.advanceTimersByTimeAsync(1100);
    await p;
    expect(r.mode).toBe('banner');
  });

  it('a tap whose resume never settles still closes the overlay', async () => {
    audio.ctx.state = 'interrupted';
    audio.ctx.resume.mockImplementation(() => new Promise<void>(() => undefined));
    await show();
    void r.tap();
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.mode).toBe('banner');
  });

  it('the banner can be tapped to retry, and clears when sound returns', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    await show();
    await r.tap();
    audio.resumeBlocked = false;
    await r.tap();
    expect(r.mode).toBe('none');
  });

  it('coming back again with sound still off does not put the full-screen overlay back over a banner', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    await show();
    await r.tap();
    hide();
    await show();
    expect(r.mode).toBe('banner');
  });

  it('clears the overlay or banner when the context runs again on its own (statechange)', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    await show();
    expect(r.mode).toBe('overlay');
    audio.setCtxState('running'); // the phone call ended
    expect(r.mode).toBe('none');
  });

  it('only calls unlock/resume on the audio: no beat, speech or other engine call', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    hide();
    await show();
    audio.resumeBlocked = false;
    await r.tap();
    const engineCalls = Object.entries(audio)
      .filter(([k, v]) => k !== 'unlock' && vi.isMockFunction(v))
      .filter(([, v]) => (v as ReturnType<typeof vi.fn>).mock.calls.length > 0)
      .map(([k]) => k);
    expect(engineCalls).toEqual([]);
    expect(audio.ctx.resume).toHaveBeenCalled();
  });

  it('stop() removes the pageshow listener', () => {
    r.stop();
    audio.ctx.state = 'suspended';
    b.window.dispatchEvent(new Event('pageshow'));
    expect(audio.ctx.resume).not.toHaveBeenCalled();
  });

  it('nothing changes after stop(), even for an attempt already in flight', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    const seen = vi.fn();
    r.subscribe(seen);
    b.document.dispatchEvent(new Event('visibilitychange')); // attempt starts...
    r.stop(); // ...then the coach goes away
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.mode).toBe('none');
    expect(seen).not.toHaveBeenCalled();
  });

  it('a resume that succeeds after the 1 s timeout clears the overlay through statechange', async () => {
    let finish: () => void = () => undefined;
    audio.ctx.state = 'suspended';
    audio.ctx.resume.mockImplementation(
      () =>
        new Promise<void>((res) => {
          finish = () => {
            audio.setCtxState('running');
            res();
          };
        }),
    );
    await show();
    expect(r.mode).toBe('overlay'); // timed out, still off
    finish(); // iOS finally resumes
    expect(r.mode).toBe('none');
  });

  it('shows the prompt when the context is interrupted while the page stays visible (call banner, Siri)', async () => {
    audio.resumeBlocked = true;
    audio.setCtxState('interrupted'); // no visibilitychange, no pageshow
    await vi.advanceTimersByTimeAsync(1100);
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
    expect(r.mode).toBe('overlay');
  });

  it('a state change off running that resume can fix shows nothing', async () => {
    audio.setCtxState('suspended');
    await vi.advanceTimersByTimeAsync(1100);
    expect(audio.ctx.state).toBe('running');
    expect(r.mode).toBe('none');
  });

  it('our own failed attempt does not loop on its statechange events', async () => {
    audio.resumeBlocked = true;
    audio.ctx.resume.mockImplementation(() => {
      audio.setCtxState('interrupted'); // refuses, but still reports a change
      return Promise.resolve();
    });
    audio.setCtxState('suspended');
    await vi.advanceTimersByTimeAsync(3000);
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
  });

  it('an attempt from before stop() cannot act on the restarted instance (StrictMode)', async () => {
    audio.ctx.state = 'suspended';
    audio.ctx.resume.mockImplementation(() => new Promise<void>(() => undefined));
    const seen = vi.fn();
    r.subscribe(seen);
    b.document.dispatchEvent(new Event('visibilitychange')); // attempt with a pending 1 s timer
    r.stop();
    r.start(); // restarted at once
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.mode).toBe('none');
    expect(seen).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0); // the old timer was cleared
  });

  it('stop() removes every listener', async () => {
    r.stop();
    audio.ctx.state = 'suspended';
    await show();
    expect(audio.ctx.resume).not.toHaveBeenCalled();
    expect(audio.ctx.removeEventListener).toHaveBeenCalledWith('statechange', expect.any(Function));
    audio.setCtxState('running');
  });
});
