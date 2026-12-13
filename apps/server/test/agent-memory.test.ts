import { describe, expect, it } from 'vitest';
import { describeMemory, emptyMemory, memoryDiff, noteMemory } from '../src/agent/caller-memory.js';

const say = (t: string, m = emptyMemory(), recent: string[] = []) => noteMemory(m, t, recent);

describe('what this caller has told us (session memory, English and Hindi)', () => {
  it('opening sentence: collapsed, not responding, relation, not breathing', () => {
    const m = say("my dad collapsed, he's not responding, I think he's not breathing");
    expect(m).toMatchObject({ collapsed: true, responsive: 'no', breathing: 'not', relation: 'dad' });
  });
  it('trained caller', () => {
    const m = say("I'm a nurse, adult male, unresponsive, no pulse");
    expect(m).toMatchObject({ capable: true, responsive: 'no', breathing: 'not' });
  });
  it.each([
    ['he is gasping', 'gasping'],
    ['I am not sure', 'unsure'],
    ['he is breathing now', 'normal'],
    ['वो साँस नहीं ले रहे', 'not'],
    ['वो हाँफ रहे हैं', 'gasping'],
  ])('breathing: %s', (t, want) => expect(say(t).breathing).toBe(want));
  it.each([
    ['वो जवाब नहीं दे रहे', 'no'],
    ['he is awake and talking', 'yes'],
    ['he is not answering me', 'no'],
  ])('responsive: %s', (t, want) => expect(say(t).responsive).toBe(want));
  it('what they already did, and the read of how they sound (panic, repetition)', () => {
    expect(say('I already tapped his shoulders').done).toContain('tapped the shoulders and shouted');
    expect(say('oh god what do I do').mood).toBe('panicking');
    expect(say('I do not know', emptyMemory(), ['I do not know']).mood).toBe('panicking');
    expect(say('the ambulance is coming').done).toEqual(['called 108']);
  });
  it('a fact once known is kept', () => {
    const m = say('he is gasping', say("he's not responding"));
    expect(m.responsive).toBe('no');
    expect(m.breathing).toBe('gasping');
  });
  it('the diff names only what changed; the description separates known from not yet known', () => {
    const a = say('my dad collapsed');
    const b = say("he's not responding", a);
    expect(memoryDiff(a, b)).toEqual({ responsive: 'no' });
    const d = describeMemory(b, { alone: null, called108: null });
    expect(d.known).toContain('the person does NOT respond');
    expect(d.unknown).toContain('whether the person is breathing normally');
    expect(d.unknown).not.toContain('whether the person responds');
  });
});
