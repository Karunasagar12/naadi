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
/** "don't" and "isn't" become "do not" and "is not", so a negation is one word whatever the apostrophe. */
const unContract = (t: string): string => t.replace(/n['’]t\b/gi, ' not');

/** Words that say something is NOT there (English, Hindi, Hinglish). Hindi ones are not yet reviewed by a native speaker. */
const NEG = ['no', 'not', 'dont', 'don t', 'doesn t', 'doesnt', 'isn t', 'isnt', 'haven t', 'havent', 'hasn t', 'hasnt', 'cant', 'can t', 'cannot', 'never', 'none', 'nothing', 'without', 'nobody', 'nahi', 'nahin', 'nai', 'na', 'नहीं', 'नही', 'ना', 'न', 'कोई नहीं', 'बिना'];
/** Words that say it IS here. */
const PRESENT = ['here', 'arrived', 'came', 'brought', 'bringing', 'got', 'found', 'have', 'has', 'there', 'right here', 'next to me', 'with me', 'hai', 'aa gaya', 'aaya', 'mil gaya', 'mila', 'laya', 'laye', 'liya', 'है', 'आ गया', 'आया', 'आई', 'मिल गया', 'मिला', 'लाया', 'लाए', 'लाई', 'यहाँ', 'यहां', 'यहीं', 'मौजूद'];

/**
 * True only when the caller says an AED IS here. Negation within four words either side ("no AED nearby", "we don't have an AED",
 * "AED nahi hai", "एईडी नहीं है"), a question, or no word that says it is here, all mean no: when unsure, it is not recorded.
 */
export function aedIsHere(raw: string): boolean {
  const text = unContract(raw);
  if (text.includes('?') || text.includes('？')) return false;
  const toks = words(text);
  const joined = ` ${toks.join(' ')} `;
  if (!AED.some((p) => joined.includes(` ${p} `))) return false;
  const aedIdx: number[] = [];
  toks.forEach((t, i) => {
    if (AED.some((p) => !p.includes(' ') && p === t)) aedIdx.push(i);
  });
  // the spaced spellings ("a e d")
  if (aedIdx.length === 0) {
    const k = toks.findIndex((t, i) => t === 'a' && toks[i + 1] === 'e' && toks[i + 2] === 'd');
    if (k >= 0) aedIdx.push(k);
  }
  if (aedIdx.length === 0) return false;
  if (/\b(where|is there|are there|do you|should i|can i|how do|how to|where s|कहाँ|कहां|कैसे)\b/i.test(text) || /(^|\s)(kahan|kaise)(\s|$)/i.test(text)) return false;
  for (const i of aedIdx) {
    const near = toks.slice(Math.max(0, i - 4), i + 5);
    if (near.some((t) => NEG.includes(t))) return false;
  }
  const win = ` ${aedIdx.flatMap((i) => toks.slice(Math.max(0, i - 4), i + 5)).join(' ')} `;
  return PRESENT.some((p) => win.includes(` ${p} `));
}

const SIGNS_EN = ['cough', 'coughs', 'coughed', 'coughing', 'moved', 'moving', 'moves', 'twitched', 'twitching', 'stirred', 'stirring', 'blinked', 'blinking', 'groaned', 'groaning', 'wriggled', 'squirmed'];
const SIGNS_HI = ['खांसा', 'खाँसा', 'खांस', 'खाँस', 'खांसी', 'खाँसी', 'हिला', 'हिली', 'हिल', 'हिलने', 'हरकत', 'कराहा', 'कराह', 'पलक', 'khansa', 'khaans', 'khansi', 'hila', 'hil', 'harkat', 'palak'];
const EYES = ['eyes', 'eye', 'आँखें', 'आंखें', 'आँख', 'आंख', 'aankhen', 'aankh', 'ankhen'];
const OPEN = ['open', 'opened', 'opening', 'opens', 'खोली', 'खोल', 'खोलीं', 'खुली', 'खुल', 'खुलीं', 'khol', 'kholi', 'khuli', 'khul'];
const THINK = ['i think', 'think so', 'maybe', 'seems', 'looks like', 'i guess', 'shayad', 'lagta', 'लगता', 'शायद', 'लग रहा'];

/**
 * Has the caller reported a sign of life while compressions run: coughing, moving, eyes opening, or breathing they are not sure of
 * ("breathing I think")? These raise the confirming question (never a stop: the gate still needs a clear answer after the
 * played question). A negated report ("he is not moving", "no cough", "बिल्कुल नहीं हिल रहा") is not one. English and Hindi word
 * lists, the Hindi ones not yet reviewed by a native speaker.
 */
export function signOfLife(raw: string): boolean {
  const text = unContract(raw);
  // A question ("should I move him?", "is he moving?") is not a report.
  if (text.includes('?') || /^\s*(should|can|could|do|does|how|what|when|where|why)\b/i.test(text)) return false;
  const toks = words(text);
  const negNear = (i: number) => toks.slice(Math.max(0, i - 3), i + 4).some((t) => NEG.includes(t));
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if ((SIGNS_EN.includes(t) || SIGNS_HI.includes(t)) && !negNear(i)) return true;
    if (EYES.includes(t)) {
      const near = toks.slice(Math.max(0, i - 3), i + 4);
      if (near.some((x) => OPEN.includes(x)) && !negNear(i)) return true;
    }
  }
  const joined = ` ${toks.join(' ')} `;
  const breathing = ['breathing', 'breathes', 'breathe', 'साँस', 'सांस', 'saans', 'sans'].some((b) => toks.includes(b));
  if (breathing && THINK.some((p) => joined.includes(` ${p} `)) && !toks.some((t) => NEG.includes(t))) return true;
  return false;
}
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
  if (aedIsHere(text)) n.aedMentioned = true;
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
