import type { Intent, Lang } from './types.js';

/**
 * Keyword sets per language: native script plus common romanised (Hinglish, Tanglish...) forms.
 * Speech is a small command channel, not a conversation. Anything that would stop or change
 * CPR is confirmed by the state machine before it acts.
 *
 * Order matters: the first intent with a match wins, so specific phrases ("not breathing")
 * come before the words they contain ("breathing", "no").
 */
export const INTENT_ORDER: Intent[] = [
  'NOT_BREATHING',
  'AMBULANCE',
  'UNSURE',
  'BREATHING',
  'SCARED',
  'TIRED',
  'REPEAT',
  'NO',
  'YES',
];

type Phrases = Partial<Record<Intent, string[]>>;

const EN: Phrases = {
  NOT_BREATHING: [
    'not breathing',
    "isn't breathing",
    'is not breathing',
    "aren't breathing",
    'no breathing',
    'no breath',
    'stopped breathing',
    'stop breathing',
    'barely breathing',
    'gasping',
    "can't breathe",
    'cannot breathe',
    'no pulse',
  ],
  AMBULANCE: ['ambulance', 'paramedic', 'paramedics', 'medical team', 'doctor is here', 'doctor came', 'doctors are here'],
  UNSURE: ['not sure', "don't know", 'dont know', 'do not know', 'no idea', "can't tell", 'cannot tell', 'unsure', 'maybe'],
  BREATHING: [
    'breathing',
    'breathes',
    'breath is back',
    'started breathing',
    'woke up',
    'eyes open',
    'opened eyes',
    'opened his eyes',
    'opened her eyes',
    'coughing',
  ],
  SCARED: ['scared', 'afraid', 'frightened', 'terrified', 'panicking', 'panic', 'nervous', 'what if i hurt', 'will i hurt', 'break the ribs', 'break his ribs', 'break her ribs', 'breaking ribs'],
  TIRED: [
    'tired',
    'exhausted',
    'arms hurt',
    'arm hurts',
    'hands hurt',
    "can't continue",
    'cannot continue',
    "can't go on",
    'need a break',
    'switch',
  ],
  REPEAT: ['repeat', 'say again', 'say that again', 'again', "didn't hear", 'pardon', 'what did you say'],
  NO: ['no', 'nope', 'not responding', 'no response', 'unconscious', 'not moving', 'nothing', 'not awake'],
  YES: ['yes', 'yeah', 'yep', 'yup', 'correct', 'responding', 'he is', 'she is', 'they are', 'awake', 'talking'],
};

