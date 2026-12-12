import { describe, expect, it } from 'vitest';
import { Utterances, isEcho, type Utterance } from '../src/agent/utterances.js';

const u = (text: string): Utterance => ({ text, at: 0, endedAt: 0 });
const COUNT = ['one', 'two', 'three', 'four', 'एक', 'दो', 'तीन', 'चार'];
const CONFIRM = 'Keep pushing. Are they breathing normally now? If they are, say breathing normally. If not, keep going.';

describe('Utterances', () => {
  it('joins deltas 100 ms apart into one utterance', () => {
    const x = new Utterances();
    expect(x.push(' Help', 1000)).toBeNull();
    expect(x.push(' my', 1100)).toBeNull();
    expect(x.push(' father', 1200)).toBeNull();
    expect(x.flush(1200 + 699)).toBeNull();
    const done = x.flush(1200 + 700)!;
    expect(done.text).toBe('Help my father');
  });

  it('a 700 ms gap splits: the next delta returns the previous utterance', () => {
    const x = new Utterances();
    x.push(' He', 1000);
    x.push(' collapsed', 1100);
    const prev = x.push(' Is', 1800)!;
    expect(prev.text).toBe('He collapsed');
    const next = x.flush(2600)!;
    expect(next.text).toBe('Is');
  });

  it('estimates when speech began as the first arrival minus 900 ms; ended is the last arrival minus the lag', () => {
    const x = new Utterances();
    x.push(' yes', 5000);
    x.push(' he', 5100);
    const done = x.flush(6000)!;
    expect(done.at).toBe(5000 - 900);
    expect(done.endedAt).toBe(5100 - 900);
  });

  it('takes custom gap and lag, and flush on nothing open is null', () => {
    const x = new Utterances(300, 100);
    expect(x.flush(10)).toBeNull();
    x.push('a', 1000);
    expect(x.flush(1299)).toBeNull();
    expect(x.flush(1300)!.at).toBe(900);
    expect(x.flush(5000)).toBeNull();
  });

  it('ignores empty deltas and keeps the last event id for matching decisions', () => {
    const x = new Utterances();
    x.push('   ', 1000);
    expect(x.flush(5000)).toBeNull();
    x.push(' ok', 1000, 'e1');
    x.push(' fine', 1100, 'e2');
    expect(x.flush(5000)!.lastEventId).toBe('e2');
  });
});

describe('isEcho', () => {
  it('the confirming line read back is an echo', () => {
    expect(isEcho(u('Are they breathing normally now? If they are, say breathing normally.'), [CONFIRM], COUNT)).toBe(true);
  });
  it('a count read back is an echo, in English, Hindi and digits', () => {
    expect(isEcho(u('one two three four'), [], COUNT)).toBe(true);
    expect(isEcho(u('Two, three.'), [], COUNT)).toBe(true);
    expect(isEcho(u('एक दो तीन चार'), [], COUNT)).toBe(true);
    expect(isEcho(u('1 2 3 4'), [], COUNT)).toBe(true);
  });
  it('a mostly repeated line is an echo (80% of the words)', () => {
    expect(isEcho(u('keep pushing are they breathing normally now if they are say breathing'), [CONFIRM], COUNT)).toBe(true);
  });
  it('a real reply right after the question is not an echo', () => {
    expect(isEcho(u('yes he is breathing normally'), [CONFIRM], COUNT)).toBe(false);
    expect(isEcho(u('the ambulance is here'), [CONFIRM], COUNT)).toBe(false);
  });
  it('the short reply the line asks for ("breathing normally") is not an echo', () => {
    expect(isEcho(u('breathing normally'), [CONFIRM], COUNT)).toBe(false);
  });
  it('count words mixed with real words are not a count', () => {
    expect(isEcho(u('one two he is breathing'), [], COUNT)).toBe(false);
  });
  it('empty text counts as echo (nothing to trust)', () => {
    expect(isEcho(u('...'), [], COUNT)).toBe(true);
  });
});

describe('Utterances cap', () => {
  it('cuts at the cap and is full', () => {
    const x = new Utterances(700, 900, 2000);
    expect(x.push('x'.repeat(2500), 1000)).toBeNull();
    expect(x.full).toBe(true);
    const u = x.flushNow()!;
    expect(u.text.length).toBe(2000);
    expect(x.full).toBe(false);
    expect(x.pending).toBe(false);
  });
  it('joins deltas until the cap', () => {
    const x = new Utterances(700, 900, 10);
    x.push('abcdef', 1000);
    expect(x.full).toBe(false);
    x.push('ghijklmn', 1100);
    expect(x.full).toBe(true);
    expect(x.flushNow()!.text).toBe('abcdefghij');
  });
});
