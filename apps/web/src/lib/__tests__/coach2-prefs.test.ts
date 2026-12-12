import { describe, expect, it } from 'vitest';
import { readCountAloud, writeCountAloud, type KV } from '../coach2-prefs';

function store(): KV & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe('count-aloud switch', () => {
  it('is on by default', () => expect(readCountAloud(store())).toBe(true));
  it('remembers off and on', () => {
    const s = store();
    writeCountAloud(false, s);
    expect(readCountAloud(s)).toBe(false);
    writeCountAloud(true, s);
    expect(readCountAloud(s)).toBe(true);
  });
  it('survives storage that throws (private window): on, and no crash', () => {
    const bad: KV = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readCountAloud(bad)).toBe(true);
    expect(() => writeCountAloud(false, bad)).not.toThrow();
    expect(readCountAloud(null)).toBe(true);
  });
  it('ignores garbage', () => {
    const s = store();
    s.setItem('naadi.coach2.countAloud', 'maybe');
    expect(readCountAloud(s)).toBe(true);
  });
});
