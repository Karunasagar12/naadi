import { periodMs, DEFAULT_BPM } from '@naadi/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CountSpeaker, createClipWiring } from '../coach2-wiring';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createClipWiring: the clip player and the server mute share ONE owner of audioEl.muted', () => {
  function build() {
    const el = { muted: false };
    const audio = { onended: null as null | (() => void), onerror: null as null | (() => void), play: vi.fn(async () => undefined), pause: vi.fn(), duration: 1 };
    const outbox = { clipEnded: vi.fn(), played: vi.fn() };
    const w = createClipWiring({
      audioEl: el,
      outbox,
      onBlocked: vi.fn(),
      fetch: async () => ({ ok: true, blob: async () => new Blob(['x']) }) as Response,
      createAudio: () => audio,
      objectUrl: { create: () => 'blob:1', revoke: () => undefined },
      speak: vi.fn(),
    });
    return { el, audio, outbox, w };
  }
  it('a clip ending inside a server mute window leaves the voice muted (fails if muteLive wrote muted directly)', async () => {
    const { el, audio, w } = build();
    w.muter.muteFor(2500);
    await w.clips.play({ line: 'KEEP_GOING', lang: 'en' });
    expect(el.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    audio.onended?.();
    expect(el.muted).toBe(true); // 1.5 s of the window still to run
    await vi.advanceTimersByTimeAsync(1600);
    expect(el.muted).toBe(false);
  });
  it('a server mute ending while the clip still plays leaves the voice muted', async () => {
    const { el, w } = build();
    await w.clips.play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 1 });
    w.muter.muteFor(500);
    await vi.advanceTimersByTimeAsync(900);
    expect(el.muted).toBe(true);
  });
  it('clip results go through the outbox', async () => {
    const { audio, outbox, w } = build();
    await w.clips.play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 7 });
    audio.onended?.();
    expect(outbox.clipEnded).toHaveBeenCalledWith('CONFIRM_BREATHING');
    expect(outbox.played).toHaveBeenCalledWith(7);
  });
});

describe('CountSpeaker (the count loop never speaks more than the newest word)', () => {
  const mk = (busy = false) => {
    const speak = vi.fn();
    const s = new CountSpeaker({ speak, busy: () => busy, volume: () => 1, canSpeak: () => true });
    return { s, speak };
  };
  it('speaks each beat as it falls due', () => {
    const { s, speak } = mk();
    s.tick(0);
    s.tick(560);
    expect(speak.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });
  it('after a long pause with 40 beats missed, speaks at most the one newest word (or none if stale)', () => {
    const { s, speak } = mk();
    s.tick(0);
    speak.mockClear();
    s.tick(30_050); // a whole burst of beats missed; the next burst's first beat fell due 50 ms ago
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]![0]).toBe(1);
    speak.mockClear();
    s.tick(60_300); // a burst missed again; the newest due beat is 300 ms old: nothing is spoken
    expect(speak).not.toHaveBeenCalled();
  });
  it('does not speak while the speech engine is busy, or when the phone has no voice', () => {
    const a = mk(true);
    a.s.tick(0);
    expect(a.speak).not.toHaveBeenCalled();
    const speak = vi.fn();
    new CountSpeaker({ speak, busy: () => false, volume: () => 1, canSpeak: () => false }).tick(0);
    expect(speak).not.toHaveBeenCalled();
  });
});

describe('one voice at a time: the spoken count ducks to silent and comes back on the beat', () => {
  it('while ducked no word is spoken; after it the next beat is spoken with the number the clock says (never "one" again)', () => {
    const spoken: number[] = [];
    let vol = 1;
    const s = new CountSpeaker({ speak: (b) => void spoken.push(b), busy: () => false, volume: () => vol, canSpeak: () => true, continuous: true });
    const P = periodMs(DEFAULT_BPM);
    s.tick(10 * P + 5); // beat index 10 -> 3
    vol = 0; // an agent voice or a clip begins
    for (let k = 11; k <= 14; k++) s.tick(k * P + 5);
    expect(spoken).toEqual([3]);
    vol = 1; // the speech ends
    s.tick(15 * P + 5); // index 15 -> 4
    s.tick(16 * P + 5); // index 16 -> 1, on the clock's own beat
    expect(spoken).toEqual([3, 4, 1]);
  });
});
