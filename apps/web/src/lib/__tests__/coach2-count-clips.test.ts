import { describe, expect, it, vi } from 'vitest';
import { periodMs, DEFAULT_BPM } from '@naadi/core';
import { CLIP_AUDIBLE_MS, CountClipScheduler, countClipUrl, loadCountClips, onsetSec, type CountCtx, type CountClips } from '../coach2-count-clips';

const P = periodMs(DEFAULT_BPM); // 545 ms

function buf(onsetSamples: number, id: number) {
  const d = new Float32Array(4410);
  for (let i = onsetSamples; i < d.length; i++) d[i] = 0.5;
  return { id, duration: 0.1, sampleRate: 44100, getChannelData: () => d };
}

interface Started {
  buffer: unknown;
  when: number;
  offset: number;
  gain: number;
  stoppedAt: number | null;
}

function fakeCtx(opts: { currentTime?: number; failDecode?: boolean } = {}) {
  const ctx = { currentTime: opts.currentTime ?? 10 };
  const started: Started[] = [];
  let decoded = 0;
  const c: CountCtx = {
    get currentTime() {
      return ctx.currentTime;
    },
    destination: {},
    decodeAudioData: async () => {
      if (opts.failDecode) throw new Error('bad mp3');
      return buf(441, ++decoded);
    },
    createGain: () => {
      const g = { value: 0 };
      return {
        gain: { setValueAtTime: (v: number) => void (g.value = v), linearRampToValueAtTime: () => undefined },
        connect: () => undefined,
        _g: g,
      } as never;
    },
    createBufferSource: () => {
      const rec: Started = { buffer: null, when: -1, offset: 0, gain: 1, stoppedAt: null };
      started.push(rec);
      const src = {
        set buffer(b: unknown) {
          rec.buffer = b;
        },
        connect: (g: { _g: { value: number } }) => void (rec.gain = g._g.value),
        start: (when: number, offset: number) => {
          rec.when = when;
          rec.offset = offset;
        },
        stop: (t: number) => void (rec.stoppedAt = t),
        onended: null,
      };
      return src as never;
    },
  };
  return { c, ctx, started };
}

function clips(): CountClips {
  return [1, 2, 3, 4].map((n) => buf(441, n)) as never;
}

describe('loadCountClips', () => {
  it('fetches and decodes the four clips for the language', async () => {
    const { c } = fakeCtx();
    const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) as Response);
    const r = await loadCountClips(c, fetch, 'hi');
    expect(r).toHaveLength(4);
    expect(fetch.mock.calls.map((x) => (x as unknown as string[])[0])).toEqual([1, 2, 3, 4].map((n) => `/coach2/count/hi-${n}.mp3`));
  });
  it('returns null when any decode fails (the speech count takes over)', async () => {
    const { c } = fakeCtx({ failDecode: true });
    expect(await loadCountClips(c, async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) as Response, 'en')).toBeNull();
  });
  it('returns null when a fetch is refused or throws', async () => {
    const { c } = fakeCtx();
    expect(await loadCountClips(c, async () => ({ ok: false }) as Response, 'en')).toBeNull();
    expect(
      await loadCountClips(c, async () => {
        throw new Error('offline');
      }, 'en'),
    ).toBeNull();
  });
  it('has no clips for other languages', async () => {
    const { c } = fakeCtx();
    expect(await loadCountClips(c, vi.fn(), 'ta')).toBeNull();
    expect(countClipUrl('en', 3)).toBe('/coach2/count/en-3.mp3');
  });
});

describe('onsetSec', () => {
  it('is where the sound starts, so leading silence is skipped', () => {
    expect(onsetSec(buf(441, 1))).toBeCloseTo(0.01, 3);
    expect(onsetSec(buf(0, 1))).toBe(0);
  });
});

