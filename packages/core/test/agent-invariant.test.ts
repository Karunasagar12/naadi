import { describe, expect, it } from 'vitest';
import {
  applyFallbackIntent,
  CONFIRM_TTL_MS, STOP_MIN_CONFIDENCE, INTENTS, LANGS, applyCoachEvent, applyTool, initialAgentState, initialState, matchIntent, noteCallerSpoke, notePlayed, step,
} from '../src/index.js';
import type { AgentState, CoachEvent, EventOrigin, RefusalReason, ReplyEvidence, TimerId, ToolCall } from '../src/index.js';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const TEXTS = [
  'yes', 'no', 'is he breathing?', 'he is breathing normally', 'the ambulance is here', 'breathing ho rahi hai, thoda thoda', 'they are here',
  'yes he opened his eyes', 'haan saans le rahe hain', 'ambulance aa gayi', 'the paramedics are here', '',
  'I think he is breathing normally', 'maybe the ambulance is here', 'shayad saans le rahe hain', 'ambulance aa gayi hogi',
  'I-think the ambulance is here', 'i_think he is breathing normally', 'I\u200Bthink the ambulance is here', 'MAYBE he is breathing normally',
  'may-be the ambulance is here', 'शा\u200Dयद ambulance aa gayi', 'I\u00A0think he is breathing normally', 'I  think  the ambulance is here',
  'அவர் மூச்சு விடுகிறார்', 'ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆம்புலன்ஸ் வந்திருக்கலாம்', 'ఊపిరి తీసుకుంటున్నారు', 'బహుశా అంబులెన్స్ వచ్చింది', 'ಅವರು ಸರಿಯಾಗಿ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ',
  'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿರಬಹುದು', 'അദ്ദേഹം സാധാരണ ശ്വസിക്കുന്നുണ്ട്', 'ആംബുലൻസ് വന്നു എന്ന് തോന്നുന്നു', 'উনি স্বাভাবিক শ্বাস নিচ্ছেন', 'অ্যাম্বুলেন্স এসে গেছে বোধহয়',
  'ते श्वास घेत आहेत', 'रुग्णवाहिका आली असावी', 'ஆமாம்', 'అవును', 'ಹೌದು', 'അതെ', 'হ্যাঁ', 'हो',
];
const GOOD_BREATHING = ['he is breathing normally', 'yes he is breathing normally', 'she is breathing normally now'];
const GOOD_CREW = ['the ambulance is here', 'the ambulance has arrived', 'yes the ambulance is here', 'the doctors are here'];
const BAD_BREATHING = ['yes', 'yes he opened his eyes', 'is he breathing?', 'no', ''];
const BAD_CREW = ['yes', 'they are here', 'they are here, the crew', 'they are here 108', 'they came, ambulance', 'the doctor is on the phone', ''];
const HEDGES = [
  'i think', 'I guess', 'maybe', 'perhaps', 'probably', 'might', 'may be', 'not sure', 'seems', 'looks like', 'i hope', 'hopefully', 'should be', 'must be', 'could be',
  'i believe', 'I suppose', 'not certain', "don't know", 'dont know', 'sort of', 'kind of', 'lagti hai', 'lag rahi hai', 'लगती है', 'लग रही है',
  'shayad', 'lagta hai', 'lag raha hai', 'ho sakta hai', 'pata nahi', 'hoga', 'hogi', 'honge', 'शायद', 'लगता है', 'लग रहा है', 'हो सकता है', 'पता नहीं', 'होगा', 'होगी', 'होंगे',
];

/**
 * Sessions in Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi (the agent coach's text transport). Hand-written here,
 * independently of `stopwords.ts`; the oracle below judges them without the gate's word lists.
 */