const PHRASES: Record<Lang, Phrases> = {
  en: EN,
  hi: {
    NOT_BREATHING: [
      'साँस नहीं',
      'सांस नहीं',
      'साँस रुक',
      'सांस रुक',
      'साँस बंद',
      'सांस बंद',
      'हाँफ',
      'हांफ',
      'saans nahi',
      'sans nahi',
      'saans nahin',
      'saans ruk',
      'saans band',
    ],
    AMBULANCE: ['एम्बुलेंस', 'एंबुलेंस', 'ऐम्बुलेंस', 'डॉक्टर आ', 'doctor aa', 'doctor aagaye'],
    UNSURE: ['पता नहीं', 'नहीं पता', 'मालूम नहीं', 'शायद', 'समझ नहीं', 'pata nahi', 'pata nahin', 'maloom nahi', 'shayad'],
    BREATHING: [
      'साँस ले रहे',
      'सांस ले रहे',
      'साँस ले रही',
      'सांस ले रही',
      'साँस आ',
      'सांस आ',
      'होश आ',
      'आँखें खोल',
      'आंखें खोल',
      'saans le rahe',
      'saans le rahi',
      'saans aa',
      'hosh aa',
    ],
    SCARED: ['डर लग', 'डर रह', 'डरा', 'डरी', 'घबरा', 'घबराहट', 'dar lag', 'darr lag', 'dar raha', 'ghabra'],
    TIRED: ['थक', 'थकान', 'हाथ दुख', 'दर्द हो', 'नहीं हो रहा', 'thak', 'thak gaya', 'thak gayi', 'haath dukh', 'nahi ho raha'],
    REPEAT: ['फिर से', 'दोबारा', 'क्या बोला', 'phir se', 'dobara', 'kya bola'],
    NO: ['नहीं', 'नही', 'ना', 'बेहोश', 'जवाब नहीं', 'nahi', 'nahin', 'na', 'behosh'],
    YES: ['हाँ', 'हां', 'जी', 'जी हाँ', 'होश में', 'जवाब दे रहे', 'जवाब दे रही', 'बोल रहे', 'haan', 'han', 'haanji', 'ji', 'hosh mein'],
  },
  ta: {
    NOT_BREATHING: [
      'மூச்சு இல்ல',
      'மூச்சு இல்லை',
      'மூச்சு விடல',
      'மூச்சு விடவில்லை',
      'மூச்சு நின்',
      'திணறு',
      'moochu illa',
      'moochu illai',
      'moochu vidala',
      'moochu ninnu',
    ],
    AMBULANCE: ['ஆம்புலன்ஸ்', 'ஆம்புலென்ஸ்', 'டாக்டர் வந்', 'doctor vandhaanga'],
    UNSURE: ['தெரியல', 'தெரியலை', 'தெரியவில்லை', 'தெரியாது', 'சொல்ல முடியல', 'theriyala', 'theriyale', 'theriyadhu', 'theriyathu'],
    BREATHING: [
      'மூச்சு விடுறாங்க',
      'மூச்சு விடுகிறார்',
      'மூச்சு வருது',
      'மூச்சு வந்துச்சு',
      'கண் திற',
      'moochu varudhu',
      'moochu vidraanga',
      'moochu vanduchu',
    ],
    SCARED: ['பயமா', 'பயமாக', 'பயம்', 'பதட்டம்', 'பதட்டமா', 'bayama', 'bayam', 'payama', 'padhattam'],
    TIRED: ['களைப்பு', 'களைச்சு', 'கை வலி', 'முடியல', 'டயர்ட்', 'kai vali', 'kai valikkudhu', 'mudiyala'],
    REPEAT: ['மறுபடி', 'திரும்ப சொல்', 'மீண்டும்', 'marupadi', 'thirumba sollu'],
    NO: ['இல்லை', 'இல்ல', 'மயக்கம்', 'பதில் இல்ல', 'illa', 'illai', 'mayakkam'],
    YES: ['ஆமாம்', 'ஆமா', 'ஆம்', 'பதில் சொல்றாங்க', 'பேசுறாங்க', 'aama', 'aamaa', 'aamam', 'pesuraanga'],
  },
  te: {
    NOT_BREATHING: [
      'ఊపిరి లేదు',
      'ఊపిరి తీసుకోవడం లేదు',
      'ఊపిరి ఆగి',
      'శ్వాస లేదు',
      'ఆయాసం',
      'oopiri ledu',
      'oopiri aagi',
      'swasa ledu',
    ],
    AMBULANCE: ['అంబులెన్స్', 'ఆంబులెన్స్', 'యాంబులెన్స్', 'డాక్టర్ వచ్చ'],
    UNSURE: ['తెలియదు', 'తెలీదు', 'తెలియట్లేదు', 'చెప్పలేను', 'teliyadu', 'teliyadhu', 'teledu'],
    BREATHING: [
      'ఊపిరి తీసుకుంటున్నారు',
      'ఊపిరి వస్తోంది',
      'ఊపిరి వచ్చింది',
      'శ్వాస వస్తోంది',
      'కళ్ళు తెరిచ',
      'oopiri vastondi',
      'oopiri vachindi',
      'oopiri teesukuntunnaru',
    ],
    SCARED: ['భయం', 'భయంగా', 'భయమే', 'కంగారు', 'bhayam', 'bhayanga', 'kangaru'],
    TIRED: ['అలసి', 'అలసట', 'చేతులు నొప్పి', 'చేయి నొప్పి', 'చేయలేను', 'alasi', 'alasipoyanu', 'cheyalenu'],
    REPEAT: ['మళ్ళీ', 'మళ్లీ', 'ఏమన్నారు', 'malli', 'malli cheppu'],
    NO: ['లేదు', 'కాదు', 'స్పృహ లేదు', 'స్పందించడం లేదు', 'ledu', 'ledhu', 'kaadu'],
    YES: ['అవును', 'స్పందిస్తున్నారు', 'మాట్లాడుతున్నారు', 'avunu', 'avnu'],
  },
  kn: {
    NOT_BREATHING: [
      'ಉಸಿರಾಡುತ್ತಿಲ್ಲ',
      'ಉಸಿರಾಡ್ತಿಲ್ಲ',
      'ಉಸಿರು ಇಲ್ಲ',
      'ಉಸಿರಿಲ್ಲ',
      'ಉಸಿರು ನಿಂತ',
      'usiru illa',
      'usiraadtilla',
    ],
    AMBULANCE: ['ಆಂಬ್ಯುಲೆನ್ಸ್', 'ಆಂಬುಲೆನ್ಸ್', 'ಡಾಕ್ಟರ್ ಬಂದ'],
    UNSURE: ['ಗೊತ್ತಿಲ್ಲ', 'ಗೊತ್ತಾಗ್ತಿಲ್ಲ', 'ಹೇಳೋಕಾಗಲ್ಲ', 'gottilla', 'gotilla'],
    BREATHING: ['ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ', 'ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', 'ಉಸಿರು ಬರ್ತಿದೆ', 'ಉಸಿರು ಬಂತು', 'ಕಣ್ಣು ತೆರೆದ', 'usiru barthide', 'usiru bantu'],
    SCARED: ['ಭಯ ಆಗ', 'ಭಯವಾಗ', 'ಹೆದರಿಕೆ', 'ಗಾಬರಿ', 'bhaya aagtide', 'hedarike', 'gaabari'],
    TIRED: ['ಸುಸ್ತು', 'ಸುಸ್ತಾಗಿದೆ', 'ಕೈ ನೋವು', 'ಆಗ್ತಿಲ್ಲ', 'sustu', 'kai novu', 'aagtilla'],
    REPEAT: ['ಮತ್ತೆ ಹೇಳಿ', 'ಮತ್ತೆ', 'matte heli', 'matte'],
    NO: ['ಇಲ್ಲ', 'ಪ್ರಜ್ಞೆ ಇಲ್ಲ', 'illa', 'prajne illa'],
    YES: ['ಹೌದು', 'ಪ್ರತಿಕ್ರಿಯಿಸುತ್ತಿದ್ದಾರೆ', 'ಮಾತಾಡ್ತಿದ್ದಾರೆ', 'houdu', 'haudu'],
  },
  ml: {
    NOT_BREATHING: [
      'ശ്വസിക്കുന്നില്ല',
      'ശ്വാസമില്ല',
      'ശ്വാസം ഇല്ല',
      'ശ്വാസം നിന്നു',
      'ശ്വാസം നിലച്ചു',
      'swasam illa',
      'shwasam illa',
      'swasikkunnilla',
    ],
    AMBULANCE: ['ആംബുലൻസ്', 'ഡോക്ടർ വന്നു'],
    UNSURE: ['അറിയില്ല', 'ഉറപ്പില്ല', 'ariyilla', 'urappilla'],
    BREATHING: ['ശ്വസിക്കുന്നുണ്ട്', 'ശ്വാസം ഉണ്ട്', 'ശ്വാസം വന്നു', 'കണ്ണ് തുറന്നു', 'swasikkunnundu', 'swasam undu', 'swasam vannu'],
    SCARED: ['പേടി', 'പേടിയാ', 'ഭയമാ', 'ഭയം', 'pedi', 'pediyaa', 'pediyavunnu'],
    TIRED: ['ക്ഷീണം', 'ക്ഷീണിച്ചു', 'കൈ വേദന', 'പറ്റുന്നില്ല', 'തളർന്നു', 'ksheenam', 'kai vedana', 'pattunnilla'],
    REPEAT: ['വീണ്ടും', 'എന്താ പറഞ്ഞത്', 'veendum', 'veendum parayu'],
    NO: ['ഇല്ല', 'അല്ല', 'ബോധമില്ല', 'പ്രതികരിക്കുന്നില്ല', 'illa', 'alla', 'bodhamilla'],
    YES: ['അതെ', 'ഉണ്ട്', 'പ്രതികരിക്കുന്നുണ്ട്', 'athe', 'undu'],
  },
  bn: {
    NOT_BREATHING: [
      'শ্বাস নিচ্ছে না',
      'শ্বাস নিচ্ছেন না',
      'শ্বাস নেই',
      'নিঃশ্বাস নেই',
      'শ্বাস বন্ধ',
      'হাঁপা',
      'shash nei',
      'shwas nei',
      'shash bondho',
    ],
    AMBULANCE: ['অ্যাম্বুলেন্স', 'এম্বুলেন্স', 'অ্যাম্বুলেন্সের', 'ডাক্তার এসে'],
    UNSURE: ['জানি না', 'বুঝতে পারছি না', 'বলতে পারছি না', 'নিশ্চিত না', 'jani na', 'bujhte parchi na'],
    BREATHING: ['শ্বাস নিচ্ছে', 'শ্বাস নিচ্ছেন', 'শ্বাস ফিরে', 'চোখ খুলে', 'shash nicche', 'shash fire'],
    SCARED: ['ভয় লাগ', 'ভয় পাচ্ছি', 'ভয় করছে', 'ঘাবড়ে', 'bhoy lagche', 'bhoy pachhi', 'ghabre'],
    TIRED: ['ক্লান্ত', 'হাত ব্যথা', 'পারছি না', 'klanto', 'haat byatha', 'parchi na'],
    REPEAT: ['আবার বলুন', 'আবার বলো', 'আবার', 'abar', 'abar bolun'],
    NO: ['না', 'জ্ঞান নেই', 'অজ্ঞান', 'সাড়া দিচ্ছে না', 'সাড়া দিচ্ছেন না', 'na', 'gyan nei'],
    YES: ['হ্যাঁ', 'হ্যা', 'সাড়া দিচ্ছে', 'সাড়া দিচ্ছেন', 'haan', 'ha', 'hya'],
  },
  mr: {
    NOT_BREATHING: [
      'श्वास घेत नाही',
      'श्वास नाही',
      'श्वास थांबला',
      'श्वास बंद',
      'धाप',
      'shwas nahi',
      'shwas ghet nahi',
      'shwas thambla',
    ],
    AMBULANCE: ['अ‍ॅम्ब्युलन्स', 'ॲम्ब्युलन्स', 'अॅम्ब्युलन्स', 'ॲम्बुलन्स', 'एम्बुलन्स', 'रुग्णवाहिका'],
    UNSURE: ['माहीत नाही', 'माहित नाही', 'सांगता येत नाही', 'कळत नाही', 'mahit nahi', 'kalat nahi'],
    BREATHING: ['श्वास घेत आहे', 'श्वास घेत आहेत', 'श्वास घेतायत', 'श्वास येतोय', 'श्वास आला', 'डोळे उघडले', 'shwas ghet ahe', 'shwas ala'],
    SCARED: ['भीती', 'घाबर', 'bhiti', 'ghabarlo', 'ghabarle'],
    TIRED: ['थकलो', 'थकले', 'दमलो', 'दमले', 'हात दुखत', 'होत नाही', 'thaklo', 'damlo', 'hot nahi'],
    REPEAT: ['पुन्हा सांगा', 'पुन्हा', 'punha', 'punha sanga'],
    NO: ['नाही', 'बेशुद्ध', 'प्रतिसाद देत नाही', 'nahi', 'beshuddh'],
    YES: ['हो', 'होय', 'प्रतिसाद देत', 'ho', 'hoy'],
  },
};

