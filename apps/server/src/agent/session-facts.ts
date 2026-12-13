import type { Lang } from '@naadi/core';
import { words } from './utterances.js';

/**
 * What the coach knows about the scene, read from the caller's own words (plain keyword matching, English and Hindi) and from the
 * clock. The voice and the reasoning model are given these facts; they decide nothing here. A fact is `null` until the caller
 * has said something about it.
 */
export interface SceneFacts {
  /** Is another person there who could take over? */
  secondPerson: boolean | null;
  /** Has 108 been called? */
  called108: boolean | null;
  aedMentioned: boolean;
  /** The caller said their arms hurt or that they are tired. */
  tired: boolean;
  /** The latest thing the caller said, shortened. */
  lastSaid: string;
}

export const emptyFacts = (): SceneFacts => ({ secondPerson: null, called108: null, aedMentioned: false, tired: false, lastSaid: '' });

const has = (said: string, list: readonly string[]): boolean => list.some((p) => said.includes(` ${p} `));
const pad = (s: string): string => ` ${words(s).join(' ')} `;

const ALONE = ['i am alone', 'i m alone', 'im alone', 'no one else', 'nobody else', 'no one is here', 'nobody is here', 'only me', 'मैं अकेला हूँ', 'मैं अकेली हूँ', 'मैं अकेला हूं', 'मैं अकेली हूं', 'कोई नहीं है'];
const OTHERS = [
  'someone is here', 'someone is with me', 'someone else is here', 'somebody is here', 'someone can help', 'someone else can', 'another person',
  'my brother is here', 'my sister is here', 'my wife is here', 'my husband is here', 'my friend is here', 'my son is here', 'my daughter is here',
  'my father is here', 'my mother is here', 'my neighbour is here', 'my neighbor is here', 'my dad is here', 'my mom is here', 'my mother is with me',
  'brother is here', 'sister is here', 'wife is here', 'husband is here', 'friend is here', 'neighbour is here', 'neighbor is here',
  'we are two', 'there are two of us', 'my brother is with me', 'my friend is with me', 'my wife is with me', 'my husband is with me',
  'कोई और है', 'कोई यहाँ है', 'कोई यहां है', 'मेरे साथ कोई है', 'भाई है', 'बहन है', 'पत्नी है', 'पति है', 'दोस्त है', 'पड़ोसी है',
];
const NOT_CALLED = ['not called', 'have not called', 'haven t called', 'havent called', 'has not called', 'nobody called', 'no one called', 'did not call', 'didn t call', 'not yet called', 'no one has called', 'nobody has called', 'किसी ने नहीं बुलाया', 'फोन नहीं किया', 'कॉल नहीं किया', 'नहीं बुलाया'];
const CALLED = [
  'called 108', 'i called', 'we called', 'they called', 'he called', 'she called', 'already called', 'has been called', 'have called', 'has called',
  'ambulance is on the way', 'ambulance is coming', 'ambulance called', 'called the ambulance', '108 is called', '108 called', 'someone called', 'someone has called', 'someone is calling',
  'एम्बुलेंस बुला ली', 'एंबुलेंस बुला ली', 'कॉल कर दिया', 'फोन कर दिया', 'बुला लिया', '108 पर कॉल कर दिया',
];
const AED = ['aed', 'a e d', 'defibrillator', 'defib', 'shock machine', 'एईडी', 'डिफाइब्रिलेटर'];
const TIRED = [
  'arm hurts', 'arms hurt', 'my arms hurt', 'arms are tired', 'my arms are tired', 'arms are hurting', 'my arms are hurting', 'arms are aching', 'arms ache', 'arms are sore', 'arm is tired',
  'i am tired', 'i m tired', 'im tired', 'so tired', 'too tired', 'getting tired', 'exhausted', 'can t go on', 'cannot go on', 'can t keep going', 'cannot keep going', 'can t continue',
  'थक गया', 'थक गई', 'थक रहा', 'थक रही', 'हाथ दुख', 'हाथ दर्द', 'बाजू दुख', 'थकान',
];

/** Read one caller utterance into the facts. Pure: returns a new object. */
export function noteCallerWords(f: SceneFacts, text: string, _lang: Lang): SceneFacts {
  const said = pad(text);
  const n: SceneFacts = { ...f, lastSaid: text.trim().slice(0, 160) };
  if (has(said, ALONE)) n.secondPerson = false;
  else if (has(said, OTHERS)) n.secondPerson = true;
  if (has(said, NOT_CALLED)) n.called108 = false;
  else if (has(said, CALLED)) n.called108 = true;
  if (has(said, AED)) n.aedMentioned = true;
  if (has(said, TIRED)) n.tired = true;
  return n;
}

/** What the server does by itself, from the clock and the facts, in the middle of compressions. */
export interface FlowState {
  /** Seconds of compressions so far. */
  cprSecs: number;
  asked108: boolean;
  /** When someone was last asked to take over, in ms on the server clock. */
  lastSwapAskAt: number | null;
  now: number;
  /** The voice is free: no clip, no question, nobody speaking. */
  quiet: boolean;
}

export const ASK_108_AFTER_SECS = 20;
export const SWAP_AFTER_SECS = 120;
export const SWAP_EVERY_MS = 120_000;
export type FlowAction = 'ask_108' | 'ask_swap';

/** The next thing the coach should raise on its own, or null. At most one thing at a time. */
export function dueFlowAction(f: SceneFacts, s: FlowState): FlowAction | null {
  if (!s.quiet) return null;
  if (f.called108 === null && !s.asked108 && s.cprSecs >= ASK_108_AFTER_SECS) return 'ask_108';
  const spaced = s.lastSwapAskAt === null || s.now - s.lastSwapAskAt >= SWAP_EVERY_MS;
  if (f.secondPerson !== false && spaced && (f.tired || s.cprSecs >= SWAP_AFTER_SECS)) return 'ask_swap';
  return null;
}
