import { describe, expect, it, vi } from 'vitest';
import { periodMs, DEFAULT_BPM } from '@naadi/core';
import { CLIP_AUDIBLE_MS, CountClipScheduler, CountDriver, countClipUrl, loadCountClips, onsetSec, type CountCtx, type CountClips } from '../coach2-count-clips';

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
  stoppedAt: number | null;
  gain: Gain; // the per-word fade node
}
interface Gain {
  sets: [number, number][];
  ramps: [number, number][];
}

function fakeCtx(opts: { currentTime?: number; failDecode?: boolean; state?: string } = {}) {
  const ctx = { currentTime: opts.currentTime ?? 10, state: opts.state ?? 'running', resumes: 0 };
  const started: Started[] = [];
  const gains: Gain[] = []; // gains[0] is the master (volume) node
  let decoded = 0;
  const c: CountCtx & { state: string } = {
    get currentTime() {
      return ctx.currentTime;
    },
    get state() {
      return ctx.state;
    },
    destination: {},
    resume: async () => void ctx.resumes++,
    decodeAudioData: async () => {
      if (opts.failDecode) throw new Error('bad mp3');
      return buf(441, ++decoded);
    },
    createGain: () => {
      const g: Gain = { sets: [], ramps: [] };
      gains.push(g);
      return {
        gain: { setValueAtTime: (v: number, t: number) => void g.sets.push([v, t]), linearRampToValueAtTime: (v: number, t: number) => void g.ramps.push([v, t]) },
        connect: () => undefined,
        _g: g,
      } as never;
    },
    createBufferSource: () => {
      const rec: Started = { buffer: null, when: -1, offset: 0, stoppedAt: null, gain: { sets: [], ramps: [] } };
      started.push(rec);
      const src = {
        set buffer(b: unknown) {
          rec.buffer = b;
        },
        connect: (g: { _g: Gain }) => void (rec.gain = g._g),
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
  return { c, ctx, started, gains };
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

  it('a word is scheduled at the volume of the moment', () => {
    let v = 1;
    const { s, started, gains } = make(undefined, () => v);
    s.tick(500);
    v = 0.4;
    s.tick(1050);
    const master = gains[0]!;
    expect(master.sets.some(([val, t]) => val === 1 && Math.abs(t - started[0]!.when) < 1e-6)).toBe(true);
    expect(master.sets.some(([val, t]) => val === 0.4 && Math.abs(t - started[1]!.when) < 1e-6)).toBe(true);
  });

  it('ducks a word that is already scheduled when a fixed line starts, and restores it when the line ends', () => {
    let v = 1;
    const { s, started, gains, ctx } = make(undefined, () => v);
    s.tick(500); // word at 545 ms queued with volume 1
    const w = started[0]!.when;
    v = 0.4; // a fixed-line clip starts
    s.tick(510);
    const master = gains[0]!;
    const last = (t: number) => master.sets.filter(([, at]) => Math.abs(at - t) < 1e-6).pop()!;
    expect(last(ctx.currentTime)[0]).toBe(0.4); // sounding now
    expect(last(w)[0]).toBe(0.4); // and at the queued word's own start
    v = 1;
    s.tick(520);
    expect(last(w)[0]).toBe(1);
  });

  it('fades each word out over 40 ms and ends it at 440 ms after its start', () => {
    const { s, started } = make();
    s.tick(500);
    const r = started[0]!;
    expect(r.gain.ramps).toHaveLength(1);
    expect(r.gain.ramps[0]![0]).toBe(0);
    expect(r.gain.ramps[0]![1]).toBeCloseTo(r.when + 0.44, 6);
    expect(r.gain.sets.map(([, t]) => t).pop()).toBeCloseTo(r.when + 0.4, 6);
  });

  it('silence() stops everything queued', () => {
    const { s, started } = make();
    s.tick(500);
    s.silence();
    expect(started[0]!.stoppedAt).toBe(0);
  });
});

describe('a suspended or interrupted context (screen lock, call banner)', () => {
  it('schedules nothing while the context is not running, and does not queue a burst when it runs again', () => {
    const f = fakeCtx({ state: 'suspended' });
    const s = new CountClipScheduler(f.c, clips(), () => 1, () => true);
    for (let ms = 1; ms < 3000; ms += 16) s.tick(ms);
    expect(f.started).toHaveLength(0);
    f.ctx.state = 'running';
    s.tick(3000);
    expect(f.started.length).toBeLessThanOrEqual(1);
    for (const r of f.started) expect(r.when).toBeGreaterThan(f.ctx.currentTime);
  });

  it('words queued just before the context froze are dropped, not played later in a burst', () => {
    const f = fakeCtx();
    const s = new CountClipScheduler(f.c, clips(), () => 1, () => true);
    s.tick(500);
    expect(f.started).toHaveLength(1);
    f.ctx.state = 'interrupted';
    s.tick(520);
    expect(f.started[0]!.stoppedAt).toBe(0);
  });

  it('after a resume with a frozen audio clock, queued words are dropped before new ones are scheduled', () => {
    const f = fakeCtx();
    const s = new CountClipScheduler(f.c, clips(), () => 1, () => true);
    s.tick(500);
    // the context froze and came back between two frames: its clock did not move while ours did
    s.tick(2000);
    expect(f.started[0]!.stoppedAt).toBe(0);
  });
});

describe('CountDriver: resume, and the speech fallback while the context cannot run', () => {
  function build(state = 'suspended') {
    const f = fakeCtx({ state });
    const scheduler = new CountClipScheduler(f.c, clips(), () => 1, () => true);
    let wall = 0;
    const speak = vi.fn();
    const onStuck = vi.fn();
    let enabled = true;
    const d = new CountDriver({ ctx: f.c, scheduler, speak, enabled: () => enabled, onStuck, wallNow: () => wall });
    return { f, d, speak, onStuck, at: (w: number) => void (wall = w), off: () => void (enabled = false) };
  }

  it('asks the context to resume while it is not running, and uses no clips', () => {
    const { f, d, at } = build();
    at(0);
    d.tick(100);
    expect(f.ctx.resumes).toBe(1);
    expect(f.started).toHaveLength(0);
  });

  it('switches to the speech count when the context is still not running 1 s later, and tells the prompt', () => {
    const { d, speak, onStuck, at } = build();
    at(0);
    d.tick(100);
    at(900);
    d.tick(1000);
    expect(speak).not.toHaveBeenCalled();
    at(1100);
    d.tick(1200);
    expect(speak).toHaveBeenCalledWith(1200);
    expect(onStuck).toHaveBeenCalled();
  });

  it('the speech count respects the switch', () => {
    const { d, speak, at, off } = build();
    off();
    at(0);
    d.tick(100);
    at(2000);
    d.tick(2100);
    expect(speak).not.toHaveBeenCalled();
  });

  it('goes back to clips, and stops the speech count, when the context runs again', () => {
    const { f, d, speak, at } = build();
    at(0);
    d.tick(100);
    at(1500);
    d.tick(1600);
    expect(speak).toHaveBeenCalledTimes(1);
    f.ctx.state = 'running';
    at(1600);
    d.tick(2000); // beat at 2180 inside the lookahead
    d.tick(2100);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(f.started.length).toBeGreaterThan(0);
  });
});

describe('CountClipScheduler ducking and the continuous count', () => {
  it('a continuous scheduler hands words to the audio clock through what would be a rest', () => {
    const { c, ctx, started } = fakeCtx({ currentTime: 0 });
    const sch = new CountClipScheduler(c, clips(), () => 1, () => true, DEFAULT_BPM, true);
    for (let ms = 19_000; ms < 31_000; ms += 16) {
      ctx.currentTime = ms / 1000; // the audio clock runs with the frame clock
      sch.tick(ms);
    }
    const inRest = started.filter((s) => s.when > 20.2 && s.when < 29.8); // what the 10 s rest would have left empty;
    expect(inRest.length).toBeGreaterThan(10);
  });
});