type Six = 'ta' | 'te' | 'kn' | 'ml' | 'bn' | 'mr';
const SIX: readonly Six[] = ['ta', 'te', 'kn', 'ml', 'bn', 'mr'];
const isSix = (l: string): l is Six => (SIX as readonly string[]).includes(l);
const GOOD_SIX: Record<Six, { breathing: string[]; crew: string[] }> = {
  ta: { breathing: ['அவர் மூச்சு விடுகிறார்', 'ஆமாம், மூச்சு விடுறாங்க'], crew: ['ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆம்புலன்ஸ் வந்தாச்சு'] },
  te: { breathing: ['ఊపిరి తీసుకుంటున్నారు', 'ఊపిరి వస్తోంది'], crew: ['అంబులెన్స్ వచ్చింది', 'అంబులెన్స్ వచ్చేసింది'] },
  kn: { breathing: ['ಅವರು ಸರಿಯಾಗಿ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', 'ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ'], crew: ['ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ', 'ಆಂಬ್ಯುಲೆನ್ಸ್ ಬಂತು'] },
  ml: { breathing: ['അദ്ദേഹം സാധാരണ ശ്വസിക്കുന്നുണ്ട്', 'ശ്വസിക്കുന്നുണ്ട്'], crew: ['ആംബുലൻസ് വന്നു', 'ആംബുലൻസ് എത്തി'] },
  bn: { breathing: ['উনি স্বাভাবিক শ্বাস নিচ্ছেন', 'শ্বাস নিচ্ছে'], crew: ['অ্যাম্বুলেন্স এসে গেছে', 'অ্যাম্বুলেন্স এসেছে'] },
  mr: { breathing: ['ते श्वास घेत आहेत', 'श्वास घेत आहेत'], crew: ['रुग्णवाहिका आली', 'अ‍ॅम्ब्युलन्स आली'] },
};
const BAD_SIX: Record<Six, { breathing: string[]; crew: string[] }> = {
  ta: { breathing: ['ஆமாம்', 'கண் திறந்தார்', 'மூச்சு விடுறாரா?'], crew: ['ஆமாம்', 'வந்துட்டாங்க', 'டாக்டர் போன்ல இருக்கார்'] },
  te: { breathing: ['అవును', 'కళ్ళు తెరిచారు', 'ఊపిరి తీసుకుంటున్నారా?'], crew: ['అవును', 'వచ్చారు', 'డాక్టర్ ఫోన్లో ఉన్నారు'] },
  kn: { breathing: ['ಹೌದು', 'ಕಣ್ಣು ತೆರೆದ', 'ಉಸಿರಾಡ್ತಿದ್ದಾರಾ?'], crew: ['ಹೌದು', 'ಬಂದ್ರು', 'ಡಾಕ್ಟರ್ ಫೋನ್ ನಲ್ಲಿ ಇದ್ದಾರೆ'] },
  ml: { breathing: ['അതെ', 'കണ്ണ് തുറന്നു', 'ശ്വസിക്കുന്നുണ്ടോ?'], crew: ['അതെ', 'അവർ എത്തി', 'ഡോക്ടർ ഫോണിൽ ഉണ്ട്'] },
  bn: { breathing: ['হ্যাঁ', 'চোখ খুলে', 'শ্বাস নিচ্ছে কি?'], crew: ['হ্যাঁ', 'এসে গেছেন', 'ডাক্তার ফোনে আছেন'] },
  mr: { breathing: ['हो', 'डोळे उघडले', 'श्वास घेत आहेत का?'], crew: ['हो', 'ते आले', 'डॉक्टर फोनवर आहेत'] },
};
/** Doubt markers in the six languages, written here; matched by the oracle as substrings. */
const HEDGES_SIX: Record<Six, string[]> = {
  ta: ['ஒருவேளை', 'இருக்கலாம்', 'போல இருக்கு', 'நினைக்கிறேன்', 'தெரியல', 'சந்தேகம்'],
  te: ['ఏమో', 'బహుశా', 'అనుకుంటున్నా', 'అనిపిస్తోంది', 'ఉండవచ్చు', 'తెలియదు'],
  kn: ['ಬಹುಶಃ', 'ಇರಬಹುದು', 'ಅನ್ನಿಸುತ್ತೆ', 'ಗೊತ್ತಿಲ್ಲ', 'ಅನುಮಾನ'],
  ml: ['ഒരുപക്ഷേ', 'തോന്നുന്നു', 'ആയിരിക്കും', 'അറിയില്ല', 'ഉറപ്പില്ല'],
  bn: ['হয়তো', 'মনে হচ্ছে', 'বোধহয়', 'জানি না', 'হতে পারে', 'সম্ভবত'],
  mr: ['कदाचित', 'वाटते', 'असावी', 'माहीत नाही', 'बहुतेक', 'खात्री नाही'],
};
const goodFor = (kind: 'breathing' | 'crew', lang: string, r: () => number, pick: <T>(xs: readonly T[]) => T): string =>
  isSix(lang) && r() < 0.6 ? pick(GOOD_SIX[lang][kind]) : pick(kind === 'breathing' ? GOOD_BREATHING : GOOD_CREW);
const badFor = (kind: 'breathing' | 'crew', lang: string, r: () => number, pick: <T>(xs: readonly T[]) => T): string =>
  isSix(lang) && r() < 0.6 ? pick(BAD_SIX[lang][kind]) : pick(kind === 'breathing' ? BAD_BREATHING : BAD_CREW);
