import { describe, expect, it } from 'vitest';
import { LANGS } from '@naadi/core';
import { C2, C2_LIVE, c2, c2live } from '../coach2-labels';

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

const liveKeys = Object.keys(C2_LIVE.en) as (keyof (typeof C2_LIVE)['en'])[];

describe('coach2 live label table', () => {
  it('has all 8 languages', () => {
    expect(Object.keys(C2_LIVE).sort()).toEqual([...LANGS].sort());
  });
  it.each(LANGS)('%s has every key, non-empty, and no extras', (lang) => {
    expect(Object.keys(C2_LIVE[lang]).sort()).toEqual([...liveKeys].sort());
    for (const k of liveKeys) expect(C2_LIVE[lang][k].trim().length, `${lang}.${k}`).toBeGreaterThan(0);
  });
  it('non-English entries are not copies of English', () => {
    for (const lang of LANGS.filter((l) => l !== 'en')) expect(liveKeys.filter((k) => C2_LIVE[lang][k] === C2_LIVE.en[k]), lang).toEqual([]);
  });
  it('c2live() reads the language asked for, not English or Hindi only', () => {
    for (const lang of LANGS) expect(c2live(lang, 'handsReady')).toBe(C2_LIVE[lang].handsReady);
    expect(c2live('ta', 'handsReady')).not.toBe(C2_LIVE.en.handsReady);
  });
});

describe('the on-screen count note (no recorded count in the six other languages)', () => {
  it('exists in all 8 languages and is not English where the language is not English', () => {
    for (const l of LANGS) expect(C2[l].countOnScreen.length).toBeGreaterThan(0);
    for (const l of LANGS.filter((x) => x !== 'en')) expect(C2[l].countOnScreen).not.toBe(C2.en.countOnScreen);
  });
});
