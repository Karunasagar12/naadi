import { describe, expect, it } from 'vitest';
import { ASK_108_AFTER_SECS, SWAP_AFTER_SECS, SWAP_EVERY_MS, dueFlowAction, emptyFacts, noteCallerWords, signOfLife } from '../src/agent/session-facts.js';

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

describe('"no AED" is never "AED here"', () => {
  const aed = (t: string) => noteCallerWords(emptyFacts(), t, 'en').aedMentioned;
  it.each([
    'the AED is here',
    'someone brought an AED',
    'we have an AED',
    'there is an AED right here',
    'AED hai',
    'एईडी है',
    'एईडी आ गया',
    'AED aa gaya',
  ])('is here: %s', (t) => expect(aed(t)).toBe(true));
  it.each([
    'no AED nearby',
    'there is no AED here',
    "we don't have an AED",
    'we do not have a defibrillator',
    "I can't find an AED",
    'without an AED',
    'AED nahi hai',
    'AED nahin hai',
    'एईडी नहीं है',
    'हमारे पास एईडी नहीं है',
    'where is the AED?',
    'should I use the AED',
    'is there an AED nearby?',
    'AED kahan hai',
    'the AED',
  ])('is not recorded: %s', (t) => expect(aed(t)).toBe(false));
});

describe('signs of life while pushing', () => {
  it.each([
    'he is coughing',
    'he coughed and moved his arm',
    "he's moving",
    'he moved his hand',
    'his eyes are open',
    'he opened his eyes',
    'breathing I think',
    'he is breathing i think',
    'वो खांस रहा है',
    'उसका हाथ हिला',
    'उसने आँखें खोल दीं',
    'आंखें खुल गईं',
    'saans le raha hai shayad',
    'wo khaans raha hai',
  ])('is one: %s', (t) => expect(signOfLife(t)).toBe(true));
  it.each([
    'he is not moving',
    'no cough',
    "he isn't moving at all",
    'his eyes are closed',
    'he is not breathing',
    'should I move him',
    'is he moving?',
    'वो नहीं हिल रहा',
    'आँखें नहीं खुल रहीं',
    'keep going what do I do',
  ])('is not one: %s', (t) => expect(signOfLife(t)).toBe(false));
});