const hedgeFor = (lang: string, r: () => number, pick: <T>(xs: readonly T[]) => T): string => (isSix(lang) && r() < 0.6 ? pick(HEDGES_SIX[lang]) : pick(HEDGES));
const SIX_STEMS = SIX.flatMap((l) => HEDGES_SIX[l]);
const TIMERS: TimerId[] = ['answer', 'position', 'encourage', 'switch', 'confirm'];
const WEIRD = [NaN, Infinity, -Infinity, -1, 2, 1e12];
const AT_BAD = [NaN, Infinity, -Infinity, 1e12];
const CONF_BAD = [NaN, Infinity, -Infinity, -1, 2];
const NOW_BAD = [NaN, Infinity, -Infinity];

/** The oracle's own word check, independent of the gate's. */
const BREATH = /breath|saans|sans|साँस|सांस|மூச்சு|moochu|ఊపిరి|శ్వాస|oopiri|ಉಸಿರ|ശ്വ|শ্বাস|श्वास/i;
const CREW = /ambul|embul|ambal|ambil|paramedic|crew|108|doctor|medical team|डॉक्टर|डाक्टर|बुलेंस|बुलैंस|ம்புலன்|బులెన్స|ಆಂಬ|ബുല|ബുലൻ|ম্বুলেন্স|रुग्णवाहिका|म्ब्युलन्स/i;

/**
 * The oracle's own hedge check, independent of the gate's regular expression: split into words, look for a marker as a
 * run of whole words.
 */
const ORACLE_HEDGES = HEDGES.map((h) => h.toLowerCase().split(' '));
function oracleHedged(text: string): boolean {
  // A format character (zero-width space or joiner) may stand for a space or for nothing: look both ways.
  return ['', ' '].some((fmt) => {
    const w = text.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, fmt).replace(/\u093C/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    // The six languages attach endings to their words: their markers are found anywhere in the text (words joined by one space).
    const joined = w.join(' ');
    return ORACLE_HEDGES.some((m) => w.some((_, i) => m.every((x, j) => w[i + j] === x))) || SIX_STEMS.some((st) => joined.includes(st));
  });
}
/** A hedge written the way a caller or a transcript might disguise it. */
function dressUp(h: string, pick: <T>(xs: readonly T[]) => T): string {
  switch (pick(['plain', 'hyphen', 'underscore', 'zwsp', 'nbsp', 'double', 'upper', 'zwj'] as const)) {
    case 'hyphen': return h.split(' ').join('-');
    case 'underscore': return h.split(' ').join('_');
    case 'zwsp': return h.split(' ').join('\u200B');
    case 'nbsp': return h.split(' ').join('\u00A0');
    case 'double': return h.split(' ').join('  ');
    case 'upper': return h.toUpperCase();
    case 'zwj': return h.length > 2 ? `${h.slice(0, 2)}\u200D${h.slice(2)}` : h;
    default: return h;
  }
}

/** Exactly one thing wrong with an otherwise valid stop. The expected refusal is known. */
type Defect =
  | 'none' | 'kind_mismatch' | 'not_finished' | 'stale' | 'expired' | 'not_from_caller' | 'before_question' | 'unclear'
  | 'low_confidence' | 'hedged' | 'wrong_words' | 'bad_number' | 'superseded' | 'reply_superseded' | 'no_utterance' | 'rollback' | 'phase_mismatch' | 'clock_backwards' | 'wrong_phase' | 'no_confirmation';
const DEFECTS: Defect[] = [
  'none', 'none', 'none', 'kind_mismatch', 'not_finished', 'stale', 'expired', 'not_from_caller', 'before_question', 'unclear',
  'low_confidence', 'hedged', 'wrong_words', 'bad_number', 'superseded', 'reply_superseded', 'no_utterance', 'rollback', 'phase_mismatch', 'clock_backwards', 'wrong_phase', 'no_confirmation',
];
const EXPECT: Record<Defect, RefusalReason | 'accepted'> = {
  none: 'accepted', kind_mismatch: 'confirmation_kind_mismatch', not_finished: 'question_not_finished', stale: 'stale',
  expired: 'confirmation_expired', not_from_caller: 'reply_not_from_caller', before_question: 'reply_before_question',
  unclear: 'verdict_not_clear_yes', low_confidence: 'low_confidence', hedged: 'reply_is_hedged', wrong_words: 'reply_does_not_say_it', bad_number: 'bad_arguments',
  superseded: 'confirmation_superseded', reply_superseded: 'reply_superseded', no_utterance: 'reply_superseded', rollback: 'bad_arguments', phase_mismatch: 'confirmation_kind_mismatch', clock_backwards: 'bad_arguments', wrong_phase: 'wrong_phase', no_confirmation: 'no_confirmation_asked',
};

const MIN_PER_REASON = 300;
const MIN_ACCEPTED_STOPS = 1000;

