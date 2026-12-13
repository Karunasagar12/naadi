import { describe, expect, it } from 'vitest';
import { wordTimes } from '../src/scribe.js';

describe('wordTimes', () => {
  it('keeps word times, skipping spacing entries', () => {
    expect(wordTimes([{ text: 'a', start: 0.5, end: 0.9, type: 'word' }, { text: ' ', start: 0.9, end: 1, type: 'spacing' }, { start: 1.2, end: 1.6 }])).toEqual([
      { start: 0.5, end: 0.9 },
      { start: 1.2, end: 1.6 },
    ]);
  });
  it('is undefined when there is nothing usable', () => {
    expect(wordTimes(undefined)).toBeUndefined();
    expect(wordTimes([])).toBeUndefined();
    expect(wordTimes('words')).toBeUndefined();
    expect(wordTimes([{ start: 3, end: 1 }])).toBeUndefined();
  });
});
