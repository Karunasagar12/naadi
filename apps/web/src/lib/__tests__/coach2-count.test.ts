import { describe, expect, it } from 'vitest';
import { periodMs, DEFAULT_BPM } from '@naadi/core';
import { countAt, formatElapsed, COUNT_ON_MS, COUNT_OFF_MS } from '../coach2-count';

const P = periodMs(110);

describe('countAt (visual spoken count, 110/min, 20 s on, 10 s off)', () => {
  it('starts on 1 at time zero', () => {
    expect(countAt(0)).toMatchObject({ phase: 'count', beat: 1 });
  });
  it('cycles 1 2 3 4 at one beat per period', () => {
    const beats = [0, 1, 2, 3, 4, 5].map((n) => countAt(n * P + 1).beat);
    expect(beats).toEqual([1, 2, 3, 4, 1, 2]);
  });
  it('rests (no beat) from 20 s to 30 s, then counts again', () => {
    expect(countAt(COUNT_ON_MS - 1).phase).toBe('count');
    expect(countAt(COUNT_ON_MS)).toMatchObject({ phase: 'rest', beat: null });
    expect(countAt(COUNT_ON_MS + COUNT_OFF_MS - 1).phase).toBe('rest');
    const again = countAt(COUNT_ON_MS + COUNT_OFF_MS);
    expect(again).toMatchObject({ phase: 'count', beat: 1 });
  });
  it('each burst restarts at 1, so the rest never shifts the 1-2-3-4 phase', () => {
    for (let k = 0; k < 5; k++) {
      expect(countAt(k * (COUNT_ON_MS + COUNT_OFF_MS)).beat).toBe(1);
    }
  });
  it('reports how long until the phase changes', () => {
    expect(countAt(COUNT_ON_MS - 500).msToChange).toBe(500);
    expect(countAt(COUNT_ON_MS + 1000).msToChange).toBe(COUNT_OFF_MS - 1000);
  });
  it('treats negative time as zero and honours custom bpm / burst lengths', () => {
    expect(countAt(-50).beat).toBe(1);
    expect(countAt(600, { bpm: 60, onMs: 4000, offMs: 2000 }).beat).toBe(1);
    expect(countAt(1100, { bpm: 60, onMs: 4000, offMs: 2000 }).beat).toBe(2);
    expect(countAt(4500, { bpm: 60, onMs: 4000, offMs: 2000 }).phase).toBe('rest');
  });
});

describe('formatElapsed', () => {
  it('formats m:ss', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65_900)).toBe('1:05');
    expect(formatElapsed(600_000)).toBe('10:00');
  });
});

describe('continuous count (the live coach: no routine rests)', () => {
  it('never rests, never restarts from 1 except on the beat that is one, across the old 20 s / 10 s cycle', () => {
    let prev: number | null = null;
    for (let ms = 0; ms < 120_000; ms += 100) {
      const c = countAt(ms, { continuous: true });
      expect(c.phase).toBe('count');
      expect(c.beat).not.toBeNull();
      const n = Math.floor(ms / periodMs(DEFAULT_BPM));
      expect(c.beat).toBe(((n % 4) + 1) as 1 | 2 | 3 | 4);
      prev = n;
    }
    expect(prev).toBeGreaterThan(200);
  });
  it('the default is still the 20 s count with a 10 s rest (preview unchanged)', () => {
    expect(countAt(25_000).phase).toBe('rest');
  });
});
