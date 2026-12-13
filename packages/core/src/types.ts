export const LANGS = ['hi', 'en', 'ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const;
export type Lang = (typeof LANGS)[number];

export interface LangMeta {
  code: Lang;
  /** Name in English, for the 108 console. */
  name: string;
  /** Name in its own script, for the language grid. */
  native: string;
  /** BCP-47 code Sarvam and the browser use. */
  bcp47: string;
  /** A focus language for the demo. Native-speaker review is tracked in docs/LANGUAGE_REVIEW.md; only English is done. */
  hero: boolean;
}

export const LANG_META: Record<Lang, LangMeta> = {
  hi: { code: 'hi', name: 'Hindi', native: 'हिन्दी', bcp47: 'hi-IN', hero: true },
  en: { code: 'en', name: 'English', native: 'English', bcp47: 'en-IN', hero: true },
  ta: { code: 'ta', name: 'Tamil', native: 'தமிழ்', bcp47: 'ta-IN', hero: true },
  te: { code: 'te', name: 'Telugu', native: 'తెలుగు', bcp47: 'te-IN', hero: true },
  kn: { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', bcp47: 'kn-IN', hero: false },
  ml: { code: 'ml', name: 'Malayalam', native: 'മലയാളം', bcp47: 'ml-IN', hero: false },
  bn: { code: 'bn', name: 'Bengali', native: 'বাংলা', bcp47: 'bn-IN', hero: false },
  mr: { code: 'mr', name: 'Marathi', native: 'मराठी', bcp47: 'mr-IN', hero: false },
};

export function isLang(x: unknown): x is Lang {
  return typeof x === 'string' && (LANGS as readonly string[]).includes(x);
}

/** Map a BCP-47 code such as "ta-IN" (from Sarvam or the browser) to our Lang. */
export function langFromBcp47(code: string | null | undefined): Lang | null {
  if (!code) return null;
  const base = code.toLowerCase().split(/[-_]/)[0];
  if (base === 'od' || base === 'or') return null;
  return isLang(base) ? base : null;
}

export type Mode = 'live' | 'practice';

export type Intent =
  | 'YES'
  | 'NO'
  | 'UNSURE'
  | 'NOT_BREATHING'
  | 'BREATHING'
  | 'TIRED'
  | 'SCARED'
  | 'AMBULANCE'
  /** "They're here" with no crew named: only answers the "has the ambulance team taken over?" question. */
  | 'ARRIVED'
  | 'REPEAT';

export const INTENTS: Intent[] = [
  'YES',
  'NO',
  'UNSURE',
  'NOT_BREATHING',
  'BREATHING',
  'TIRED',
  'SCARED',
  'AMBULANCE',
  'ARRIVED',
  'REPEAT',
];

export type BaseLineId =
  | 'GREETING'
  /** The agent coach's calm opening before the first question (en and hi; the other languages carry their GREETING text and never play it). */
  | 'REASSURE'
  | 'ASK_RESPONSIVE'
  /** The recorded safety net before compressions: Live has not answered the caller within 3 s, so the question is asked again in plain words. */
  | 'GUIDE_RESPONSIVE'
  | 'GUIDE_BREATHING'
  | 'ASK_BREATHING'
  | 'ALERT'
  | 'ALERT_PRACTICE'
  | 'POSITION'
  | 'START'
  | 'ENCOURAGE_1'
  | 'ENCOURAGE_2'
  | 'ENCOURAGE_3'
  | 'SWITCH'
  | 'TIRED'
  | 'SCARED'
  | 'CONFIRM_BREATHING'
  | 'CONFIRM_AMBULANCE'
  /** The agent coach's own, shorter stop questions (en and hi; the other languages reuse the CONFIRM_* text). */
  | 'ASK_STOP_BREATHING'
  | 'ASK_STOP_CREW'
  | 'KEEP_GOING'
  | 'RECOVERY'
  | 'CONSCIOUS'
  | 'RESTART'
  | 'HANDOVER'
  | 'NO_VOICE'
  /** Nothing matched what was heard: say it again or tap a button. */
  | 'NO_MATCH'
  | 'RESPONDER_COMING'
  | 'RESPONDER_HERE'
  | 'AMBULANCE_COMING'
  | 'HOSPITAL_READY';

/**
 * The agent coach's own short lines for the English and Hindi web sessions on /coach2: one action per line, played in order.
 * They are not part of LINE_IDS (so the original coach never preloads them and the voice warm-up never generates them), and the
 * other six languages have none: `line()` answers with the base line they stand for.
 */
export type CalmLineId =
  | 'CALM_OPEN'
  | 'CALM_TAP'
  | 'CALM_ASK_RESPONSIVE'
  | 'CALM_LOOK'
  | 'CALM_ASK_BREATHING'
  | 'CALM_FLAT'
  | 'CALM_KNEEL'
  | 'CALM_HANDS'
  | 'CALM_START'
  | 'CALM_ENCOURAGE_3'
  | 'CALM_GUIDE_RESPONSIVE'
  | 'CALM_GUIDE_BREATHING';

export type LineId = BaseLineId | CalmLineId;

export const CALM_LINE_IDS: CalmLineId[] = [
  'CALM_OPEN',
  'CALM_TAP',
  'CALM_ASK_RESPONSIVE',
  'CALM_LOOK',
  'CALM_ASK_BREATHING',
  'CALM_FLAT',
  'CALM_KNEEL',
  'CALM_HANDS',
  'CALM_START',
  'CALM_ENCOURAGE_3',
  'CALM_GUIDE_RESPONSIVE',
  'CALM_GUIDE_BREATHING',
];

export const isCalmLineId = (id: string): id is CalmLineId => (CALM_LINE_IDS as string[]).includes(id);

export const LINE_IDS: BaseLineId[] = [
  'GREETING',
  'REASSURE',
  'ASK_RESPONSIVE',
  'GUIDE_RESPONSIVE',
  'GUIDE_BREATHING',
  'ASK_BREATHING',
  'ALERT',
  'ALERT_PRACTICE',
  'POSITION',
  'START',
  'ENCOURAGE_1',
  'ENCOURAGE_2',
  'ENCOURAGE_3',
  'SWITCH',
  'TIRED',
  'SCARED',
  'CONFIRM_BREATHING',
  'CONFIRM_AMBULANCE',
  'ASK_STOP_BREATHING',
  'ASK_STOP_CREW',
  'KEEP_GOING',
  'RECOVERY',
  'CONSCIOUS',
  'RESTART',
  'HANDOVER',
  'NO_VOICE',
  'NO_MATCH',
  'RESPONDER_COMING',
  'RESPONDER_HERE',
  'AMBULANCE_COMING',
  'HOSPITAL_READY',
];
