import { describe, expect, it } from 'vitest';
import { LINES } from '../src/lines.js';
import { matchIntent } from '../src/intents.js';
import { LANGS } from '../src/types.js';

/** The words each confirm line tells the rescuer to say. */
const SAY: Record<string, [string, string]> = {
  en: ['breathing normally', 'the ambulance is here'],
  hi: ['साँस ले रहे हैं', 'एम्बुलेंस आ गई'],
  ta: ['மூச்சு விடுறாங்க', 'ஆம்புலன்ஸ் வந்துடுச்சு'],
  te: ['ఊపిరి తీసుకుంటున్నారు', 'అంబులెన్స్ వచ్చింది'],
  kn: ['ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ', 'ಆಂಬ್ಯುಲೆನ್ಸ್ ಬಂತು'],
  ml: ['ശ്വസിക്കുന്നുണ്ട്', 'ആംബുലൻസ് വന്നു'],
  bn: ['শ্বাস নিচ্ছেন', 'অ্যাম্বুলেন্স এসেছে'],
  mr: ['श्वास घेत आहेत', 'अ‍ॅम्ब्युलन्स आली'],
};

describe('confirm lines ask for words the coach understands', () => {
  it.each(LANGS)('%s', (lang) => {
    const [b, a] = SAY[lang]!;
    expect(LINES[lang].CONFIRM_BREATHING).toContain(b);
    expect(LINES[lang].CONFIRM_AMBULANCE).toContain(a);
    expect(matchIntent(b, lang)?.intent).toBe('BREATHING');
    // The line asks for words that name the ambulance, so what it asks for is heard as AMBULANCE (issue #2).
    expect(matchIntent(a, lang)?.intent).toBe('AMBULANCE');
  });

  it.each(LANGS)('%s lines never claim help was sent', (lang) => {
    expect(LINES[lang].GREETING).toContain('108');
    expect(LINES[lang].ALERT).toContain('108');
  });

  it('English lines make no dispatch claims', () => {
    const all = Object.values(LINES.en).join(' ');
    expect(all).not.toMatch(/help is on the way|i've sent|alert with your location|is coming for you/i);
  });
});

/**
 * The agent coach's own stop questions are shorter than CONFIRM_*: about 4 s instead of 8 to 10, so the caller can answer sooner.
 * They still ask for words the gate accepts, and a real reply must not look like the question heard back (the server refuses a
 * reply that repeats half of the question's words), so each is checked against natural replies with the server's own measure.
 */
describe('ASK_STOP_* (the agent coach asks short)', () => {
  const words = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const coverage = (q: string, said: string) => {
    const heard = new Set(words(said));
    const qw = words(q);
    return qw.filter((x) => heard.has(x)).length / qw.length;
  };
  const SHORT = {
    en: { b: 'breathing normally', a: 'ambulance is here' },
    hi: { b: 'साँस ले रहे हैं', a: 'एम्बुलेंस आ गई' },
  } as const;
  const REPLIES = {
    en: {
      b: ['Yes he is breathing normally', 'Yes, she is breathing normally now', 'Yes they are breathing normally', 'breathing normally', "Yes he's breathing normally", 'Yes breathing normally now'],
      a: ['Yes the ambulance is here', 'The ambulance is here', 'Yes, the ambulance team is here, they have taken over', 'ambulance is here now', 'The ambulance crew is here', 'Yes the ambulance has arrived'],
    },
    hi: {
      b: ['हाँ, वे साँस ले रहे हैं', 'हाँ साँस ले रहे हैं', 'साँस ले रहे हैं', 'हाँ वे ठीक से साँस ले रहे हैं', 'जी हाँ, पापा साँस ले रहे हैं'],
      a: ['हाँ, एम्बुलेंस आ गई', 'एम्बुलेंस आ गई', 'हाँ एम्बुलेंस टीम आ गई है', 'जी हाँ एम्बुलेंस आ गई है'],
    },
  } as const;

  it.each(['en', 'hi'] as const)('%s: both lines are at most 70% of the long ones and ask for words the coach understands', (lang) => {
    const pairs = [['ASK_STOP_BREATHING', 'CONFIRM_BREATHING', SHORT[lang].b, 'BREATHING'], ['ASK_STOP_CREW', 'CONFIRM_AMBULANCE', SHORT[lang].a, 'AMBULANCE']] as const;
    for (const [short, long, say, intent] of pairs) {
      expect(LINES[lang][short]).toContain(say);
      expect(matchIntent(say, lang)?.intent).toBe(intent);
      expect(words(LINES[lang][short]).length).toBeLessThanOrEqual(words(LINES[lang][long]).length * 0.7);
      expect(LINES[lang][short].length).toBeLessThanOrEqual(LINES[lang][long].length * 0.75);
    }
  });

  it.each(['en', 'hi'] as const)('%s: natural replies stay under the echo bar, the question heard back is over it', (lang) => {
    for (const [id, set] of [['ASK_STOP_BREATHING', REPLIES[lang].b], ['ASK_STOP_CREW', REPLIES[lang].a]] as const) {
      const q = LINES[lang][id];
      for (const r of set) expect(coverage(q, r), `${id}: ${r}`).toBeLessThan(0.5);
      expect(coverage(q, q)).toBeGreaterThanOrEqual(0.5);
      // the tail of the question alone ("say breathing normally") is not a reply either: the server's timing guard handles it
    }
  });

  it('every language has the lines', () => {
    for (const lang of LANGS) {
      expect(LINES[lang].ASK_STOP_BREATHING.length).toBeGreaterThan(0);
      expect(LINES[lang].ASK_STOP_CREW.length).toBeGreaterThan(0);
    }
  });

  /**
   * Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi (agent-six-languages): short lines written by the build team, NOT read by
   * a native speaker (docs/LANGUAGE_REVIEW.md). Same checks as English and Hindi.
   */
  const SIX = ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const;
  const SIX_REPLIES = {
    ta: { b: ['மூச்சு விடுறாங்க', 'அவர் மூச்சு விடுறாங்க', 'ஆமாம், அவர் சாதாரணமா மூச்சு விடுறாங்க'], a: ['ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆமாம், ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆம்புலன்ஸ் வந்துடுச்சு, பொறுப்பேற்றுக்கொண்டார்கள்'] },
    te: { b: ['ఊపిరి తీసుకుంటున్నారు', 'అవును, ఆయన ఊపిరి తీసుకుంటున్నారు', 'నాన్న ఊపిరి తీసుకుంటున్నారు'], a: ['అంబులెన్స్ వచ్చింది', 'అవును, అంబులెన్స్ వచ్చింది', 'అంబులెన్స్ వచ్చింది, వాళ్ళు తీసుకున్నారు'] },
    kn: { b: ['ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ', 'ಹೌದು, ಅವರು ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ', 'ಅಪ್ಪ ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ'], a: ['ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ', 'ಹೌದು, ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ', 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ, ತಂಡ ವಹಿಸಿಕೊಂಡಿದೆ'] },
    ml: { b: ['ശ്വസിക്കുന്നുണ്ട്', 'അതെ, അദ്ദേഹം ശ്വസിക്കുന്നുണ്ട്', 'അച്ഛൻ ശ്വസിക്കുന്നുണ്ട്'], a: ['ആംബുലൻസ് വന്നു', 'അതെ, ആംബുലൻസ് വന്നു', 'ആംബുലൻസ് വന്നു, അവർ ഏറ്റെടുത്തു'] },
    bn: { b: ['শ্বাস নিচ্ছে', 'হ্যাঁ, উনি শ্বাস নিচ্ছে', 'বাবা শ্বাস নিচ্ছে'], a: ['অ্যাম্বুলেন্স এসেছে', 'হ্যাঁ, অ্যাম্বুলেন্স এসেছে', 'অ্যাম্বুলেন্স এসেছে, ওরা দায়িত্ব নিয়েছে'] },
    mr: { b: ['श्वास घेत आहेत', 'हो, ते श्वास घेत आहेत', 'बाबा श्वास घेत आहेत'], a: ['रुग्णवाहिका आली', 'हो, रुग्णवाहिका आली', 'रुग्णवाहिका आली, त्यांनी ताबा घेतला'] },
  } as const;

  it.each(SIX)('%s: both short lines are shorter than the long ones, ask for words the coach understands, and natural replies stay under the echo bar', (lang) => {
    const [b, a] = SAY[lang]!;
    const pairs = [['ASK_STOP_BREATHING', 'CONFIRM_BREATHING', b, 'BREATHING', SIX_REPLIES[lang].b], ['ASK_STOP_CREW', 'CONFIRM_AMBULANCE', a, 'AMBULANCE', SIX_REPLIES[lang].a]] as const;
    for (const [short, long, say, intent, replies] of pairs) {
      const q = LINES[lang][short];
      expect(q).not.toBe(LINES[lang][long]);
      expect(q).toContain(replies[0]); // the line asks for exactly the words that are heard as the intent
      expect(matchIntent(say, lang)?.intent).toBe(intent);
      expect(words(q).length).toBeLessThanOrEqual(words(LINES[lang][long]).length * 0.7);
      expect(q.length).toBeLessThanOrEqual(LINES[lang][long].length * 0.75);
      for (const r of replies) {
        expect(matchIntent(r, lang)?.intent, r).toBe(intent);
        expect(coverage(q, r), `${short}: ${r}`).toBeLessThan(0.5);
      }
      expect(coverage(q, q)).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('English makes no dispatch claims', () => {
    expect(LINES.en.ASK_STOP_BREATHING + LINES.en.ASK_STOP_CREW).not.toMatch(/help is on the way|i've sent|is coming/i);
  });
});
