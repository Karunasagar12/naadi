import { describe, expect, it } from 'vitest';
import { MIC_DEAD_AFTER_MS, MicMonitor, type MicState } from '../coach2-mic';

const mk = () => {
  const seen: MicState[] = [];
  return { m: new MicMonitor((s) => seen.push(s)), seen };
};

describe('the microphone monitor (what the Listening chip shows)', () => {
  it('a live microphone, even a very quiet one, is ok', () => {
    const { m, seen } = mk();
    for (let t = 0; t < 30_000; t += 500) m.energy(0.0001, t);
    expect(seen).toEqual([]);
    expect(m.current).toBe('ok');
  });
  it('exactly zero samples for 10 s is dead; sound brings it back', () => {
    const { m, seen } = mk();
    for (let t = 0; t <= MIC_DEAD_AFTER_MS - 500; t += 500) m.energy(0, t);
    expect(seen).toEqual([]);
    m.energy(0, MIC_DEAD_AFTER_MS);
    expect(seen).toEqual(['dead']);
    m.energy(0.02, MIC_DEAD_AFTER_MS + 500);
    expect(seen).toEqual(['dead', 'ok']);
  });
  it('a track the phone muted shows at once and clears when it unmutes', () => {
    const { m, seen } = mk();
    m.setMuted(true);
    m.setMuted(false);
    expect(seen).toEqual(['muted', 'ok']);
  });
  it('an ended track and a denied permission are terminal and win over the rest', () => {
    const a = mk();
    a.m.setEnded();
    a.m.setMuted(false);
    expect(a.seen).toEqual(['ended']);
    const b = mk();
    b.m.setDenied();
    b.m.setEnded();
    expect(b.seen).toEqual(['denied']);
  });
  it('reports each change once', () => {
    const { m, seen } = mk();
    m.setMuted(true);
    m.setMuted(true);
    expect(seen).toEqual(['muted']);
  });
});
