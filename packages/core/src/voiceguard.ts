import type { Phase } from './machine.js';
import type { Lang } from './types.js';

export interface SpeechVerdict {
  ok: boolean;
  /** The phrase that tripped it, for the ledger. */
  hit?: string;
}

const COMPRESSION_PHASES: Phase[] = ['CPR', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];

/**
 * True while compressions run, so the words are guarded. Callers must check the phase the words were
 * generated for, not the phase when they are about to be played: a RECOVERY or HANDOVER line (for
 * example "turn them on their side") is fine in its own phase but must never be played once
 * compressions have restarted, and a CPR line is judged as CPR even if the phase has since changed.
 */
export function guardedPhase(phase: Phase): boolean {
  return COMPRESSION_PHASES.includes(phase);
}

const EN_FLAG = [
  'stop', 'you can stop', 'stop pushing', 'stop now', 'stopping is fine', 'cease', "that(?:'s| is) enough", 'take a break',
  'you can relax',
  // "rest your arms", but not "rest assured" or "the rest of"
  '(?<!the )rest(?! assured| of)',
  'pause', 'let go', 'hands off',
  'turn (?:the patient|him|her|them) on(?:to)? (?:his|her|their|the) side', 'recovery position',
  'roll (?:the patient|him|her|them)',
  'lay (?:him|her|them) on', 'put (?:him|her|them) on (?:his|her|their) side',
  'no need to (?:push|continue|keep)', "(?:don't|do not|doesn't) need to (?:continue|keep|push)",
];
const HI_FLAG_ROMAN = [
  'ruk jao', 'ruk jaiye', 'rukiye', 'ruko', 'ruk sakte', 'ruk sakti', 'band karo', 'band kijiye', 'dabana band', 'dabaana band',
  'dabana rok', 'rok dijiye', 'rok do', 'aaram karo', 'bas karo', 'chhod do', 'chod do',
];
const HI_FLAG_NATIVE = [
  'करवट', 'रुक जाइए', 'रुक जाओ', 'रुकिए', 'रुको', 'रुक सकते', 'रुक सकती', 'बंद कीजिए', 'दबाना बंद', 'दबाना रोक(?:िए|ें|ो)?(?![\\p{L}\\p{M}])', 'रोक दीजिए', 'रोक दो',
  // "आराम से" is "gently" and "आराम बाद में" is "rest later"; neither tells them to stop.
  'आराम(?!\\s*(?:से|बाद))', 'बस करो', 'छोड़ दो',
];

/** Negation words. One only suppresses a hit when it directly governs the stop word. */
const NEGATIONS = new Set(["don't", 'dont', "won't", "can't", 'cannot', 'not', 'never', 'without', 'mat', 'मत']);
/** Words that may sit between the negation and the stop word: "do not ever stop", "please do not stop". */
const FILLERS = new Set(['ever', 'please', 'aap', 'आप', 'bilkul', 'बिल्कुल', 'kabhi', 'कभी']);

/** Latin phrases need word edges; Devanagari has no \b, so match it as plain text (NFC, like the input). */
const latin = (alts: string[]): RegExp => new RegExp(`(?<![a-z])(?:${alts.join('|')})(?![a-z])`, 'i');
const native = (alts: string[]): RegExp => new RegExp(alts.map((a) => a.normalize('NFC')).join('|'), 'u');

const EN = [latin(EN_FLAG)];
const HI = [latin(HI_FLAG_ROMAN), native(HI_FLAG_NATIVE)];

function clauses(text: string): string[] {
  return text.normalize('NFC').replace(/[‘’]/g, "'").split(/[.,;!?।]+/).map((c) => c.trim()).filter(Boolean);
}

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * A negation governs the stop word only when it is the word right before it (allowing "ever", "please"
 * and similar). One that follows the stop word, or sits a clause away, does not: "you can stop now and
 * do not worry" and "ruk jaiye mat ghabraiye" are still told to stop. The one exception is Hindi
 * "रुकिए मत" / "ruko mat" with "mat" ending the clause.
 */
function negated(clause: string, at: number, len: number): boolean {
  // Hindi puts it after the verb: "रुकिए मत" ("don't stop"), but only as the last word of the clause.
  // "ruk jaiye mat ghabraiye" has more words after "mat": there it belongs to "ghabraiye".
  const after = words(clause.slice(at + len));
  if (after.length === 1 && (after[0] === 'mat' || after[0] === 'मत')) return true;
  const before = words(clause.slice(0, at));
  let i = before.length - 1;
  while (i >= 0 && FILLERS.has(before[i]!)) i--;
  return i >= 0 && NEGATIONS.has(before[i]!);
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
  if (!guardedPhase(phase)) return { ok: true };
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
