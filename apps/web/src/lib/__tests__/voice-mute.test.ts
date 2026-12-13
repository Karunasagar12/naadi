import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceMuter } from '../voice-mute';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('VoiceMuter: one owner of audioEl.muted', () => {
  it('muted = clip playing OR inside a mute window', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.setClip(true);
    expect(el.muted).toBe(true);
    m.setClip(false);
    expect(el.muted).toBe(false);
    m.muteFor(1000);
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(1001);
    expect(el.muted).toBe(false);
  });
  it('(a) a short clip ending inside the mute window does not unmute early', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(2500); // "you can stop" guard
    m.setClip(true); // KEEP_GOING plays
    vi.advanceTimersByTime(1500);
    m.setClip(false); // clip ends 1 s inside the window
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(900);
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(200);
    expect(el.muted).toBe(false);
  });
  it('(b) a mute window ending while a long clip still plays does not unmute', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.setClip(true);
    m.muteFor(2500);
    vi.advanceTimersByTime(3000);
    expect(el.muted).toBe(true);
    m.setClip(false);
    expect(el.muted).toBe(false);
  });
  it('overlapping mutes extend to the later end, a shorter one never shortens', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(1000);
    m.muteFor(500);
    vi.advanceTimersByTime(600);
    expect(el.muted).toBe(true);
    m.muteFor(2000);
    vi.advanceTimersByTime(1900);
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(200);
    expect(el.muted).toBe(false);
  });
  it('release ends a mute window at once, whatever time was left', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(9000);
    vi.advanceTimersByTime(500);
    expect(el.muted).toBe(true);
    m.release();
    expect(el.muted).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(el.muted).toBe(false);
  });
  it('release does not unmute a clip that is still playing; the clip ending then unmutes', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(9000);
    m.setClip(true);
    m.release();
    expect(el.muted).toBe(true);
    m.setClip(false);
    expect(el.muted).toBe(false);
  });
  it('a mute after a release works as before', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(9000);
    m.release();
    m.muteFor(1000);
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(1100);
    expect(el.muted).toBe(false);
  });
  it('dispose clears the timer', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.muteFor(1000);
    m.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('VoiceMuter.hold: the voice of a page opened from a call link', () => {
  it('a held voice is muted whatever else happens, until it is released', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.hold(true);
    expect(el.muted).toBe(true);
    m.muteFor(1000);
    vi.advanceTimersByTime(2000);
    expect(el.muted).toBe(true);
    m.setClip(true);
    m.setClip(false);
    expect(el.muted).toBe(true);
    m.hold(false);
    expect(el.muted).toBe(false);
  });
  it('releasing the hold does not cut short a mute window or a clip', () => {
    const el = { muted: false };
    const m = new VoiceMuter(el);
    m.hold(true);
    m.muteFor(2000);
    m.hold(false);
    expect(el.muted).toBe(true);
    vi.advanceTimersByTime(2100);
    expect(el.muted).toBe(false);
  });
});
