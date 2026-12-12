import type { Phase } from './machine.js';
import type { Lang } from './types.js';

export interface SpeechVerdict {
  ok: boolean;
  /** The phrase that tripped it, for the ledger. */
  hit?: string;
}

const COMPRESSION_PHASES: Phase[] = ['CPR', 'CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'];

const EN_FLAG = [
  'stop', 'you can stop', 'stop pushing', 'stop now', 'take a break', 'rest', 'pause', 'let go', 'hands off',
  'turn (?:him|her|them) on (?:his|her|their) side', 'recovery position', 'roll (?:him|her|them)',
];
const EN_NEGATION = ["don't", 'don’t', 'dont', 'do not', 'never', 'without', 'not'];

const HI_FLAG_ROMAN = ['ruk jao', 'ruk jaiye', 'rukiye', 'band karo', 'band kijiye', 'dabana band', 'aaram karo'];
const HI_FLAG_NATIVE = ['करवट', 'रुक जाइए', 'रुकिए', 'बंद कीजिए', 'दबाना बंद', 'आराम'];
const HI_NEGATION_ROMAN = ['mat'];
const HI_NEGATION_NATIVE = ['मत'];

/** Latin phrases need word edges; Devanagari has no \b, so match it as plain text. */
const latin = (alts: string[]): RegExp => new RegExp(`(?<![a-z])(?:${alts.join('|')})(?![a-z])`, 'i');
const native = (alts: string[]): RegExp => new RegExp(alts.join('|'));

const EN = { flag: [latin(EN_FLAG)], neg: [latin(EN_NEGATION)] };
const HI = {
  flag: [latin(HI_FLAG_ROMAN), native(HI_FLAG_NATIVE)],
  neg: [latin(HI_NEGATION_ROMAN), native(HI_NEGATION_NATIVE)],
};

function clauses(text: string): string[] {
  return text.normalize('NFC').split(/[.,;!?।]+/).map((c) => c.trim()).filter(Boolean);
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
  const lists = lang === 'en' ? [EN] : lang === 'hi' ? [HI, EN] : [];
  for (const clause of clauses(text)) {
    for (const list of lists) {
      const hit = list.flag.map((re) => re.exec(clause)).find((m) => m);
      if (!hit) continue;
      const negated = lists.some((l) => l.neg.some((re) => re.test(clause)));
      if (!negated) return { ok: false, hit: hit[0] };
    }
  }
  return { ok: true };
}