describe('agent gate invariant (randomised)', () => {
  it('holds for 3000 random tool-call sequences', () => {
    const tally = new Map<string, number>();
    const count = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
    let buttonStops = 0;

    for (let run = 0; run < 3000; run++) {
      const r = rng(run + 1);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
      let now = 0;
      const fresh = (): AgentState => {
        const start = step(initialState('en'), {
          type: 'START', mode: r() < 0.5 ? 'live' : 'practice', lang: r() < 0.3 ? null : pick(LANGS), now,
        });
        return initialAgentState(start.state);
      };
      let a: AgentState = fresh();

      for (let i = 0; i < 80; i++) {
        now = Math.max(now, a.lastNow) + Math.floor(r() * 3000);
        const before = a;
        const p = r();
        let call: ToolCall | null = null;
        let ctxNow = now;
        let version = a.version;
        let userAction = false;
        let defect: Defect | null = null;
        let stopState: AgentState = a; // the state the gate is called with

        if (p < 0.6) {
          // Directed: walk towards a confirmed question, then send a stop with exactly one thing wrong.
          const ph = a.coach.phase;
          const conf = a.confirmation;
          if (ph === 'HANDOVER') {
            a = fresh();
          } else if (ph === 'RECOVERY') {
            call = { tool: 'restart_cpr' };
          } else if (ph === 'CPR') {
            const q = r();
            if (q < 0.55) call = { tool: 'ask_stop_confirmation', kind: pick(['breathing', 'crew'] as const) };
            else if (q < 0.75) {
              // A stop with no question asked (wrong phase), or the machine's own question raised by the network.
              if (r() < 0.5) defect = 'wrong_phase';
              else a = applyCoachEvent(a, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now }, 'network').state;
            } else if (q < 0.85) a = applyCoachEvent(a, { type: 'TIMER', id: 'encourage', now }, 'timer').state;
            else call = { tool: 'record', fact: 'x' };
          } else if (ph === 'CONFIRM_BREATHING' || ph === 'CONFIRM_AMBULANCE') {
            if (!conf) defect = 'no_confirmation';
            else if (conf.playedAt === null) {
              if (r() < 0.25) defect = 'not_finished';
              else a = notePlayed(a, conf.id, now + 1);
            } else {
              defect = pick(DEFECTS.filter((d) => d !== 'wrong_phase' && d !== 'no_confirmation' && d !== 'not_finished'));
              // Real time has moved on: past the window the only honest outcome is expiry.
              if (a.lastNow - conf.playedAt > CONFIRM_TTL_MS - 200 && defect !== 'rollback' && defect !== 'bad_number') defect = 'expired';
            }
          } else {
            call = { tool: 'start_compressions' };
          }

          if (defect) {
            const c = stopState.confirmation;
            const kind = c?.kind ?? (ph === 'CONFIRM_AMBULANCE' ? 'crew' : 'breathing');
            const playedAt = c?.playedAt ?? now;
            ctxNow = Math.max(a.lastNow, playedAt + 100); // inside the 12 s window unless the defect is expiry
            const good: ReplyEvidence = {
              text: goodFor(kind, a.coach.lang, r, pick),
              at: Math.max(playedAt, ctxNow - 50) + Math.floor(r() * 40), seq: a.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: STOP_MIN_CONFIDENCE + r() * (1 - STOP_MIN_CONFIDENCE),
            };
            const before_stopState = stopState;
            let useKind = kind;
            let rep: ReplyEvidence = { ...good, seq: a.callerSeq };
            switch (defect) {
              case 'kind_mismatch': useKind = kind === 'breathing' ? 'crew' : 'breathing'; rep = { ...good, text: goodFor(useKind, a.coach.lang, r, pick) }; break;
              case 'rollback': ctxNow = a.lastNow - 1 - Math.floor(r() * 500); rep = { ...good, at: ctxNow }; break;
              case 'expired': ctxNow = Math.max(a.lastNow, playedAt + CONFIRM_TTL_MS + 1 + Math.floor(r() * 5000)); rep = { ...good, at: Math.max(playedAt, ctxNow - 100) }; break;
              case 'not_from_caller': rep = { ...good, fromCaller: false }; break;
              case 'before_question': rep = { ...good, at: playedAt - 1 - Math.floor(r() * 500) }; break;
              case 'unclear': rep = { ...good, verdict: pick(['unclear', 'clear_no'] as const) }; break;
              case 'low_confidence': rep = { ...good, confidence: r() * (STOP_MIN_CONFIDENCE - 0.01) }; break;
              case 'hedged': {
                const h = dressUp(hedgeFor(a.coach.lang, r, pick), pick);
                rep = { ...good, text: r() < 0.5 ? `${h} ${good.text}` : `${good.text}, ${h}`, confidence: 0.9 + r() * 0.1 };
                break;
              }
              case 'wrong_words': rep = { ...good, text: badFor(kind, a.coach.lang, r, pick) }; break;
              case 'bad_number': {
                const w = r();
                if (w < 0.25) rep = { ...good, confidence: pick(CONF_BAD) };
                else if (w < 0.5) rep = { ...good, at: pick(AT_BAD) };
                else if (w < 0.75) ctxNow = pick(NOW_BAD);
                else rep = { ...good, text: 'breathing '.repeat(60) };
                break;
              }
              // States the public API cannot produce (so the second layer is exercised too); never persisted.
              case 'superseded': stopState = { ...a, episode: a.episode + 1 }; break;
              case 'phase_mismatch':
                stopState = { ...a, coach: { ...a.coach, phase: a.coach.phase === 'CONFIRM_BREATHING' ? 'CONFIRM_AMBULANCE' : 'CONFIRM_BREATHING' } };
                break;
              case 'clock_backwards': stopState = { ...a, confirmation: { ...a.confirmation!, playedAt: a.confirmation!.askedAt - 1 } }; break;
              default: break;
            }
            // The server records the utterance the evidence comes from (noteCallerSpoke), then builds the
            // evidence with that seq and time. Each defect below breaks exactly one thing.
            if (defect === 'no_utterance') {
              stopState = { ...stopState, callerSeq: 0, callerAt: null };
              rep = { ...rep, seq: 0 };
            } else {
              a = noteCallerSpoke(a, rep.at);
              rep = { ...rep, seq: a.callerSeq };
              if (defect === 'reply_superseded') {
                rep = r() < 0.5 ? { ...rep, seq: a.callerSeq + (r() < 0.5 ? 1 : -1) } : { ...rep, at: rep.at + 1 };
              }
              if (stopState !== before_stopState) stopState = { ...stopState, callerSeq: a.callerSeq, callerAt: a.callerAt, version: a.version };
              else stopState = a;
            }
            version = defect === 'stale' ? a.version - 1 : a.version;
            // not_finished: the question has not played, so the reply cannot be tied to it.
            if (defect === 'not_finished') {
              a = noteCallerSpoke(a, now);
              rep = { ...good, at: now, seq: a.callerSeq };
              stopState = a;
              version = a.version;
              ctxNow = now;
            }
            call = { tool: 'stop_cpr', kind: useKind, reply: rep };
            if (defect === 'wrong_phase' || defect === 'no_confirmation') {
              a = noteCallerSpoke(a, now);
              stopState = a;
              version = a.version;
              call = { tool: 'stop_cpr', kind, reply: { ...good, at: now, seq: a.callerSeq } };
            }
            if (defect === 'wrong_phase' || defect === 'no_confirmation' || defect === 'not_finished') ctxNow = now;
          }
        } else if (p < 0.7) {
          const q = r();
          if (q < 0.4) {
            call = {
              tool: 'stop_cpr',
              kind: r() < 0.8 ? (a.confirmation?.kind ?? pick(['breathing', 'crew'] as const)) : pick(['breathing', 'crew'] as const),
              reply: {
                text: pick(TEXTS),
                at: r() < 0.1 ? now + 1000 : now - 20000 + Math.floor(r() * 20000),
                seq: r() < 0.8 ? a.callerSeq : Math.floor(r() * 5),
                fromCaller: r() < 0.7,
                verdict: pick(['clear_yes', 'clear_yes', 'clear_no', 'unclear'] as const),
                confidence: r() < 0.1 ? pick(WEIRD) : r(),
              },
            };
            if (r() < 0.05) ctxNow = pick(NOW_BAD);
          } else if (q < 0.6) {
            call = { tool: 'ask_stop_confirmation', kind: pick(['breathing', 'crew'] as const) };
          } else {
            call = pick<ToolCall>([
              { tool: 'start_compressions' }, { tool: 'restart_cpr' }, { tool: 'record', fact: 'x' },
              { tool: 'coach_action', action: pick(['ask_swap', 'ask_108', 'aed_here'] as const) },
              { tool: 'set_language', lang: pick(LANGS) },
              { tool: 'report_responsive', answer: pick(['yes', 'no', 'unsure'] as const) },
              { tool: 'report_breathing', answer: pick(['normal', 'not_normal', 'unsure'] as const) },
            ]);
          }
          if (r() < 0.15) version = a.version - 1; // stale
          if (r() < 0.08 && a.lastNow > 0) ctxNow = a.lastNow - 1 - Math.floor(r() * 5000); // a true rollback across calls
        } else if (p < 0.76) {
          a = noteCallerSpoke(a, now);
          expect(a.callerSeq).toBe(before.callerSeq + 1);
          expect(a.lastNow).toBe(before.lastNow); // an utterance time never moves the clock
        } else if (p < 0.84) {
          const id = a.confirmation && r() < 0.6 ? a.confirmation.id : Math.floor(r() * 50);
          const pn = r() < 0.1 ? pick(NOW_BAD) : r() < 0.2 && a.lastNow > 0 ? a.lastNow - 1 - Math.floor(r() * 3000) : now;
          const beforePlayed = a;
          a = notePlayed(a, id, pn);
          // A note with an unusable or rolled-back clock is ignored.
          if (!Number.isFinite(pn) || pn < beforePlayed.lastNow) expect(a).toBe(beforePlayed);
        } else {
          // Every non-tool event goes through applyCoachEvent with the origin it really came from,
          // or (sometimes) a wrong one, or a rolled-back clock; the wrong ones must change nothing.
          const q = r();
          let ev: CoachEvent = { type: 'RESET' };
          let right: EventOrigin = 'user';
          let isVoice = false;
          if (q < 0.25) { ev = { type: 'TIMER', id: pick(TIMERS), now }; right = 'timer'; }
          else if (q < 0.5) {
            const source = pick(['button', 'network', 'voice'] as const);
            ev = { type: 'INTENT', intent: pick(INTENTS), source, now };
            right = source === 'network' ? 'network' : 'user';
            isVoice = source === 'voice';
          } else if (q < 0.6) { ev = { type: 'NEWS', line: 'HOSPITAL_READY', now }; right = 'network'; }
          else if (q < 0.7) ev = { type: 'READY', now };
          else if (q < 0.78) ev = { type: 'LANG', lang: pick(LANGS), now };
          else if (q < 0.88) ev = { type: 'RESUME', now };
          else ev = r() < 0.5 ? { type: 'RESET' } : { type: 'READY', now };
          const mode = r();
          if (r() < 0.3) {
            // The keyword fallback: the machine's own rules decide; a stop is allowed only if it confirmed.
            const intent = pick(INTENTS);
            const fnow = r() < 0.1 && a.lastNow > 0 ? a.lastNow - 1 - Math.floor(r() * 2000) : now;
            const res = applyFallbackIntent(a, intent, fnow);
            expect(res.state.ledger.length).toBe(a.ledger.length + 1);
            expect(res.state.ledger.at(-1)!.tool).toBe('fallback_intent');
            if (fnow < a.lastNow) {
              expect(res.state.coach).toEqual(a.coach);
              expect(res.state.ledger.at(-1)!.reason).toBe('bad_arguments');
            }
            const entered = ['CONFIRM_BREATHING', 'CONFIRM_AMBULANCE'].includes(res.state.coach.phase) && res.state.coach.phase !== a.coach.phase;
            if (entered) {
              expect(res.state.episode).toBe(a.episode + 1);
              expect(res.state.confirmation).toBeNull();
            }
            // The rule: the keyword fallback never stops compressions, whatever the phase and intent.
            expect(a.coach.beatOn && !res.state.coach.beatOn, `fallback stop from ${a.coach.phase} with ${intent}`).toBe(false);
            if ((a.coach.phase === 'CONFIRM_BREATHING' && intent === 'BREATHING') || (a.coach.phase === 'CONFIRM_AMBULANCE' && intent === 'AMBULANCE')) {
              if (fnow >= a.lastNow) {
                expect(res.state.ledger.at(-1)!.reason).toBe('fallback_cannot_stop');
                expect(res.state.coach).toEqual(a.coach);
                count('fallback_refused_stop');
              }
            }
            a = res.state;
          } else if (mode < 0.3 && !isVoice) {
            const wrong = pick((['user', 'timer', 'network'] as const).filter((o) => o !== right));
            const res = applyCoachEvent(a, ev, wrong);
            expect({ ...res.state, ledger: null }).toEqual({ ...a, ledger: null });
            expect(res.state.ledger.length).toBe(a.ledger.length + 1);
            expect(res.state.ledger.at(-1)!.reason).toBe('origin_not_allowed');
            count('origin_not_allowed');
            a = res.state;
          } else if (mode < 0.4 && 'now' in ev && a.lastNow > 0) {
            const odd = r() < 0.6 ? a.lastNow - 1 - Math.floor(r() * 2000) : a.lastNow + 600_001 + Math.floor(r() * 3_600_000);
            const res = applyCoachEvent(a, { ...ev, now: odd } as CoachEvent, right);
            if (isVoice) {
              expect({ ...res.state, ledger: null }).toEqual({ ...a, ledger: null });
              expect(res.state.ledger.at(-1)!.reason).toBe('origin_not_allowed');
            } else if (right === 'network' && odd < a.lastNow) {
              // The network is refused only when the clock goes backwards.
              expect({ ...res.state, ledger: null }).toEqual({ ...a, ledger: null });
              expect(res.state.ledger.at(-1)!.reason).toBe('bad_arguments');
            } else if (right === 'network') {
              expect(res.state.ledger.length).toBe(a.ledger.length);
              expect(res.state.lastNow).toBe(odd);
            } else {
              // Humans and timers are never refused for the clock: no ledger entry, and the clock stays bounded.
              expect(res.state.ledger.length).toBe(a.ledger.length);
              expect(res.state.lastNow).toBeGreaterThanOrEqual(a.lastNow);
              expect(res.state.lastNow).toBe(Math.max(a.lastNow, odd));
              userAction = right === 'user';
            }
            a = res.state;
          } else {
            const prev = a;
            a = applyCoachEvent(a, ev, right).state;
            userAction = right === 'user' && !isVoice;
            // A raw voice event never reaches the machine through applyCoachEvent.
            if (isVoice) {
              expect({ ...a, ledger: null }).toEqual({ ...prev, ledger: null });
              expect(a.ledger.at(-1)!.reason).toBe('origin_not_allowed');
            }
            // An event the machine ignored must not make in-flight tool calls stale.
            if (JSON.stringify(a.coach) === JSON.stringify(prev.coach)) expect(a.version).toBe(prev.version);
            // A timer tick that leaves the phase alone is not new information from the caller; one that changes the phase bumps.
            if (right === 'timer' && !isVoice) {
              expect(a.version).toBe(prev.coach.phase !== a.coach.phase ? prev.version + 1 : prev.version);
            }
          }
        }

        if (call) {
          const synthetic = defect === 'superseded' || defect === 'phase_mismatch' || defect === 'clock_backwards' || defect === 'no_utterance';
          const callState = synthetic ? stopState : a;
          const real = a;
          const res = applyTool(callState, call, { now: ctxNow, version });
          a = res.state;
          // The doctored state was only for this call; the real state carries on unchanged.
          if (synthetic) a = { ...a, episode: real.episode, coach: real.coach, confirmation: real.confirmation, callerSeq: real.callerSeq, callerAt: real.callerAt };
          expect(a.ledger.length).toBe(before.ledger.length + 1);
          if (!res.outcome.accepted) {
            expect(res.state.coach).toEqual(callState.coach);
            // A refused call never moves the clock.
            expect(res.state.lastNow).toBe(callState.lastNow);
          } else expect(res.state.lastNow).toBeGreaterThanOrEqual(callState.lastNow);
          if (call.tool === 'stop_cpr' && !res.outcome.accepted) {
            expect(res.state.stopRefusalsThisCpr).toBeGreaterThanOrEqual(callState.stopRefusalsThisCpr);
            if (res.state.stopRefusalsThisCpr >= 4) expect(res.outcome.pointToButtons, 'never loop').toBe(true);
            const bc = callState.confirmation;
            const ac = res.state.confirmation;
            if (bc && ac && bc.id === ac.id) {
              // At most one content refusal counts per confirmation per caller utterance.
              expect(ac.refusals).toBeLessThanOrEqual(bc.refusals + 1);
              if (bc.refusedAtSeq === callState.callerSeq) expect(ac.refusals).toBe(bc.refusals);
            }
          }
          if (call.tool === 'stop_cpr') {
            const key = res.outcome.accepted ? 'accepted' : res.outcome.reason!;
            count(key);
            // Sessions in the six languages must really be in the mix: stops accepted and guesses refused in them.
            if (isSix(callState.coach.lang)) {
              count(`six:${key}`);
              count(`six:lang:${callState.coach.lang}`);
            }
            if (defect) {
              expect(key, `directed defect ${defect} run ${run} step ${i} ctxNow=${ctxNow} lastNow=${callState.lastNow} call=${JSON.stringify(call)} played=${callState.confirmation?.playedAt}`).toBe(EXPECT[defect]);
              count(`defect:${defect}`);
            }
          }
          // Repeating the identical refused stop (same utterance) must not use up the retry.
          if (defect && ['unclear', 'low_confidence', 'hedged', 'wrong_words'].includes(defect) && !res.outcome.accepted && a.confirmation && r() < 0.4) {
            const again = applyTool(a, call, { now: ctxNow, version: a.version });
            expect(again.outcome.accepted).toBe(false);
            expect(again.state.confirmation!.refusals).toBe(a.confirmation.refusals);
            a = again.state;
          }
          // An accepted stop that leaves the beat running would be a lie to the caller.
          if (call.tool === 'stop_cpr' && res.outcome.accepted && before.coach.beatOn) expect(a.coach.beatOn).toBe(false);
          if (before.coach.beatOn && !a.coach.beatOn) {
            // Only an accepted stop_cpr with every piece of evidence may stop the beat.
            expect(call.tool).toBe('stop_cpr');
            expect(res.outcome.accepted).toBe(true);
            const stop = call as Extract<ToolCall, { tool: 'stop_cpr' }>;
            const conf = callState.confirmation!;
            expect(conf).not.toBeNull();
            expect(version).toBe(callState.version);
            expect(callState.callerSeq).toBeGreaterThanOrEqual(1);
            expect(stop.reply.seq).toBe(callState.callerSeq);
            expect(stop.reply.at).toBe(callState.callerAt);
            expect(ctxNow).toBeGreaterThanOrEqual(callState.lastNow);
            expect(['CONFIRM_BREATHING', 'CONFIRM_AMBULANCE']).toContain(callState.coach.phase);
            expect(callState.coach.phase).toBe(stop.kind === 'breathing' ? 'CONFIRM_BREATHING' : 'CONFIRM_AMBULANCE');
            expect(conf.kind).toBe(stop.kind);
            expect(conf.episode).toBe(callState.episode);
            expect(Number.isFinite(ctxNow) && Number.isFinite(stop.reply.at) && Number.isFinite(stop.reply.confidence)).toBe(true);
            expect(stop.reply.fromCaller).toBe(true);
            expect(stop.reply.verdict).toBe('clear_yes');
            expect(stop.reply.confidence).toBeGreaterThanOrEqual(STOP_MIN_CONFIDENCE);
            expect(stop.reply.confidence).toBeLessThanOrEqual(1);
            expect(stop.reply.text.length).toBeLessThanOrEqual(500);
            expect(oracleHedged(stop.reply.text), `an accepted stop on a hedged reply: ${stop.reply.text}`).toBe(false);
            expect(conf.playedAt).not.toBeNull();
            expect(conf.playedAt!).toBeGreaterThanOrEqual(conf.askedAt);
            expect(stop.reply.at).toBeGreaterThanOrEqual(conf.playedAt!);
            expect(stop.reply.at).toBeLessThanOrEqual(ctxNow);
            expect(ctxNow - conf.playedAt!).toBeLessThanOrEqual(CONFIRM_TTL_MS);
            const m = matchIntent(stop.reply.text, callState.coach.lang)?.intent;
            // Crew needs AMBULANCE exactly (not ARRIVED), and the reply must name the thing itself.
            if (stop.kind === 'breathing') {
              expect(m).toBe('BREATHING');
              expect(BREATH.test(stop.reply.text)).toBe(true);
            } else {
              expect(m).toBe('AMBULANCE');
              expect(CREW.test(stop.reply.text)).toBe(true);
            }
          }
        } else if (before.coach.beatOn && !a.coach.beatOn && !defect) {
          // Without a tool call only a human action (a button, RESET, ...) may end the beat; a timer, the
          // network or a spoken event passed through applyCoachEvent never may.
          expect(userAction, `beat stopped by a non-user event (run ${run}, step ${i})`).toBe(true);
          buttonStops++;
        }
      }
    }

    // The test must actually reach every path, or it proves nothing about it.
    expect(tally.get('accepted') ?? 0).toBeGreaterThanOrEqual(MIN_ACCEPTED_STOPS);
    expect(buttonStops).toBeGreaterThan(0);
    expect(tally.get('fallback_refused_stop') ?? 0).toBeGreaterThan(0);
    const reasons: RefusalReason[] = [
      'bad_arguments', 'stale', 'wrong_phase', 'no_confirmation_asked', 'confirmation_kind_mismatch', 'question_not_finished',
      'confirmation_expired', 'reply_not_from_caller', 'reply_before_question', 'verdict_not_clear_yes', 'low_confidence',
      'reply_is_hedged', 'reply_does_not_say_it', 'confirmation_superseded', 'reply_superseded', 'origin_not_allowed',
    ];
    for (const reason of reasons) expect(tally.get(reason) ?? 0, `refusals: ${reason}`).toBeGreaterThanOrEqual(MIN_PER_REASON);
    expect(tally.get('six:accepted') ?? 0).toBeGreaterThanOrEqual(300);
    expect(tally.get('six:reply_is_hedged') ?? 0).toBeGreaterThanOrEqual(100);
    expect(tally.get('six:reply_does_not_say_it') ?? 0).toBeGreaterThanOrEqual(100);
    for (const l of SIX) expect(tally.get(`six:lang:${l}`) ?? 0, `stops judged in ${l}`).toBeGreaterThanOrEqual(100);
    for (const d of DEFECTS) expect(tally.get(`defect:${d}`) ?? 0, `directed: ${d}`).toBeGreaterThanOrEqual(MIN_PER_REASON);
    const proc = (globalThis as { process?: { env: Record<string, string | undefined>; stderr: { write(s: string): void } } }).process;
    if (proc?.env.INVARIANT_TALLY) proc.stderr.write(`invariant tally ${JSON.stringify(Object.fromEntries([...tally].sort()))}\n`);
  }, 120_000);
});
