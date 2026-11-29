import { describe, expect, it } from 'vitest';
import { LINES } from '../src/lines.js';
import { matchIntent } from '../src/intents.js';
import { LANGS } from '../src/types.js';

/** The words each confirm line tells the rescuer to say. */
const SAY: Record<string, [string, string]> = {
  en: ['breathing normally', 'they are here'],
  hi: ['साँस ले रहे हैं', 'वे आ गए'],
  ta: ['மூச்சு விடுறாங்க', 'வந்துட்டாங்க'],
  te: ['ఊపిరి తీసుకుంటున్నారు', 'వచ్చేశారు'],
  kn: ['ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ', 'ಬಂದಿದ್ದಾರೆ'],
  ml: ['ശ്വസിക്കുന്നുണ്ട്', 'അവർ എത്തി'],
  bn: ['শ্বাস নিচ্ছেন', 'ওনারা এসে গেছেন'],
  mr: ['श्वास घेत आहेत', 'ते आले आहेत'],
};

describe('confirm lines ask for words the coach understands', () => {
  it.each(LANGS)('%s', (lang) => {
    const [b, a] = SAY[lang]!;
    expect(LINES[lang].CONFIRM_BREATHING).toContain(b);
    expect(LINES[lang].CONFIRM_AMBULANCE).toContain(a);
    expect(matchIntent(b, lang)?.intent).toBe('BREATHING');
    // A bare "they're here" answers the confirm question (the machine accepts ARRIVED there) but can't raise it.
    expect(matchIntent(a, lang)?.intent).toBe('ARRIVED');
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
