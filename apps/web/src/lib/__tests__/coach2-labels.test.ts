import { describe, expect, it } from 'vitest';
import { LANGS } from '@naadi/core';
import { C2, c2 } from '../coach2-labels';

const keys = Object.keys(C2.en) as (keyof (typeof C2)['en'])[];

describe('coach2 label table', () => {
  it('has all 8 languages', () => {
    expect(Object.keys(C2).sort()).toEqual([...LANGS].sort());
  });
  it.each(LANGS)('%s has every key, non-empty, and no extras', (lang) => {
    expect(Object.keys(C2[lang]).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(C2[lang][k].trim().length, `${lang}.${k}`).toBeGreaterThan(0);
  });
  it('non-English entries are not copies of English (except shared words)', () => {
    for (const lang of LANGS.filter((l) => l !== 'en')) {
      const same = keys.filter((k) => C2[lang][k] === C2.en[k]);
      expect(same, lang).toEqual([]);
    }
  });
  it('c2() reads a label', () => {
    expect(c2('en', 'stopBreathing')).toBe(C2.en.stopBreathing);
  });
});
