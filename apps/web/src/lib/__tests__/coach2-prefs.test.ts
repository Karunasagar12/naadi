import { describe, expect, it } from 'vitest';
import { COUNT_ALOUD_DEFAULT, clearSavedCountAloud, type KV } from '../coach2-prefs';
import { readFileSync } from 'node:fs';

function store(): KV & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('count-aloud switch', () => {
  it('is on by default (the spoken count paces the compressions; the count words are in the Live voice)', () => expect(COUNT_ALOUD_DEFAULT).toBe(true));
  it('forgets a saved "off" from an older visit', () => {
    const s = store();
    s.setItem('naadi.coach2.countAloud', 'off');
    clearSavedCountAloud(s);
    expect(s.m.size).toBe(0);
  });
  it('survives blocked or missing storage', () => {
    const bad: KV = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => clearSavedCountAloud(bad)).not.toThrow();
    expect(() => clearSavedCountAloud(null)).not.toThrow();
  });
  it('the live screen starts ON, ignores any saved choice and resets to ON on every Start', () => {
    const src = read('../../screens/coach2/Coach2Live.tsx');
    expect(src).toMatch(/useState\(COUNT_ALOUD_DEFAULT\)/);
    expect(src).not.toMatch(/readCountAloud|writeCountAloud/);
    expect(src).toMatch(/const start = \(\) => \{[\s\S]{0,200}setCountAloud\(COUNT_ALOUD_DEFAULT\)/);
    expect(src).toMatch(/aloudRef\.current = COUNT_ALOUD_DEFAULT/);
  });
  it('the preview screen starts ON and ignores any saved choice', () => {
    const src = read('../../screens/coach2/Coach2Preview.tsx');
    expect(src).toMatch(/useState\(COUNT_ALOUD_DEFAULT\)/);
    expect(src).not.toMatch(/readCountAloud|writeCountAloud/);
  });
});