describe('CountClipScheduler', () => {
  function make(enabled = () => true, volume = () => 1) {
    const f = fakeCtx();
    const s = new CountClipScheduler(f.c, clips(), volume, enabled);
    return { ...f, s };
  }

  it('schedules the first beat ("one") ahead when the counting clock starts a little in the future', () => {
    const { s, started } = make();
    s.tick(-150);
    expect(started).toHaveLength(1);
    expect((started[0]!.buffer as { id: number }).id).toBe(1);
    expect(started[0]!.when).toBeCloseTo(10.15, 3);
  });

  it('picks clip k for beat k, beats 5-8 reuse 1-4', () => {
    const { s, started } = make();
    // walk the clock in 16 ms frames across 9 beats (inside the 20 s burst)
    for (let ms = 1; ms < P * 8.5; ms += 16) s.tick(ms);
    const ids = started.map((r) => (r.buffer as { id: number }).id);
    expect(ids.slice(0, 8)).toEqual([2, 3, 4, 1, 2, 3, 4, 1]); // beat at 0 ms is behind the first tick; 545 ms is beat 2
  });

  it('schedules each beat on the audio clock: now + (beat - frame time), plus the clip onset skip', () => {
    const { s, started } = make();
    s.tick(500); // lookahead reaches the beat at 545
    expect(started).toHaveLength(1);
    expect(started[0]!.when).toBeCloseTo(10 + (P - 500) / 1000, 3);
    expect(started[0]!.offset).toBeCloseTo(0.01, 3);
    expect(started[0]!.stoppedAt).toBeGreaterThan(started[0]!.when);
    expect(started[0]!.stoppedAt! - started[0]!.when).toBeLessThan((CLIP_AUDIBLE_MS + 20) / 1000);
  });

  it('never schedules the same beat twice', () => {
    const { s, started } = make();
    for (let ms = 400; ms < 700; ms += 8) s.tick(ms);
    expect(started).toHaveLength(1);
  });

  it('schedules nothing in the 10 s rest', () => {
    const { s, started } = make();
    for (let ms = 20_100; ms < 29_800; ms += 16) s.tick(ms);
    expect(started).toHaveLength(0);
  });

  it('the next burst restarts at "one"', () => {
    const { s, started } = make();
    for (let ms = 29_900; ms < 30_600; ms += 16) s.tick(ms);
    // beat at 30 000 ms is burst 2's first beat
    expect((started[0]!.buffer as { id: number }).id).toBe(1);
  });

  it('after a long gap (tab hidden) schedules only future beats, no backlog', () => {
    const { s, started } = make();
    s.tick(100);
    started.length = 0;
    s.tick(5_000); // 5 s gap: nine beats were missed
    expect(started.every((r) => r.when >= 10)).toBe(true);
    expect(started.length).toBeLessThanOrEqual(1); // at most the beat inside the lookahead window
  });

  it('schedules nothing when the switch is off, and the tiles are unaffected (count state is not touched here)', () => {
    let on = false;
    const { s, started } = make(() => on);
    for (let ms = 1; ms < 3000; ms += 16) s.tick(ms);
    expect(started).toHaveLength(0);
    on = true;
    // switching on does not replay the beats that passed while off
    s.tick(3000);
    expect(started.length).toBeLessThanOrEqual(1);
  });

  it('switching off stops clips that are already queued', () => {
    let on = true;
    const { s, started } = make(() => on);
    s.tick(500);
    expect(started).toHaveLength(1);
    on = false;
    s.tick(510);
    expect(started[0]!.stoppedAt).toBe(0);
  });

  it('is lowered to 40% while a clip or the Live voice is audible', () => {
    let v = 1;
    const { s, started } = make(undefined, () => v);
    s.tick(500);
    v = 0.4;
    s.tick(1050);
    expect(started.map((r) => r.gain)).toEqual([1, 0.4]);
  });

  it('silence() stops everything queued', () => {
    const { s, started } = make();
    s.tick(500);
    s.silence();
    expect(started[0]!.stoppedAt).toBe(0);
  });
});
