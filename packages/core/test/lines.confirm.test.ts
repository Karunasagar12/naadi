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
