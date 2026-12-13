import type { Lang } from './types.js';

/**
 * What the stop rule listens for in Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi: the words that show a reply is
 * about breathing, the words that show it is about the ambulance crew, and the markers of a guess ("maybe", "I think",
 * "I don't know"). English and Hindi keep their own lists in `agent.ts`; the gate uses all of them together.
 *
 * Written by the build team, NOT read by a native speaker (docs/LANGUAGE_REVIEW.md). Every entry is a stem (an entry starting with `-` is an ending), matched after the same
 * normalisation the gate applies to the hedge check (`agent.ts`, `hedgeForm`): at the start of a word, because these languages
 * attach endings to their words ("irukkalam", "irukkalaamaa"); an entry that begins with `-` or with a vowel sign is an ending and is
 * found inside a word; an entry in plain Latin letters is a whole word. A list applies only in a session in its own language. A stem that is too broad refuses a
 * genuine stop, which is the safe direction: the caller is asked once more and then pointed to the two buttons. A stem
 * that is missing lets a guess through, so each list errs towards more markers. Only lists that a native speaker has not
 * yet corrected exist here; the gate itself, and the rule that only "breathing" or "the crew is here" ends compressions,
 * are the same in every language.
 */

export const SIX_LANGS = ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const satisfies readonly Lang[];
export type SixLang = (typeof SIX_LANGS)[number];
export const isSixLang = (l: unknown): l is SixLang => (SIX_LANGS as readonly unknown[]).includes(l);

export interface StopWords {
  /** The reply is about breathing. */
  breath: readonly string[];
  /** The reply is about the ambulance, the crew or the doctors. */
  crew: readonly string[];
  /** The reply is a guess, not a report. */
  hedge: readonly string[];
}

