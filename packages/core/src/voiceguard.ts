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
  // not "Bus stop" or "stop at nothing"
  '(?<!bus )stop(?! at nothing)', 'you can stop', 'stop pushing', 'stop now', 'stopping is fine', 'cease', "that(?:'s| is) enough", 'take a break',
  'you can relax', 'you can quit', "you(?:'re| are) done", 'enough now', 'take your hands away', "it(?:'s| is) over", "needn't (?:continue|keep)", 'not necessary to (?:keep|continue)',
  // "rest your arms", but not "rest assured" or "the rest of"
  '(?<!the )rest(?! assured| of)',
  'pause', 'let go', 'hands off',
  'turn (?:the patient|him|her|them) on(?:to)? (?:his|her|their|the) side', 'recovery position',
  'roll (?:the patient|him|her|them)', 'turn (?:the patient|him|her|them) over',
  'lay (?:him|her|them) on', 'put (?:him|her|them) on (?:his|her|their) side',
  'no need to (?:push|continue|keep)', "(?:don't|do not|doesn't) need to (?:continue|keep|push)",
];
const HI_FLAG_ROMAN = [
  'ruk jao', 'ruk jaiye', 'rukiye', 'ruko', 'ruk sakte', 'ruk sakti', 'band karo', 'band kijiye', 'dabana band', 'dabaana band',
  'dabana rok', 'rok dijiye', 'rok do', 'aaram karo', 'bas karo', 'chhod do', 'chod do', 'ab mat dabaiye', 'dabana chhod', 'dabana chod',
  'haath hata', 'hath hata', 'ab zaroorat nahi', 'ab zarurat nahi',
];
const HI_FLAG_NATIVE = [
  'करवट', 'रुक जाइए', 'रुक जाओ', 'रुकिए', 'रुको', 'रुक सकते', 'रुक सकती', 'बंद कीजिए', 'दबाना बंद', 'दबाना रोक(?:िए|ें|ो)?(?![\\p{L}\\p{M}])', 'रोक दीजिए', 'रोक दो',
  // "आराम से" is "gently" and "आराम बाद में" is "rest later"; neither tells them to stop.
  'आराम(?!\\s*(?:से|बाद))', 'बस करो', 'छोड़ दो', 'अब मत दबाइए', 'दबाना छोड़', 'हाथ हटा', 'अब ज़रूरत नहीं', 'अब जरूरत नहीं',
];

/** Negation words. One only suppresses a hit when it directly governs the stop word. */
const NEGATIONS = new Set(["don't", 'dont', "won't", "can't", 'cannot', 'not', 'never', 'without', 'mat', 'मत']);
/** Words that may sit between the negation and the stop word: "do not ever stop", "please do not stop". */
const FILLERS = new Set(['dare', 'you', 'ever', 'please', 'aap', 'आप', 'bilkul', 'बिल्कुल', 'kabhi', 'कभी']);

/** Latin phrases need word edges; Devanagari has no \b, so match it as plain text (NFC, like the input). */
const latin = (alts: string[]): RegExp => new RegExp(`(?<![a-z])(?:${alts.join('|')})(?![a-z])`, 'i');
const native = (alts: string[]): RegExp => new RegExp(alts.map((a) => a.normalize('NFC')).join('|'), 'u');

const EN = [latin(EN_FLAG)];
const HI = [latin(HI_FLAG_ROMAN), native(HI_FLAG_NATIVE)];

/** Clauses, each with the clause before it when a comma (not a full stop) separated them. */
function clauses(text: string): { text: string; prev: string }[] {
  const t = text.normalize('NFC').replace(/[‘’]/g, "'");
  const out: { text: string; prev: string }[] = [];
  let prev = '';
  for (const m of t.matchAll(/([^.,;!?।]*)([.,;!?।]*)/g)) {
    const c = m[1]!.trim();
    if (!c) { if (m[2]) prev = ''; continue; }
    out.push({ text: c, prev });
    // "Never, ever stop": a comma keeps the negation in reach. A full stop does not.
    prev = /^[,;]+$/.test(m[2]!) ? c : '';
  }
  return out;
}

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * A negation governs the stop word only when it is the word right before it (allowing "ever", "please",
 * "you", "dare", and a coordinated "or pause": "do not stop or pause"). One that follows the stop word,
 * or sits a clause away, does not: "you can stop now and do not worry" and "ruk jaiye mat ghabraiye" are
 * still told to stop. Exceptions: Hindi "रुकिए मत" / "ruko mat" with "mat" ending the clause, and
 * "until I say stop" (the word is quoted, not an instruction to stop).
 */
function negated(clause: string, at: number, len: number, prev: string): boolean {
  // Hindi puts it after the verb: "रुकिए मत" ("don't stop"), but only as the last word of the clause.
  // "ruk jaiye mat ghabraiye" has more words after "mat": there it belongs to "ghabraiye".
  const after = words(clause.slice(at + len));
  if (after.length === 1 && (after[0] === 'mat' || after[0] === 'मत')) return true;
  const before = [...words(prev), ...words(clause.slice(0, at))];
  let i = before.length - 1;
  const skipFillers = () => { while (i >= 0 && FILLERS.has(before[i]!)) i--; };
  skipFillers();
  // "keep going until I say stop"
  if (i >= 0 && (before[i] === 'say' || before[i] === 'says') && before.slice(0, i).some((w) => ['until', 'till', 'unless', 'when', 'once', 'if'].includes(w))) return true;
  // "do not stop or pause": the negation reaches the second item of the list
  if (i >= 1 && (before[i] === 'or' || before[i] === 'nor')) { i -= 2; skipFillers(); }
  // "you don't need to stop", "no need to stop", "you don't have to stop": the negation sits before "need to".
  if (i >= 1 && before[i] === 'to' && (before[i - 1] === 'need' || before[i - 1] === 'have')) {
    i -= 2;
    skipFillers();
    return i >= 0 && (NEGATIONS.has(before[i]!) || before[i] === 'no');
  }
  return i >= 0 && NEGATIONS.has(before[i]!);
}

/** Phrases that straddle a comma ("बस, हो गया" / "bas, ho gaya"): checked on the whole text. */
const CROSS = [/(?<![a-z])bas ho gaya(?![a-z])/i, /बस हो गया/];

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
  // Nothing is spoken unchecked: text that is not a non-empty string cannot be verified.
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, hit: 'not_text' };
  // Hindi callers mix in English ("stop"), so Hindi checks both lists.
  const res = lang === 'en' ? EN : lang === 'hi' ? [...HI, ...EN] : [];
  for (const { text: clause, prev } of clauses(text)) {
    for (const re of res) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      for (const m of clause.matchAll(g)) {
        if (!negated(clause, m.index!, m[0].length, prev)) return { ok: false, hit: m[0] };
      }
    }
  }
  if (lang === 'hi') {
    const flat = text.normalize('NFC').replace(/[.,;!?।]+/g, ' ').replace(/\s+/g, ' ');
    for (const re of CROSS) {
      const m = re.exec(flat);
      if (m) return { ok: false, hit: m[0] };
    }
  }
  return { ok: true };
}
