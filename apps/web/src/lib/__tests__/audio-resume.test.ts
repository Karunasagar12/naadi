import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAudio, installBrowser, uninstallBrowser, type Browser } from './fakes';
import { AudioResume } from '../audio-resume';

describe('AudioResume', () => {
  let b: Browser;
  let audio: FakeAudio;
  let r: AudioResume;
  beforeEach(() => {
    b = installBrowser();
    audio = new FakeAudio();
    r = new AudioResume(audio.asEngine());
    r.start();
  });
  afterEach(() => {
    r.stop();
    uninstallBrowser();
  });

  const hide = () => {
    b.document.visibilityState = 'hidden';
    b.document.dispatchEvent(new Event('visibilitychange'));
  };
  const show = async () => {
    b.document.visibilityState = 'visible';
    b.document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    await Promise.resolve();
  };

  it('tries to resume when the page becomes visible, and shows nothing if that works', async () => {
    hide();
    audio.ctx.state = 'suspended';
    await show();
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
    expect(r.needsTap).toBe(false);
  });

  it('does not touch the audio while hidden', () => {
    audio.ctx.state = 'suspended';
    hide();
    expect(audio.ctx.resume).not.toHaveBeenCalled();
  });

  it('also tries on pageshow', async () => {
    audio.ctx.state = 'suspended';
    b.window.dispatchEvent(new Event('pageshow'));
    await Promise.resolve();
    await Promise.resolve();
    expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
  });

  it('asks for a tap when the context is still not running after resume', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'interrupted';
    const seen = vi.fn();
    r.subscribe(seen);
    hide();
    await show();
    expect(r.needsTap).toBe(true);
    expect(seen).toHaveBeenCalled();
  });

  it('a tap resumes the audio and clears the overlay', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    await show();
    expect(r.needsTap).toBe(true);
    audio.resumeBlocked = false;
    await r.tap();
    expect(audio.unlock).toHaveBeenCalled();
    expect(audio.ctx.state).toBe('running');
    expect(r.needsTap).toBe(false);
  });

  it('a tap that still does not resume keeps the overlay up', async () => {
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    await show();
    await r.tap();
    expect(r.needsTap).toBe(true);
  });

  it('never starts, stops or cancels anything: the beat keeps running from its own clock', async () => {
    audio.beating = true;
    audio.resumeBlocked = true;
    audio.ctx.state = 'suspended';
    hide();
    await show();
    audio.resumeBlocked = false;
    await r.tap();
    expect(audio.startBeat).not.toHaveBeenCalled();
    expect(audio.stopBeat).not.toHaveBeenCalled();
    expect(audio.cancelSpeech).not.toHaveBeenCalled();
    expect(audio.beating).toBe(true);
  });

  it('stop() removes the listeners', async () => {
    r.stop();
    audio.ctx.state = 'suspended';
    await show();
    expect(audio.ctx.resume).not.toHaveBeenCalled();
  });
});