export const STOP_WORDS_SIX: Record<SixLang, StopWords> = {
  ta: {
    breath: ['மூச்', 'சுவாச', 'moochu', 'mooch', 'suvasa'],
    crew: ['ஆம்புல', 'ஆம்புலென்', 'ambulance', 'மருத்துவ', 'டாக்டர்', 'பாராமெடிக்', 'doctor'],
    hedge: [
      'ஒருவேளை', 'இருக்கலாம்', 'ிருக்கலாம்', 'இருக்கும்', 'ிருக்கும்', 'ஆகலாம்', 'ாகலாம்', 'போல இருக்', 'போல் இருக்', 'போலிருக்', 'போல தெரி', 'மாதிரி இருக்', 'மாதிரி தெரி',
      'நினைக்க', 'நினைச்ச', 'தெரியல', 'தெரியவில்ல', 'தெரியாது', 'உறுதியாக இல்ல', 'உறுதியா இல்ல', 'உறுதி இல்ல', 'உறுதியில்ல',
      'நிச்சயமில்ல', 'நிச்சயமா இல்ல', 'சந்தேக', 'அநேகமாக', 'அனேகமாக', 'பெரும்பாலும்', 'கிட்டத்தட்ட',
      'irukkalam', 'irukkum', 'theriyala', 'theriyadhu', 'oruvela', 'ninaikkiren', 'nenaikkiren', 'pola irukku', 'maathiri irukku',
    ],
  },
  te: {
    breath: ['ఊపిరి', 'శ్వాస', 'ఆయాసం', 'oopiri', 'swasa', 'shwasa'],
    crew: ['అంబులెన్స్', 'ఆంబులెన్స్', 'యాంబులెన్స్', 'బులెన్స', 'డాక్టర్', 'వైద్య', 'ambulance', 'doctor'],
    hedge: [
      'ఏమో', 'ేమో', 'బహుశా', 'అనుకుం', '-నుకుం', 'అనిపిస్', '-నిపిస్', 'అనిపించ', '-నిపించ', 'ఉండవచ్చు', 'ఉండొచ్చు', 'అయ్యుండ', 'తెలియద', 'తెలియట్ల', 'తెలియడం లేదు', 'తెలీద', 'తెలీట్ల',
      '-ట్లు ఉంది', '-ట్టు ఉంది', '-ట్లుగా ఉంది', '-లా ఉంది', '-లాగా ఉంది', 'ఖచ్చితంగా తెలియ', 'ఖచ్చితంగా లేదు', 'సందేహ', 'అయి ఉంటుంది', 'ఉంటుందేమో',
      'emo', 'anukuntunna', 'bahusha', 'teliyadu', 'teliyatledu', 'undochu', 'undavachu',
    ],
  },
  kn: {
    breath: ['ಉಸಿರ', 'ಶ್ವಾಸ', 'ಉಸಿರು', 'usiru', 'usiraad'],
    crew: ['ಆಂಬ್ಯುಲೆನ್ಸ್', 'ಆಂಬುಲೆನ್ಸ್', 'ಬ್ಯುಲೆನ್ಸ', 'ಬುಲೆನ್ಸ', 'ಬುಲನ್ಸ', 'ಡಾಕ್ಟರ್', 'ವೈದ್ಯ', 'ambulance', 'doctor'],
    hedge: [
      'ಬಹುಶಃ', 'ಬಹುಶ', 'ಅನ್ನಿಸ', '-ನ್ನಿಸ', 'ಅನಿಸ', '-ನಿಸ್ತ', '-ನಿಸುತ್ತ', '-ಬಹುದು', 'ಇರಬೇಕು', 'ಗೊತ್ತಿಲ್ಲ', 'ಗೊತ್ತಾಗ್ತಿಲ್ಲ', 'ಗೊತ್ತಾಗುತ್ತಿಲ್ಲ', 'ಅಂದುಕೊಳ್ಳ', 'ಅನ್ಕೊಂಡ', 'ಅನ್ಕೊಳ್ಳ',
      'ಭಾವಿಸ', 'ಖಚಿತ ಇಲ್ಲ', 'ಖಚಿತವಿಲ್ಲ', 'ಖಚಿತವಾಗಿ ಇಲ್ಲ', 'ಅನುಮಾನ', 'ಹಾಗೆ ಕಾಣ', 'ಥರ ಕಾಣ', 'ತರ ಕಾಣ', 'ಥರ ಇದೆ', 'ತರ ಇದೆ', 'ಏನೋ', 'ೇನೋ',
      'irabahudu', 'bahudu', 'gottilla', 'gotilla', 'bahushah', 'anisutte', 'anisthide',
    ],
  },
  ml: {
    breath: ['ശ്വാസ', 'ശ്വസ', 'ശ്വാസം', 'swasam', 'shwasam', 'swasikk'],
    crew: ['ആംബുലൻസ്', 'ആംബുലന്‍സ്', 'ബുലൻസ', 'ബുലന്‍സ', 'ഡോക്ടർ', 'ഡോക്ടര്‍', 'ambulance', 'doctor'],
    hedge: [
      'ഒരുപക്ഷേ', 'ഒരുപക്ഷെ', 'തോന്ന', 'ആയിരിക്ക', '-യിരിക്കും', 'ഇരിക്കും', 'അറിയില്ല', 'ഉറപ്പില്ല', 'ഉറപ്പ് ഇല്ല', 'ഉറപ്പായിട്ടില്ല', 'സംശയ',
      'ആകാം', 'ആവാം', 'ാകാം', 'ാവാം', 'പോലെ തോന്ന', 'പോലെയുണ്ട്', 'പോലെ ഉണ്ട്', 'വിചാരിക്ക', 'കരുതുന്ന', 'ആയേക്കും', 'ആയേക്കാം',
      'orupakshe', 'thonnunnu', 'ariyilla', 'urappilla', 'aayirikkum', 'aakaam',
    ],
  },
  bn: {
    breath: ['শ্বাস', 'নিশ্বাস', 'shash', 'shwas', 'shaash'],
    crew: ['অ্যাম্বুলেন্স', 'এম্বুলেন্স', 'ম্বুলেন্স', 'ম্বুলান্স', 'ডাক্তার', 'প্যারামেডিক', 'মেডিকেল টিম', 'ambulance', 'doctor'],
    hedge: [
      'হয়তো', 'হয়ত', 'মনে হ', 'বোধহয়', 'বোধ হয়', 'সম্ভবত', 'হতে পারে', 'থাকতে পারে', 'পারে বোধ', 'জানি না', 'জানিনা', 'বুঝতে পারছি না',
      'বলতে পারছি না', 'নিশ্চিত না', 'নিশ্চিত নই', 'নিশ্চিত নয়', 'ঠিক জানি', 'সন্দেহ', 'মত লাগছে', 'মতো লাগছে', 'মত মনে', 'মতো মনে',
      'মনে করি', 'আশা করি', 'হবে মনে', 'bodhoy', 'hoyto', 'mone hoy', 'mone hocche', 'jani na', 'shombhobot', 'sombhobot',
    ],
  },
  mr: {
    breath: ['श्वास', 'श्वसन', 'उच्छ्वास', 'shwas', 'shvas'],
    crew: ['रुग्णवाहिक', 'म्ब्युलन्स', 'म्बुलन्स', 'ब्युलन्स', 'अँब्य', 'अॅम्ब', 'ॲम्ब', 'डॉक्टर', 'डाक्टर', 'ambulance', 'doctor'],
    hedge: [
      'कदाचित', 'बहुतेक', 'बहुधा', 'वाटत', 'वाटते', 'असाव', 'असेल', 'असतील', 'माहीत नाही', 'माहित नाही', 'माहिती नाही', 'कळत नाही', 'सांगता येत नाही',
      'खात्री नाही', 'नक्की नाही', 'शंका', 'सारखे दिसत', 'सारखं दिसत', 'सारखा दिसत', 'शक्यता', 'वाटतंय', 'वाटतं', 'समजतो', 'समजते',
      'kadachit', 'vatate', 'vatat', 'mahit nahi', 'bahutek', 'asava', 'asel',
    ],
  },
};
