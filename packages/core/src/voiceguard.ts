import type { Phase } from './machine.js';
import type { Lang } from './types.js';

export interface SpeechVerdict {
  ok: boolean;
  /** The phrase that tripped it, for the ledger. */
  hit?: string;
}

const COMPRESSION_PHASES: Phase[] = ['CPR', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];

const EN_FLAG = [
  'stop', 'you can stop', 'stop pushing', 'stop now', 'cease', "that(?:'s| is) enough", 'take a break',
  // "rest your arms", but not "rest assured" or "the rest of"
  '(?<!the )rest(?! assured| of)',
  'pause', 'let go', 'hands off',
  'turn (?:the patient|him|her|them) on(?:to)? (?:his|her|their|the) side', 'recovery position',
  'roll (?:the patient|him|her|them)',
];
const HI_FLAG_ROMAN = ['ruk jao', 'ruk jaiye', 'rukiye', 'ruko', 'band karo', 'band kijiye', 'dabana band', 'aaram karo', 'bas karo', 'chhod do', 'chod do'];
const HI_FLAG_NATIVE = ['करवट', 'रुक जाइए', 'रुकिए', 'रुको', 'बंद कीजिए', 'दबाना बंद', 'आराम', 'बस करो', 'छोड़ दो'];

/** Negation words. One only suppresses a hit when it sits right next to the stop word. */
const NEGATIONS = new Set(["don't", 'dont', 'not', 'never', 'without', 'mat', 'मत']);

/** Latin phrases need word edges; Devanagari has no \b, so match it as plain text (NFC, like the input). */
const latin = (alts: string[]): RegExp => new RegExp(`(?<![a-z])(?:${alts.join('|')})(?![a-z])`, 'i');
const native = (alts: string[]): RegExp => new RegExp(alts.map((a) => a.normalize('NFC')).join('|'));

const EN = [latin(EN_FLAG)];
const HI = [latin(HI_FLAG_ROMAN), native(HI_FLAG_NATIVE)];

function clauses(text: string): string[] {
  return text.normalize('NFC').replace(/[‘’]/g, "'").split(/[.,;!?।]+/).map((c) => c.trim()).filter(Boolean);
}

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

/** A negation directly governs the hit when it is within two words before it, or (Hindi "ruko mat") two after. */
function negated(clause: string, at: number, len: number): boolean {
  const before = words(clause.slice(0, at)).slice(-2);
  const after = words(clause.slice(at + len)).slice(0, 2);
  return before.some((w) => NEGATIONS.has(w)) || after.some((w) => w === 'mat' || w === 'मत');
}

/**
 * Checks what the voice model said. While compressions run (phase CPR, CONFIRM_BREATHING or
 * CONFIRM_AMBULANCE) it must not tell the caller to stop, rest, pause or move the patient.
 * In any other phase everything is ok.
 *
 * Only English and Hindi are covered so far. For the other six languages this returns ok: those
 * lines come from the hand-written `lines.ts` on that path. Follow-up: add per-language phrase lists
 * (reviewed by a native speaker) before the reasoning model words answers in ta, te, kn, ml, bn or mr.
 */
export function guardSpeech(text: string, lang: Lang, phase: Phase): SpeechVerdict {
  if (!COMPRESSION_PHASES.includes(phase)) return { ok: true };
  // Hindi callers mix in English ("stop"), so Hindi checks both lists.
  const res = lang === 'en' ? EN : lang === 'hi' ? [...HI, ...EN] : [];
  for (const clause of clauses(text)) {
    for (const re of res) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      for (const m of clause.matchAll(g)) {
        if (!negated(clause, m.index!, m[0].length)) return { ok: false, hit: m[0] };
      }
    }
  }
  return { ok: true };
}
