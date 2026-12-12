import { describe, expect, it, vi } from 'vitest';
import { periodMs } from '@naadi/core';
import { COUNT_WORDS, ClipPlayer, countVolume, countWordsDue } from '../coach2-audio';
import { AudioResume } from '../audio-resume';
import { COUNT_OFF_MS, COUNT_ON_MS } from '../coach2-count';

const P = periodMs(110);

describe('countWordsDue (which word is spoken when)', () => {
  it('speaks one..four in order at one beat per period, starting at 0', () => {
    const due = countWordsDue(-1, 4 * P + 1, true);
    expect(due.map((d) => d.beat)).toEqual([1, 2, 3, 4, 1]);
  });
  it('returns nothing when not counting', () => {
    expect(countWordsDue(-1, 10_000, false)).toEqual([]);
  });
  it('returns each beat once: windows that touch do not repeat a beat', () => {
    const a = countWordsDue(-1, P * 1.5, true);
    const b = countWordsDue(P * 1.5, P * 3.5, true);
    expect([...a, ...b].map((d) => d.beat)).toEqual([1, 2, 3, 4]);
  });
  it('is silent during the rest and resumes at 1 on the next burst', () => {
    expect(countWordsDue(COUNT_ON_MS, COUNT_ON_MS + COUNT_OFF_MS - 1, true)).toEqual([]);
    const next = countWordsDue(COUNT_ON_MS + COUNT_OFF_MS - 1, COUNT_ON_MS + COUNT_OFF_MS + 1, true);
    expect(next.map((d) => d.beat)).toEqual([1]);
  });
  it('never schedules a beat past the end of the 20 s burst', () => {
    const due = countWordsDue(-1, COUNT_ON_MS + COUNT_OFF_MS - 1, true);
    expect(due.every((d) => d.atMs < COUNT_ON_MS)).toBe(true);
  });
  it('has words for English and Hindi', () => {
    expect(COUNT_WORDS.en).toEqual(['one', 'two', 'three', 'four']);
    expect(COUNT_WORDS.hi).toEqual(['एक', 'दो', 'तीन', 'चार']);
  });
});

describe('countVolume', () => {
  it('is 40% while a clip or the Live voice is audible, else full', () => {
    expect(countVolume({ clip: false, live: false })).toBe(1);
    expect(countVolume({ clip: true, live: false })).toBe(0.4);
    expect(countVolume({ clip: false, live: true })).toBe(0.4);
  });
});

function clipDeps(over: { fetchOk?: boolean } = {}) {
  const audio = { onended: null as null | (() => void), onerror: null as null | (() => void), play: vi.fn(async () => undefined), pause: vi.fn() };
  const spoken: string[] = [];
  let speakEnd: (() => void) | null = null;
  const deps = {
    fetch: vi.fn(async () => ({ ok: over.fetchOk ?? true, blob: async () => new Blob(['x']) }) as unknown as Response),
    createAudio: vi.fn(() => audio),
    objectUrl: { create: () => 'blob:1', revoke: vi.fn() },
    speak: vi.fn((text: string, _lang: string, onEnd: () => void) => {
      spoken.push(text);
      speakEnd = onEnd;
    }),
    muteLive: vi.fn(),
    onClipEnded: vi.fn(),
    onPlayed: vi.fn(),
    lineText: (_l: string, id: string) => `text of ${id}`,
  };
  return { deps, audio, spoken, endSpeech: () => speakEnd?.() };
}

describe('ClipPlayer', () => {
  it('fetches the clip from the existing voice endpoint, mutes Live while it plays, then reports', async () => {
    const { deps, audio } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 4 });
    expect(deps.fetch).toHaveBeenCalledWith('/api/voice/en/CONFIRM_BREATHING');
    expect(deps.muteLive).toHaveBeenLastCalledWith(true);
    expect(p.playing).toBe(true);
    audio.onended?.();
    expect(deps.muteLive).toHaveBeenLastCalledWith(false);
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_BREATHING');
    expect(deps.onPlayed).toHaveBeenCalledWith(4);
    expect(p.playing).toBe(false);
  });
  it('does not report played when there is no confirmationId', async () => {
    const { deps, audio } = clipDeps();
    await new ClipPlayer(deps).play({ line: 'KEEP_GOING', lang: 'hi' });
    audio.onended?.();
    expect(deps.onClipEnded).toHaveBeenCalledWith('KEEP_GOING');
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('falls back to speaking the line text when the fetch fails, and reports the same way', async () => {
    const { deps, spoken, endSpeech } = clipDeps({ fetchOk: false });
    await new ClipPlayer(deps).play({ line: 'CONFIRM_AMBULANCE', lang: 'en', confirmationId: 9 });
    expect(spoken).toEqual(['text of CONFIRM_AMBULANCE']);
    endSpeech();
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_AMBULANCE');
    expect(deps.onPlayed).toHaveBeenCalledWith(9);
  });
  it('falls back to speech when the audio element errors or is blocked', async () => {
    const { deps, audio, spoken, endSpeech } = clipDeps();
    audio.play = vi.fn(async () => {
      throw new Error('blocked');
    });
    await new ClipPlayer(deps).play({ line: 'START', lang: 'en' });
    expect(spoken).toEqual(['text of START']);
    endSpeech();
    expect(deps.onClipEnded).toHaveBeenCalledWith('START');
  });
  it('reports once even if both ended and error fire', async () => {
    const { deps, audio } = clipDeps();
    await new ClipPlayer(deps).play({ line: 'KEEP_GOING', lang: 'en' });
    audio.onended?.();
    audio.onerror?.();
    expect(deps.onClipEnded).toHaveBeenCalledTimes(1);
  });
});

describe('AudioResume (tap to resume sound)', () => {
  it('a rejected play() shows the prompt; a tap retries and clears it', async () => {
    const el = { play: vi.fn().mockRejectedValueOnce(new Error('NotAllowed')).mockResolvedValue(undefined) };
    const r = new AudioResume();
    const seen: boolean[] = [];
    r.subscribe((b) => seen.push(b));
    await r.attempt(el);
    expect(r.blocked).toBe(true);
    await r.tap(el);
    expect(r.blocked).toBe(false);
    expect(seen).toEqual([true, false]);
  });
  it('a successful play() never shows the prompt', async () => {
    const r = new AudioResume();
    await r.attempt({ play: async () => undefined });
    expect(r.blocked).toBe(false);
  });
  it('markBlocked (from the connection) shows the prompt too', () => {
    const r = new AudioResume();
    r.markBlocked();
    expect(r.blocked).toBe(true);
  });
});
