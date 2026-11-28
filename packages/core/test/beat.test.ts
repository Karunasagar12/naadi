import { describe, expect, it } from 'vitest';
import { BeatClock, beatTime, nextBeatIndex, periodMs } from '../src/beat.js';

describe('beat clock', () => {
  it('is 110 per minute', () => {
    expect(periodMs()).toBeCloseTo(545.4545, 3);
  });

  it('does not drift over 10 minutes of jittery ticks', () => {
    const start = 1_000_000;
    const clock = new BeatClock(start);
    const got: number[] = [];
    let now = start;
    let seed = 7;
    while (now < start + 600_000) {
      got.push(...clock.due(now, 100).map((b) => b.at));
      seed = (seed * 1103515245 + 12345) >>> 0;
      now += 25 + (seed % 40); // timers fire 25-65 ms apart
    }
    expect(got.length).toBeGreaterThanOrEqual(1100);
    for (let i = 0; i < got.length; i++) expect(Math.abs(got[i]! - beatTime(start, i))).toBeLessThan(10);
    // Strictly increasing, no duplicates.
    for (let i = 1; i < got.length; i++) expect(got[i]!).toBeGreaterThan(got[i - 1]!);
  });

  it('skips beats missed while the tab was asleep instead of bunching them', () => {
    const clock = new BeatClock(0);
    clock.due(0);
    const later = clock.due(10_000, 100);
    expect(later.length).toBeLessThanOrEqual(1);
    if (later[0]) expect(later[0].index).toBe(nextBeatIndex(0, 10_000));
  });

  it('reports phase and count for the orb', () => {
    const clock = new BeatClock(0);
    expect(clock.count(0)).toBe(1);
    expect(clock.count(60_000)).toBe(111);
    expect(clock.phase(periodMs() / 2)).toBeCloseTo(0.5, 5);
  });

  it('sounds every beat the same, with no cycle that hints at a pause', () => {
    const c = new BeatClock(0, 110);
    const beats = c.due(0, 40_000);
    expect(beats.length).toBeGreaterThan(60);
    expect(beats.every((b) => Object.keys(b).sort().join() === 'at,index')).toBe(true);
  });
});
