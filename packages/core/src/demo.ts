import type { Phase } from './machine.js';
import type { Lang } from './types.js';

/**
 * The scripted rescue used for the live demo: a son in Chennai, his father collapsed, Tamil.
 * Each line is said a set time after the coach enters a phase; outside CPR the clock starts
 * when Naadi stops talking, like a person answering a question. The lines go through the same
 * matcher as speech, so the demo exercises the real path; only the microphone is replaced.
 */
export interface ScriptLine {
  phase: Phase;
  afterMs: number;
  text: string;
  /** English for the presenter's notes. */
  en: string;
}

export const DEMO_LANG: Lang = 'ta';

export const DEMO_SCRIPT: ScriptLine[] = [
  // The demo phone opens with Tamil chosen, so the first question is "are they responding?".
  { phase: 'ASK_RESPONSIVE', afterMs: 1500, text: 'அப்பா மூச்சு விடல', en: "Dad isn't breathing" },
  { phase: 'POSITION', afterMs: 1500, text: 'ஆமாம், கை வச்சுட்டேன்', en: "Yes, I've put my hands there" },
  { phase: 'CPR', afterMs: 14_000, text: 'எனக்கு பயமா இருக்கு', en: "I'm scared" },
  { phase: 'CPR', afterMs: 45_000, text: 'கை வலிக்குது, முடியல', en: "My arms hurt, I can't" },
  { phase: 'CONFIRM_AMBULANCE', afterMs: 1500, text: 'ஆமாம், ஆம்புலன்ஸ் வந்துடுச்சு', en: "Yes, the ambulance is here" },
];
