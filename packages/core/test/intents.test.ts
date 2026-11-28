import { describe, expect, it } from 'vitest';
import { keyterms, matchIntent, normalize } from '../src/intents.js';
import { LANGS, type Intent, type Lang } from '../src/types.js';

const cases: Array<[Lang, string, Intent]> = [
  ['en', "He's not breathing!", 'NOT_BREATHING'],
  ['en', 'she is gasping', 'NOT_BREATHING'],
  ['en', 'no', 'NO'],
  ['en', 'Yes, yes', 'YES'],
  ['en', "I don't know", 'UNSURE'],
  ['en', 'the ambulance is here', 'AMBULANCE'],
  ['en', 'I am so tired', 'TIRED'],
  ['en', "I'm scared I'll break his ribs", 'SCARED'],
  ['en', "I'm scared, he's not breathing", 'NOT_BREATHING'],
  ['hi', 'मुझे डर लग रहा है', 'SCARED'],
  ['hi', 'mujhe dar lag raha hai', 'SCARED'],
  ['ta', 'எனக்கு பயமா இருக்கு', 'SCARED'],
  ['te', 'నాకు భయంగా ఉంది', 'SCARED'],
  ['kn', 'ನನಗೆ ಭಯ ಆಗ್ತಿದೆ', 'SCARED'],
  ['ml', 'എനിക്ക് പേടിയാകുന്നു', 'SCARED'],
  ['bn', 'আমার ভয় লাগছে', 'SCARED'],
  ['mr', 'मला भीती वाटते', 'SCARED'],
  ['en', 'he is breathing now', 'BREATHING'],
  ['en', 'say that again', 'REPEAT'],
  ['en', 'he is not responding', 'NO'],
  ['en', 'ambulence', 'AMBULANCE'],
  ['hi', 'पापा साँस नहीं ले रहे', 'NOT_BREATHING'],
  ['hi', 'हाँ', 'YES'],
  ['hi', 'नहीं', 'NO'],
  ['hi', 'पता नहीं', 'UNSURE'],
  ['hi', 'एम्बुलेंस आ गई', 'AMBULANCE'],
  ['hi', 'मैं थक गया', 'TIRED'],
  ['hi', 'saans nahi le rahe', 'NOT_BREATHING'],
  ['hi', 'haan ji', 'YES'],
  ['hi', 'ambulance aa gayi', 'AMBULANCE'],
  ['ta', 'அப்பா மூச்சு விடல', 'NOT_BREATHING'],
  ['ta', 'ஆமா', 'YES'],
  ['ta', 'இல்லை', 'NO'],
  ['ta', 'தெரியல', 'UNSURE'],
  ['ta', 'ஆம்புலன்ஸ் வந்துடுச்சு', 'AMBULANCE'],
  ['ta', 'moochu illa', 'NOT_BREATHING'],
  ['te', 'ఊపిరి లేదు', 'NOT_BREATHING'],
  ['te', 'అవును', 'YES'],
  ['te', 'లేదు', 'NO'],
  ['te', 'అంబులెన్స్ వచ్చింది', 'AMBULANCE'],
  // How ElevenLabs Scribe spelled it on the live voice test, 28 Nov.
  ['te', 'ఆంబులెన్స్ వచ్చింది', 'AMBULANCE'],
  ['kn', 'ಉಸಿರಾಡುತ್ತಿಲ್ಲ', 'NOT_BREATHING'],
  ['kn', 'ಹೌದು', 'YES'],
  ['ml', 'ശ്വസിക്കുന്നില്ല', 'NOT_BREATHING'],
  ['ml', 'അതെ', 'YES'],
  ['bn', 'শ্বাস নিচ্ছে না', 'NOT_BREATHING'],
  ['bn', 'হ্যাঁ', 'YES'],
  ['bn', 'শ্বাস নিচ্ছে', 'BREATHING'],
  ['mr', 'श्वास घेत नाही', 'NOT_BREATHING'],
  ['mr', 'होय', 'YES'],
  ['mr', 'नाही', 'NO'],
];

describe('intent matching', () => {
  it.each(cases)('%s: "%s" -> %s', (lang, text, intent) => {
    expect(matchIntent(text, lang)?.intent).toBe(intent);
  });

  it('understands English inside any language (code-mixing)', () => {
    expect(matchIntent('ambulance வந்தாச்சு', 'ta')?.intent).toBe('AMBULANCE');
    expect(matchIntent('wo not breathing hai', 'hi')?.intent).toBe('NOT_BREATHING');
  });

  it('detects across all languages when the language is unknown', () => {
    expect(matchIntent('ఊపిరి లేదు', null)?.intent).toBe('NOT_BREATHING');
    expect(matchIntent('মূর্খ', null)).toBeNull();
  });

  it('does not fire on unrelated words', () => {
    expect(matchIntent('the kitchen light is on', 'en')).toBeNull();
    expect(matchIntent('another', 'en')).toBeNull(); // contains "no" but not as a word
    expect(matchIntent('', 'hi')).toBeNull();
  });

  it('normalises punctuation and case', () => {
    expect(normalize('  NOT, Breathing!! ')).toBe('not breathing');
  });

  it('keeps keyterms within the 50 Sarvam allows', () => {
    for (const l of LANGS) {
      const k = keyterms(l);
      expect(k.length).toBeGreaterThan(0);
      expect(k.length).toBeLessThanOrEqual(50);
    }
  });
});
