import { describe, expect, it } from 'vitest';
import { ASK_108_AFTER_SECS, SWAP_AFTER_SECS, SWAP_EVERY_MS, dueFlowAction, emptyFacts, noteCallerWords } from '../src/agent/session-facts.js';

const say = (t: string, f = emptyFacts()) => noteCallerWords(f, t, 'en');
const base = { cprSecs: 0, asked108: false, lastSwapAskAt: null, now: 1_000_000, quiet: true };

describe('scene facts from the caller\'s words', () => {
  it.each([
    ['my brother is here', true], ['someone is with me', true], ['I am alone', false], ['there is no one else', false],
  ])('second person: %s', (t, want) => expect(say(t).secondPerson).toBe(want));
  it.each([
    ['I called 108', true], ['the ambulance is on the way', true], ['nobody called yet', false], ['I haven\'t called', false],
  ])('108: %s', (t, want) => expect(say(t).called108).toBe(want));
  it('AED, tired, last said', () => {
    expect(say('there is an AED here').aedMentioned).toBe(true);
    expect(say('my arms hurt').tired).toBe(true);
    expect(say('am I doing it right').tired).toBe(false);
    expect(say('am I doing it right').lastSaid).toBe('am I doing it right');
  });
  it('a fact once known is kept when the next sentence says nothing about it', () => {
    const f = say('I called 108', say('my brother is here'));
    expect(f.secondPerson).toBe(true);
    expect(f.called108).toBe(true);
    expect(say('he is making a noise', f).called108).toBe(true);
  });
  it('Hindi', () => {
    expect(noteCallerWords(emptyFacts(), 'मेरे हाथ दुख रहे हैं', 'hi').tired).toBe(true);
    expect(noteCallerWords(emptyFacts(), 'मैं अकेला हूँ', 'hi').secondPerson).toBe(false);
  });
});

describe('what the coach raises by itself', () => {
  it('asks once about 108 when unknown, after a short while, never when known or already asked', () => {
    expect(dueFlowAction(emptyFacts(), { ...base, cprSecs: ASK_108_AFTER_SECS - 1 })).toBeNull();
    expect(dueFlowAction(emptyFacts(), { ...base, cprSecs: ASK_108_AFTER_SECS })).toBe('ask_108');
    expect(dueFlowAction(emptyFacts(), { ...base, cprSecs: 30, asked108: true })).toBeNull();
    expect(dueFlowAction(say('I called 108'), { ...base, cprSecs: 30 })).toBeNull();
  });
  it('asks about a swap after about two minutes, then not again for two minutes', () => {
    const f = say('I called 108');
    expect(dueFlowAction(f, { ...base, cprSecs: SWAP_AFTER_SECS - 1 })).toBeNull();
    expect(dueFlowAction(f, { ...base, cprSecs: SWAP_AFTER_SECS })).toBe('ask_swap');
    expect(dueFlowAction(f, { ...base, cprSecs: 200, lastSwapAskAt: base.now - 1000 })).toBeNull();
    expect(dueFlowAction(f, { ...base, cprSecs: 400, lastSwapAskAt: base.now - SWAP_EVERY_MS })).toBe('ask_swap');
  });
  it('asks early when the caller sounds tired, never when the caller is alone', () => {
    const f = say('I called 108');
    expect(dueFlowAction(say('my arms hurt', f), { ...base, cprSecs: 40 })).toBe('ask_swap');
    expect(dueFlowAction(say('my arms hurt', say('I am alone', f)), { ...base, cprSecs: 400 })).toBeNull();
  });
  it('says nothing while the voice is busy', () => {
    expect(dueFlowAction(emptyFacts(), { ...base, cprSecs: 300, quiet: false })).toBeNull();
  });
});