const LATIN = /^[\x00-\x7F]+$/;
const BOUNDARY = /[\s\p{P}\p{S}]/u;

/** Lowercase, NFC, punctuation to spaces, collapse whitespace. Keeps combining marks intact. */
export function normalize(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}'‍‌]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasBoundaries(hay: string, start: number, end: number): boolean {
  const before = start === 0 ? ' ' : hay[start - 1]!;
  const after = end >= hay.length ? ' ' : hay[end]!;
  return BOUNDARY.test(before) && BOUNDARY.test(after);
}

/**
 * Latin phrases and very short phrases must sit on word boundaries ("na" must not match "naadi").
 * Longer native-script phrases match as substrings, so suffixes ("थकान", "களைப்பாக") still count.
 */
export function containsPhrase(normText: string, phrase: string): boolean {
  const p = normalize(phrase);
  if (!p) return false;
  const needBoundary = LATIN.test(p) || [...p].length <= 3;
  let from = 0;
  for (;;) {
    const i = normText.indexOf(p, from);
    if (i < 0) return false;
    if (!needBoundary || hasBoundaries(normText, i, i + p.length)) return true;
    from = i + 1;
  }
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

/** One-edit tolerance for single Latin words of 6+ letters ("breathng", "ambulence"). */
function fuzzyWordMatch(normText: string, phrase: string): boolean {
  const p = normalize(phrase);
  if (!LATIN.test(p) || p.includes(' ') || p.length < 6) return false;
  return normText.split(' ').some((w) => w.length >= 5 && Math.abs(w.length - p.length) <= 1 && levenshtein(w, p) <= 1);
}

export interface Match {
  intent: Intent;
  phrase: string;
}

/**
 * Find the intent in a transcript. Checks the given language and English together, because
 * people code-mix ("saans nahi le rahe, ambulance aa gayi").
 */
export function matchIntent(text: string, lang: Lang | null): Match | null {
  const norm = normalize(text);
  if (!norm) return null;
  const sets = lang && lang !== 'en' ? [PHRASES[lang], EN] : lang === 'en' ? [EN] : Object.values(PHRASES);
  for (const intent of INTENT_ORDER) {
    for (const set of sets) {
      for (const phrase of set[intent] ?? []) {
        if (containsPhrase(norm, phrase)) return { intent, phrase };
      }
    }
  }
  for (const intent of INTENT_ORDER) {
    for (const set of sets) {
      for (const phrase of set[intent] ?? []) {
        if (fuzzyWordMatch(norm, phrase)) return { intent, phrase };
      }
    }
  }
  return null;
}

/** Terms to bias speech recognition towards (Sarvam `keyterms`, max 50). */
export function keyterms(lang: Lang): string[] {
  const out: string[] = [];
  for (const intent of INTENT_ORDER) {
    for (const p of PHRASES[lang][intent] ?? []) {
      if (!LATIN.test(p) || lang === 'en') out.push(p);
    }
  }
  return [...new Set(out)].slice(0, 50);
}

export { PHRASES };
