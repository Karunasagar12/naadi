import { LANGS } from './types.js';
import type { Intent, Lang } from './types.js';

/**
 * Keyword sets per language: native script plus common romanised (Hinglish, Tanglish...) forms.
 * Speech is a small command channel, not a conversation. Anything that would stop or change
 * CPR is confirmed by the state machine before it acts.
 *
 * Order matters: the first intent with a match wins, so specific phrases ("not breathing")
 * come before the words they contain ("breathing", "no"), and doubt ("not sure") beats a
 * report of breathing.
 *
 * Two intents can stop the beat, so they are held to a stricter standard:
 * - BREATHING counts only when it is plain and normal ("breathing normally", "breathing again").
 *   Any negation ("not", "no longer", "hardly", "n't", "stopped") or odd breathing ("funny",
 *   "gasping") means not breathing, as in telephone-CPR guidance.
 * - AMBULANCE means the crew has arrived and names them ("the ambulance is here", "the doctor
 *   came"), never "call the ambulance", "is the ambulance here yet?" or "no ambulance yet".
 *   A bare "they're here" or "aa gaye" (papa, the neighbour...) is ARRIVED, which only answers
 *   the machine's own "has the ambulance team taken over?" question.
 * - YES never counts when the sentence is negated: "he isn't responding" is NO.
 * - A question ("saans le rahe hai kya?", "is he breathing?") decides nothing.
 */
export const INTENT_ORDER: Intent[] = [
  'NOT_BREATHING',
  'UNSURE',
  'BREATHING',
  'AMBULANCE',
  'ARRIVED',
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
    'hardly breathing',
    'no longer breathing',
    'breathing stopped',
    'breath stopped',
    'gasping',
    'gasps',
    "can't breathe",
    'cannot breathe',
    'no pulse',
  ],
  AMBULANCE: [
    'ambulance is here',
    "ambulance's here",
    'ambulance has come',
    'ambulance came',
    'ambulance has arrived',
    'ambulance arrived',
    'ambulance is outside',
    'ambulance reached',
    'ambulance has reached',
    'paramedics are here',
    'paramedic is here',
    'paramedics have arrived',
    'paramedics arrived',
    'paramedics came',
    'crew is here',
    'crew are here',
    'crew has arrived',
    'crew arrived',
    'medical team is here',
    'team is here',
    'team has arrived',
    'team arrived',
    'doctor is here',
    'doctor has come',
    'doctor came',
    'doctor arrived',
    'doctors are here',
  ],
  ARRIVED: ['they are here', "they're here", 'they have arrived', 'they arrived', 'they have come', 'they came', 'here now'],
  UNSURE: ['not sure', "don't know", 'dont know', 'do not know', 'no idea', "can't tell", 'cannot tell', 'unsure', 'maybe'],
  // Plain "breathing" is decided by englishBreathing() below, which looks for negation first.
  BREATHING: [
    'breath is back',
    'woke up',
    'eyes open',
    'opened eyes',
    'opened his eyes',
    'opened her eyes',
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
    'swap',
  ],
  REPEAT: ['repeat', 'say again', 'say that again', 'again', "didn't hear", 'pardon', 'what did you say'],
  // Negated "responding", "awake", "talking" are decided by englishResponsive() below.
  NO: ['no', 'nope', 'unconscious', 'unresponsive', 'no response', 'not moving', 'nothing', 'passed out', 'fainted', 'collapsed', 'limp', 'cold', 'not here', 'not yet', 'not arrived', "haven't arrived", "hasn't arrived", "haven't come", "hasn't come"],
  YES: ['yes', 'yeah', 'yep', 'yup', 'correct', 'responding', 'awake', 'talking', 'answering', 'conscious'],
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
      'haanf',
      'hanf',
    ],
    AMBULANCE: [
      'एम्बुलेंस आ गई',
      'एम्बुलेंस आ गयी',
      'एम्बुलेंस आई',
      'एम्बुलेंस पहुँच गई',
      'एम्बुलेंस पहुँच गया',
      'एम्बुलेंस पहुंच गई',
      'एम्बुलेंस पहुंच गया',
      'एंबुलेंस आ गई',
      'एंबुलेंस आ गयी',
      'एंबुलेंस आई',
      'एंबुलेंस पहुँच गई',
      'एंबुलेंस पहुँच गया',
      'एंबुलेंस पहुंच गई',
      'एंबुलेंस पहुंच गया',
      'एम्बुलेंस वाले आ गए',
      'डॉक्टर आ गए',
      'ambulance aa gayi',
      'ambulance aa gai',
      'ambulance aagayi',
      'ambulance aayi',
      'ambulance aai',
      'ambulance pahunch gayi',
      'ambulance pahunch gaya',
      'ambulance pahunch gaye',
      'ambulance wale aa gaye',
      'doctor aa gaye',
      'doctor aagaye',
    ],
    ARRIVED: ['आ गए', 'आ गये', 'पहुँच गए', 'पहुंच गए', 'aa gaye', 'aagaye', 'pahunch gaye'],
    UNSURE: ['पता नहीं', 'नहीं पता', 'मालूम नहीं', 'शायद', 'समझ नहीं', 'pata nahi', 'pata nahin', 'maloom nahi', 'shayad'],
    BREATHING: [
      'साँस ले रहे',
      'सांस ले रहे',
      'साँस ले रही',
      'सांस ले रही',
      'साँस ले रहा',
      'सांस ले रहा',
      'साँस चल रही',
      'सांस चल रही',
      'साँस चल रहा',
      'सांस चल रहा',
      'साँस चल रहे',
      'सांस चल रहे',
      'साँस आ',
      'सांस आ',
      'होश आ',
      'आँखें खोल',
      'आंखें खोल',
      'saans le rahe',
      'saans le rahi',
      'saans le raha',
      'saans chal rahi',
      'saans chal raha',
      'saans chal rahe',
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
    AMBULANCE: [
      'ஆம்புலன்ஸ் வந்துடுச்சு',
      'ஆம்புலன்ஸ் வந்துருச்சு',
      'ஆம்புலன்ஸ் வந்திருச்சு',
      'ஆம்புலன்ஸ் வந்தாச்சு',
      'ஆம்புலன்ஸ் வந்துவிட்டது',
      'ஆம்புலன்ஸ் வந்தது',
      'ஆம்புலென்ஸ் வந்துடுச்சு',
      'டாக்டர் வந்துட்டாங்க',
      'ambulance vanduchu',
      'ambulance vandhuduchu',
      'ambulance vandhaachu',
      'doctor vandhaanga',
    ],
    ARRIVED: ['வந்துட்டாங்க', 'வந்துவிட்டார்கள்', 'வந்தாச்சு', 'vandhutaanga', 'vandhuttanga', 'vanthutaanga'],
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
    NO: ['இல்லை', 'இல்ல', 'மயக்கம்', 'பதில் இல்ல', 'வரல', 'illa', 'illai', 'mayakkam'],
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
    AMBULANCE: [
      'అంబులెన్స్ వచ్చింది',
      'అంబులెన్స్ వచ్చేసింది',
      'ఆంబులెన్స్ వచ్చింది',
      'ఆంబులెన్స్ వచ్చేసింది',
      'యాంబులెన్స్ వచ్చింది',
      'డాక్టర్ వచ్చారు',
      'ambulance vachindi',
      'ambulance vachesindi',
    ],
    ARRIVED: ['వచ్చేశారు', 'వచ్చేసారు', 'వచ్చారు', 'vachesaru', 'vacharu'],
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
    AMBULANCE: ['ಆಂಬ್ಯುಲೆನ್ಸ್ ಬಂತು', 'ಆಂಬುಲೆನ್ಸ್ ಬಂತು', 'ಆಂಬ್ಯುಲೆನ್ಸ್ ಬಂದಿದೆ', 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ', 'ಡಾಕ್ಟರ್ ಬಂದ', 'ambulance bantu'],
    ARRIVED: ['ಬಂದಿದ್ದಾರೆ', 'ಬಂದ್ರು', 'ಬಂದರು', 'bandiddare', 'bandru'],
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
    AMBULANCE: ['ആംബുലൻസ് വന്നു', 'ആംബുലൻസ് എത്തി', 'ഡോക്ടർ വന്നു', 'ambulance vannu', 'ambulance etthi'],
    ARRIVED: ['അവർ എത്തി', 'അവർ വന്നു', 'avar etthi'],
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
    AMBULANCE: [
      'অ্যাম্বুলেন্স এসেছে',
      'অ্যাম্বুলেন্স এসে গেছে',
      'এম্বুলেন্স এসেছে',
      'এম্বুলেন্স এসে গেছে',
      'অ্যাম্বুলেন্সের লোক এসে',
      'ডাক্তার এসে',
      'ambulance eseche',
    ],
    ARRIVED: ['এসে গেছেন', 'এসে গেছে', 'ese gechhe', 'ese geche'],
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
    AMBULANCE: [
      'अ‍ॅम्ब्युलन्स आली',
      'ॲम्ब्युलन्स आली',
      'अॅम्ब्युलन्स आली',
      'ॲम्बुलन्स आली',
      'एम्बुलन्स आली',
      'रुग्णवाहिका आली',
      'डॉक्टर आले',
      'ambulance aali',
    ],
    ARRIVED: ['ते आले', 'te aale'],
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

/**
 * Words that cancel an intent that could stop the beat (or say something untrue to the
 * rescuer). If any appears anywhere in what was said, that intent is skipped:
 * "ambulance nahi aayi", "வந்துட்டாங்களா?" (have they come?), "थका नहीं" (not tired).
 */
const CANCEL: Partial<Record<Lang, Partial<Record<Intent, string[]>>>> = {
  en: {
    AMBULANCE: ['yet', 'when', 'where', 'whether', 'if', 'soon', 'waiting', 'minutes'],
  },
  hi: {
    AMBULANCE: ['नहीं', 'नही', 'क्या', 'कब', 'nahi', 'nahin', 'kya', 'kab'],
    // "saans le rahe hai kya?" asks; "lagta hai saans le rahe" guesses; "ajeeb saans" is not normal.
    BREATHING: ['क्या', 'kya', 'लगता', 'lagta', 'नहीं', 'नही', 'nahi', 'nahin', 'अजीब', 'ajeeb', 'ajib', 'मुश्किल', 'mushkil', 'खाँस', 'खांस', 'khaans', 'khans'],
    TIRED: ['थका नहीं', 'थकी नहीं', 'थके नहीं', 'नहीं थका', 'नहीं थकी', 'thaka nahi', 'thaki nahi', 'nahi thaka', 'nahi thaki'],
    SCARED: ['डर नहीं', 'नहीं डर', 'dar nahi', 'darr nahi'],
  },
  ta: {
    BREATHING: ['விடுறாங்களா', 'இல்ல', 'மாதிரி', 'தெரியுது', 'இருமு'],
    AMBULANCE: ['இல்ல', 'வரல', 'வரலை', 'வரவில்லை', 'வந்துட்டாங்களா', 'வந்தாச்சா', 'வந்துடுச்சா', 'வந்துச்சா', 'வந்திருச்சா', 'எப்போ', 'எப்ப', 'illa', 'varala'],
  },
  te: { AMBULANCE: ['లేదు', 'రాలేదు', 'ఎప్పుడు', 'ledu', 'raledu'] },
  kn: { AMBULANCE: ['ಇಲ್ಲ', 'ಬಂದಿಲ್ಲ', 'ಯಾವಾಗ', 'illa'] },
  ml: { AMBULANCE: ['ഇല്ല', 'എത്തിയില്ല', 'വന്നില്ല', 'എത്തിയോ', 'വന്നോ', 'എപ്പോൾ', 'illa'] },
  bn: { AMBULANCE: ['না', 'আসেনি', 'কখন', 'কি এসেছে', 'na', 'ashe ni'] },
  mr: { AMBULANCE: ['नाही', 'नाहीत', 'कधी', 'का?', 'nahi'] },
};

/** English words that, just before a phrase, turn it around: "no ambulance yet", "not tired". */
const EN_NEGATORS = new Set([
  'not',
  'no',
  'never',
  'without',
  'hardly',
  'barely',
  'cannot',
  'nobody',
  'none',
]);
const EN_NEGATION = /\b(not|no|never|nobody|without|hardly|barely|cannot|longer)\b|n't\b/;
/** Breathing that is not normal is not breathing, for a bystander deciding whether to push. */
const EN_ABNORMAL =
  /\b(funn\w*|weird\w*|strange\w*|odd\w*|abnormal\w*|unusual\w*|gasp\w*|nois\w*|snor\w*|gurgl\w*|rattl\w*|wheez\w*|chok\w*|cough\w*|irregular\w*|uneven\w*|shallow\w*|heav\w*|labou?r\w*|struggl\w*|difficult\w*|trouble|hard|slow\w*|little|bit|stopped|stop|stops|weak\w*)\b/;
/** A guess is not an answer: "I think he's breathing" means not sure, so CPR is not skipped. */
const EN_DOUBT = /\b(think|thinks|maybe|might|perhaps|guess|probably|seems?|looks? like|kind of|kinda|sort of|believe|hope|possibly|unsure)\b/;
/** Words for "responding" that a negation turns into NO: "he isn't responding", "not awake". */
const EN_RESPONSIVE = /\b(respond\w*|awake|talk\w*|answer\w*|conscious|mov(e|es|ed|ing)|react\w*|speak\w*|wak\w*)\b/;
const EN_QUESTION = /^(is|are|was|were|has|have|had|did|does|do|when|where|will|would|should|can|could|why|how|what)\b/;

function negatedBefore(norm: string, phraseNorm: string): boolean {
  const i = norm.indexOf(phraseNorm);
  if (i < 0) return false;
  const before = norm.slice(0, i).trim().split(' ').slice(-3);
  return before.some((w) => EN_NEGATORS.has(w) || w.endsWith("n't"));
}

/**
 * English mentions of breathing, decided once with the whole sentence in view:
 * "he's not even breathing", "I don't think he's breathing", "breathing funny" are NOT_BREATHING;
 * "breathing normally", "he's breathing again" are BREATHING; "I think he's breathing" is UNSURE;
 * a question decides nothing.
 */
export function englishBreathing(norm: string): 'BREATHING' | 'NOT_BREATHING' | 'UNSURE' | null {
  if (!/\bbreath/.test(norm)) return null;
  if (EN_NEGATION.test(norm) || EN_ABNORMAL.test(norm)) return 'NOT_BREATHING';
  // "was breathing fine but now nothing / gone / not anymore": after a "but" these negate the breathing.
  if (/\b(but|however|though|yet)\b.*\b(nothing|anymore|any more|gone|none)(\s+(now|left|here|there|at all))?$/.test(norm)) return 'NOT_BREATHING';
  if (EN_QUESTION.test(norm)) return null;
  if (EN_DOUBT.test(norm)) return 'UNSURE';
  if (/\bbreath(ing|es|e)?\b.*\b(normal|normally|properly|fine|okay|ok|again|back|regular|regularly|well|good|on (his|her|their) own)\b/.test(norm)) return 'BREATHING';
  if (/\b(started|starting|start|is|are|he's|she's|they're|still|now)\s+(breathing)\b/.test(norm)) return 'BREATHING';
  if (/\bbreath (is|has) (back|come back|returned)\b/.test(norm)) return 'BREATHING';
  return null;
}

/** "He isn't responding", "he's not talking", "won't wake up": NO, never the YES inside them. */
export function englishResponsive(norm: string): 'NO' | null {
  return EN_RESPONSIVE.test(norm) && EN_NEGATION.test(norm) ? 'NO' : null;
}

/** Words that name the crew. With one, a bare "they're here" ("ambulance வந்தாச்சு") is an arrival. */
const CREW = [
  'ambulance', 'ambulence', 'paramedic', 'paramedics', 'doctor', 'doctors', 'crew', 'medical team',
  'एम्बुलेंस', 'एंबुलेंस', 'डॉक्टर', 'ஆம்புலன்ஸ்', 'ஆம்புலென்ஸ்', 'டாக்டர்', 'అంబులెన్స్', 'ఆంబులెన్స్', 'యాంబులెన్స్', 'డాక్టర్',
  'ಆಂಬ್ಯುಲೆನ್ಸ್', 'ಆಂಬುಲೆನ್ಸ್', 'ಡಾಕ್ಟರ್', 'ആംബുലൻസ്', 'ഡോക്ടർ', 'অ্যাম্বুলেন্স', 'এম্বুলেন্স', 'ডাক্তার',
  'अ‍ॅम्ब्युलन्स', 'ॲम्ब्युलन्स', 'अॅम्ब्युलन्स', 'ॲम्बुलन्स', 'एम्बुलन्स', 'रुग्णवाहिका', 'डॉक्टर',
];

export interface Match {
  intent: Intent;
  phrase: string;
}

/** Latin phrases from every language, for romanised speech that speech recognition labels English ("saans nahi le rahe"). */
const ROMANISED: Phrases = (() => {
  const out: Phrases = {};
  for (const [lang, set] of Object.entries(PHRASES) as [Lang, Phrases][]) {
    if (lang === 'en') continue;
    for (const intent of INTENT_ORDER) {
      // Two-letter words ("na", "ha", "ho") are too common in English to trust.
      const latin = (set[intent] ?? []).filter((p) => LATIN.test(p) && normalize(p).length > 2);
      if (latin.length) out[intent] = [...(out[intent] ?? []), ...latin];
    }
  }
  return out;
})();

function cancelled(norm: string, intent: Intent, langs: Lang[]): boolean {
  // A bare "they're here" is held to the same words as "the ambulance is here".
  const key: Intent = intent === 'ARRIVED' ? 'AMBULANCE' : intent;
  for (const l of langs) for (const p of CANCEL[l]?.[key] ?? []) if (containsPhrase(norm, p)) return true;
  return false;
}

/**
 * English loanwords inside Hindi, Tamil and Telugu sentences ("Ambulance aa gayi hai",
 * "ambulance வந்துடுச்சு", "ఆంబులెన్స్ వచ్చింది"). The listener writes them in Latin letters, in the
 * native script, misspelt, or mixed with the other script, so the exact phrases above miss them.
 * Instead of listing every combination, a loanword counts when the word itself (any spelling)
 * is followed within a few words by that language's "has come" verb. The ordinary guards
 * (negation, questions, "not yet") still apply, and the state machine still confirms
 * before anything stops the beat.
 */
type LoanLang = 'hi' | 'ta' | 'te';
const LOAN_LANGS: LoanLang[] = ['hi', 'ta', 'te'];

/**
 * No edit-distance matching here: "beating", "breaking" and "treating" are all one letter from
 * "breathing", and a wrong guess on a beat-stopping word would stop the beat. Only these written
 * spellings count, and only their native-script transliterations below.
 */
const AMBULANCE_LATIN = new Set([
  'ambulance', 'ambulence', 'ambulanse', 'ambulans', 'ambulense', 'ambulaance', 'ambulanc', 'ambulancee',
  'embulance', 'embulence', 'embulans', 'ambalance', 'ambilance',
]);
const BREATHING_LATIN = new Set(['breathing', 'breathe', 'breathin', 'brething', 'breething', 'brithing', 'breathng']);

interface Loanwords {
  /** Native-script stems for the word, matched inside a word so case suffixes still count. */
  ambulance: string[];
  breathing: string[];
  /** Complete "has come" forms, matched as whole words (Latin spelling variants and native script). */
  arrived: string[];
  arrivedWord?: RegExp;
  /** Complete "is on / is happening" forms. */
  breathes: string[];
  /** "not / no / stopped": anywhere in the sentence it turns breathing round. */
  negation: string[];
  /** Partial or weak breathing ("a little", "slowly", "less") is not normal breathing: NOT_BREATHING. */
  weak: string[];
  /** "I think / it seems": a guess, never a confirmation. */
  doubt: string[];
  /** Words that describe abnormal breathing (noisy, intermittent, reversed, gasping, machine). Anywhere in the sentence they make it NOT_BREATHING. */
  abnormal: string[];
}

const LOANWORDS: Record<LoanLang, Loanwords> = {
  hi: {
    ambulance: ['बुलेंस', 'बुलैंस', 'बुलेन्स', 'बुलैन्स', 'बुलन्स', 'बूलेंस', 'बुलांस'],
    breathing: ['ब्रीदिंग', 'ब्रीथिंग', 'ब्रिदिंग', 'ब्रीदींग'],
    arrived: [
      'aa gayi', 'aa gai', 'aa gaya', 'aa gaye', 'aa gyi', 'aa gye', 'aagayi', 'aagai', 'aagaya', 'aagaye', 'a gayi', 'a gai', 'a gaya',
      'aayi', 'aai', 'aaya', 'ayi', 'pahunch gayi', 'pahunch gai', 'pahunch gaya', 'pahunch gaye', 'pahunchi', 'pahunch chuki', 'pahunch chuka',
      'pohonch gayi', 'pohonch gaya', 'aa chuki', 'aa chuka', 'pahunch chuke',
      'आ गई', 'आ गयी', 'आ गया', 'आ गए', 'आ गये', 'आई', 'आयी', 'आया', 'पहुँच गई', 'पहुँच गयी', 'पहुँच गया', 'पहुँच गए', 'पहुंच गई',
      'पहुंच गयी', 'पहुंच गया', 'पहुंच गए', 'पहुंच चुकी', 'पहुंच चुका', 'पहुंच चुके', 'पहुँच चुकी', 'पहुँच चुका', 'पहुँच चुके', 'पहुंची', 'पहुँची', 'आ चुकी', 'आ चुका',
    ],
    breathes: ['ho rahi', 'chal rahi', 'chal raha', 'aa gayi', 'aa gai', 'le rahe', 'le raha', 'le rahi', 'shuru ho gayi', 'हो रही', 'चल रही', 'चल रहा', 'आ गई', 'आ गयी', 'ले रहे', 'ले रहा', 'ले रही', 'शुरू हो गई'],
    negation: ['nahi', 'nahin', 'band', 'ruk', 'नहीं', 'नही', 'बंद', 'रुक'],
    weak: ['thoda', 'thodi', 'thodaa', 'halki', 'halka', 'dheere', 'dhire', 'kam', 'थोड़ा', 'थोड़ी', 'हल्की', 'हल्का', 'धीरे', 'कम'],
    abnormal: [
      // intermittent, noisy, reversed, forced or hiccup-like breathing is not normal breathing
      'kabhi kabhi', 'kabhi', 'awaaz', 'awaz', 'hichki', 'कभी कभी', 'कभी', 'आवाज', 'हिचकी',
      'ulti', 'उल्टी', 'ukhdi', 'ukhadi', 'उखड़ी', 'उखड़', 'atak', 'अटक', 'ghar ghar', 'घर घर', 'ghurghur', 'घुरघुर',
      'kharate', 'kharrate', 'खर्राटे', 'खर्राटा', 'tez', 'तेज', 'tez tez', 'jhatke', 'jhatka', 'झटके', 'झटका', 'lambi', 'lamba', 'लंबी', 'लम्बी',
      'zor', 'jor', 'जोर', 'ज़ोर', 'haanf', 'hanf', 'हांफ', 'हाँफ', 'muh khol', 'muh khul', 'mooh khol', 'मुँह खोल', 'मुंह खोल', 'machine', 'mashin', 'मशीन',
    ],
    doubt: ['lagta', 'lag raha', 'lag rahi', 'jaise', 'jaisi', 'jaisa', 'लगता', 'लग रहा', 'लग रही', 'जैसे', 'जैसी', 'जैसा'],
  },
  ta: {
    ambulance: ['ம்புலன்', 'ம்புலென்', 'ம்புலேன்'],
    breathing: ['ரீத்திங்', 'ரீதிங்', 'ரீத்தின்'],
    arrived: ['வந்துடுச்சு', 'வந்துருச்சு', 'வந்திருச்சு', 'வந்துடுச்சி', 'வந்துடிச்சு', 'வந்திடுச்சு', 'வந்துச்சு', 'வந்தாச்சு', 'வந்துவிட்டது', 'வந்தது', 'வந்துட்டாங்க'],
    arrivedWord: /^van[dt]h?(uchu|uchi|uduchu|uduchi|uruchu|uruchi|aachu|aachi|achu|achi|utu|uttu|iruchu|irukku|iruku|utaanga|uttaanga|utanga|uttanga)$/,
    breathes: ['irukku', 'iruku', 'varudhu', 'varuthu', 'vidraanga', 'vidurar', 'இருக்கு', 'வருது', 'விடுறாங்க', 'விடுது'],
    negation: ['illa', 'illai', 'vidala', 'varala', 'varalai', 'இல்ல', 'இல்லை', 'விடல', 'விடவில்லை', 'வரல', 'வரலை', 'வரவில்லை'],
    weak: ['konjam', 'kammi', 'kammiya', 'mella', 'meduvaa', 'கொஞ்சம்', 'குறைவா', 'குறைவாக', 'மெல்ல', 'கம்மி', 'கம்மியா'],
    abnormal: ['sathama', 'sathamaa', 'satham', 'சத்தமா', 'சத்தம்'],
    doubt: [
      'maadhiri', 'madhiri', 'maathiri', 'மாதிரி', 'தெரியுது',
      'ninaikiren', 'ninaikkiren', 'nenaikiren', 'நினைக்கிறேன்', 'நெனைக்கிறேன்',
      // "please look" / "isn't it": a request or a tag question, not a report
      'paarunga', 'paarungal', 'பாருங்க', 'பாருங்கள்', 'thaane', 'தானே',
    ],
  },
  te: {
    ambulance: ['బులెన్స', 'బులేన్స', 'బులన్స'],
    breathing: ['బ్రీతింగ్', 'బ్రీథింగ్', 'బ్రీదింగ్'],
    arrived: ['వచ్చింది', 'వచ్చేసింది', 'వచ్చిందండి'],
    arrivedWord: /^vac{1,2}h{0,2}(es|esh|ey)?indh?i$/,
    breathes: ['undi', 'vastondi', 'vastundi', 'vachindi', 'vachesindi', 'ఉంది', 'వస్తోంది', 'వచ్చింది', 'తీసుకుంటున్నారు'],
    negation: ['ledu', 'ledhu', 'లేదు'],
    weak: ['koncham', 'konchem', 'takkuva', 'nemmadi', 'nemmadiga', 'కొంచెం', 'తక్కువ', 'నెమ్మది', 'నెమ్మదిగా'],
    abnormal: ['sabdam', 'sabdham', 'శబ్దం', 'appudappudu', 'అప్పుడప్పుడు'],
    doubt: ['anipistondi', 'anipistundi', 'అనిపిస్తోంది', 'అనిపిస్తుంది', 'emo', 'ఏమో', 'kada', 'కదా', 'chuste', 'చూస్తే'],
  },
};

/**
 * Words that make "ambulance ... came" news, a call, a plan or the past, not the crew standing
 * there: "ambulance ka phone aaya", "ambulance aa gayi to batana", "ambulance aayi thi kal".
 * Any one of them anywhere in the sentence refuses the match.
 */
const NOT_AN_ARRIVAL = new Set([
  'call', 'phone', 'fone', 'message', 'msg', 'sms', 'whatsapp', 'bulao', 'bulane', 'bulaane', 'bula', 'bulaya',
  'to', 'toh', 'agar', 'jab', 'tab', 'batana', 'bataana', 'thi', 'tha', 'kal', 'yesterday', 'pehle', 'earlier', 'tomorrow', 'kaal',
  'कॉल', 'फोन', 'मैसेज', 'बुलाओ', 'बुलाने', 'तो', 'अगर', 'जब', 'बताना', 'थी', 'था', 'थे', 'कल', 'पहले',
  // presumptions: "must have come", "I think", "maybe"
  'hogi', 'hoga', 'hoge', 'honge', 'lagta', 'shayad', 'maybe', 'probably', 'must', 'irukkum', 'untundi', 'untadi',
  'ninaikiren', 'nenaikiren', 'emo', 'நினைக்கிறேன்', 'நெனைக்கிறேன்', 'ஏமோ', 'ఏమో',
  'होगी', 'होगा', 'होगे', 'होंगे', 'लगता', 'शायद', 'இருக்கும்', 'ఉంటుంది',
  'கால்', 'போன்', 'மெசேஜ்', 'కాల్', 'ఫోన్', 'మెసేజ్', 'నిన్న', 'నుంచి', 'nunchi', 'nundi',
]);

/** After a breathing verb: past or future ("thi", "jayegi", "irukkum"), so it is not breathing now. */
const NOT_NOW = new Set([
  'thi', 'tha', 'the', 'thy', 'jayegi', 'jayega', 'jayenge', 'jaayegi', 'jaye', 'jaaye', 'hogi', 'hoga', 'honge', 'gi', 'ga', 'irukkum', 'varum',
  'था', 'थी', 'थे', 'जाएगी', 'जायेगी', 'जाएगा', 'जाये', 'जाए', 'होगी', 'होगा', 'होंगे',
]);
/** Tag questions that ask instead of tell: "breathing ho rahi hai na". */
const TAG_QUESTION = new Set(['na', 'ना', 'kya', 'क्या', 'kyaa']);

/** Conditionals and questions asked without a "?": "agar breathing ho rahi hai to", "breathing kaise ho rahi hai". */
const COND_OR_QUESTION = new Set([
  'agar', 'agr', 'अगर', 'jab', 'जब', 'if', 'when', 'whether', 'to', 'toh', 'तो',
  'kaise', 'kya', 'kyaa', 'kyun', 'kyu', 'kab', 'kaun', 'kahan', 'kitna', 'कैसे', 'क्या', 'क्यों', 'कब', 'कौन', 'कहाँ',
  'enna', 'eppo', 'eppadi', 'yen', 'yaar', 'enga', 'என்ன', 'எப்போ', 'எப்படி', 'ஏன்', 'யார்', 'எங்க',
  'ela', 'enduku', 'eppudu', 'emiti', 'ఎలా', 'ఎందుకు', 'ఎప్పుడు', 'ఏమిటి', 'ఏంటి',
]);
/** Tamil "-naa/-aal" and Telugu "-ithe/-te" conditional endings. Not for Hindi: "haal", "saal", "kamaal", "khayal", "sawaal" end the same way. */
const TA_TE_CONDITIONAL = /(naa|ndhaal|aal|ithe)$|(ால்|ன்னா|தால்|ఇతే|ఐతే|టే)$/;
function conditionalOrQuestion(words: string[], taTeEndings: boolean): boolean {
  return words.some((w) => COND_OR_QUESTION.has(w) || (taTeEndings && TA_TE_CONDITIONAL.test(w)));
}
/** Time words that make breathing something other than now ("kal", "pehle"). */
const NOT_TODAY = new Set(['kal', 'kaal', 'pehle', 'yesterday', 'earlier', 'tomorrow', 'कल', 'पहले', 'నిన్న']);
/** Closed list for "ambulance ... has come": crew nouns, adverbs and emphasis only, never a possessive. */
const ARRIVAL_GAP = new Set([
  'ab', 'abhi', 'bhi', 'hi', 'aakhir', 'akhir', 'finally', 'wale', 'wali', 'waale', 'waali', 'vale', 'vali', 'ippo', 'ippodhu', 'vandhu', 'ippudu',
  'अब', 'अभी', 'भी', 'ही', 'आखिर', 'वाले', 'वाली', 'இப்போ', 'ఇప్పుడు',
]);
/** Only particles may sit between "breathing" and its verb; any other word ("machine") breaks the link. */
const GAP_PARTICLES = new Set(['ab', 'abhi', 'bhi', 'hi', 'ippo', 'ippodhu', 'ippudu', 'अब', 'अभी', 'भी', 'ही', 'இப்போ', 'ఇప్పుడు']);

function loanwordAt(words: string[], native: string[], latin: Set<string>): number {
  return words.findIndex((w) => latin.has(w) || native.some((n) => w.includes(n)));
}

/** End index (exclusive) of the phrase (as whole words) starting at or after `from`, within `limit` words; -1 if absent. */
function phraseEnd(words: string[], phrase: string, from: number, limit: number): number {
  const p = normalize(phrase).split(' ');
  for (let i = from; i < Math.min(words.length, from + limit); i++) {
    if (p.every((w, k) => words[i + k] === w)) return i + p.length;
  }
  return -1;
}

/** "ambulance + has come" in this language, however the pieces are spelt, or null. */
function loanAmbulanceArrival(norm: string, lang: LoanLang, tag: boolean): string | null {
  const words = norm.split(' ');
  if (tag || words.some((w) => NOT_AN_ARRIVAL.has(w) || TAG_WORDS.has(w)) || conditionalOrQuestion(words, lang !== 'hi')) return null;
  const lw = LOANWORDS[lang];
  const at = loanwordAt(words, lw.ambulance, AMBULANCE_LATIN);
  if (at < 0) return null;
  // Only a closed list of particles and adverbs may sit between the word and the verb. A possessive
  // or any other content word ("ka bill aaya", "ka number aaya") means the verb belongs to something else.
  let from = at + 1;
  while (from < words.length && ARRIVAL_GAP.has(words[from]!)) from++;
  for (const v of lw.arrived) if (phraseEnd(words, v, from, 1) >= 0) return `${words[at]} ${v}`;
  const w = words[from];
  return w && lw.arrivedWord?.test(w) ? `${words[at]} ${w}` : null;
}

/** Words that begin a new clause: "saans le rahe hain, mujhe thoda paani chahiye" is two things. */
const CLAUSE_STARTERS = new Set([
  'mujhe', 'main', 'mai', 'mera', 'meri', 'mere', 'hum', 'humein', 'मुझे', 'मैं', 'मेरा', 'मेरी', 'मेरे', 'हम',
  'enakku', 'naan', 'எனக்கு', 'நான்', 'naaku', 'nenu', 'నాకు', 'నేను', 'i', "i'm", "i've", 'me', 'my',
  'aur', 'और', 'and', 'ya', 'या',
]);
/** The sentence split into clauses (at punctuation and at the words above), each as normalised words. */
function clausesOf(text: string): string[][] {
  const out: string[][] = [];
  for (const part of text.split(/[,;.!?？।،\n]+/)) {
    let cur: string[] = [];
    for (const w of normalize(part).split(' ').filter(Boolean)) {
      if (CLAUSE_STARTERS.has(w)) {
        if (cur.length) out.push(cur);
        cur = w === 'aur' || w === 'और' || w === 'and' || w === 'ya' || w === 'या' ? [] : [w];
      } else cur.push(w);
    }
    if (cur.length) out.push(cur);
  }
  return out;
}

/** Breath nouns in every language, so "saans ab nahi chal rahi" is read as a breathing clause. */
const BREATH_LATIN = new Set(['saans', 'sans', 'swas', 'shwas', 'swasa', 'swasam', 'shash', 'usiru', 'moochu', 'muchu', 'oopiri', 'opiri', 'oopiree']);
const BREATH_NATIVE = ['साँस', 'सांस', 'श्वास', 'மூச்ச', 'ఊపిరి', 'శ్వాస', 'ಉಸಿರ', 'ശ്വാസ', 'শ্বাস'];
function isBreathNoun(w: string): boolean {
  return BREATH_LATIN.has(w) || BREATHING_LATIN.has(w) || w.startsWith('breath') || BREATH_NATIVE.some((n) => w.includes(n)) || LOAN_LANGS.some((l) => LOANWORDS[l].breathing.some((n) => w.includes(n)));
}
/** "No problem" contains "ledu"/"nahi" but negates nothing about breathing. */
const NOT_A_NEGATION = ['పర్వాలేదు', 'పరవాలేదు', 'పర్లేదు', 'parvaledu', 'paravaledu', 'parledu'];
function negationWordsIn(words: string[]): number[] {
  const hits: number[] = [];
  words.forEach((w, i) => {
    if (NOT_A_NEGATION.some((n) => w.includes(n))) return;
    const lists = LOAN_LANGS.flatMap((l) => LOANWORDS[l].negation);
    if (lists.some((n) => (LATIN.test(n) ? w === n : w.includes(n)))) hits.push(i);
  });
  return hits;
}
/** A clause that begins with one of these answers the one before it: "breathing irukku, aana ippo illa". */
const CONTRAST = new Set(['aana', 'aanaal', 'kani', 'kaani', 'lekin', 'par', 'magar', 'parantu', 'but', 'however', 'though', 'ஆனா', 'ஆனால்', 'కానీ', 'लेकिन', 'पर', 'मगर']);
/** "koi problem nahi": the negation is about a worry, not about breathing. */
const WORRY_WORDS = new Set(['problem', 'dikkat', 'pareshani', 'takleef', 'fikr', 'chinta', 'worry', 'दिक्कत', 'परेशानी', 'तकलीफ', 'फिक्र', 'चिंता']);
/** Words that talk about a call, not about breathing. */
const CALL_WORDS = new Set([
  'call', 'phone', 'fone', 'message', 'msg', 'sms', 'whatsapp', 'bulao', 'bulane', 'bulaane', 'bula', 'bulaya', 'pannunga', 'cheyandi',
  'कॉल', 'फोन', 'मैसेज', 'बुलाओ', 'बुलाने', 'கால்', 'போன்', 'மெசேஜ்', 'కాల్', 'ఫోన్', 'మెసేజ్', 'పిలవండి',
]);
/** Crew, call and worry words: a negation that sits behind one of these belongs to it, not to the breath. */
function isOtherTopic(w: string): boolean {
  return CALL_WORDS.has(w) || WORRY_WORDS.has(w) || CREW.some((c) => (LATIN.test(c) ? w === normalize(c) : w.includes(normalize(c))));
}
/** Particles that may stand around a bare negation: "aana ippo illa", "lekin ab nahi". */
const NEG_PARTICLES = new Set([...ARRIVAL_GAP, 'now', 'still', 'bilkul', 'ippo', 'ippudu', 'ippodhu', 'ab', 'abhi', 'phir', 'again', 'kuch', 'kuchh', 'कुछ', 'onnum', 'ஒண்ணும்', 'ஒன்றும்', 'emi', 'ఏమీ', 'ఏమి']);

/**
 * A negation belongs to the breath word when no crew, call or worry word sits between them. The
 * clause is read by position, not vetoed: speech recognition drops commas, so
 * "saans ab nahi chal rahi doctor ko bulao" is "not breathing" (the doctor comes after), while
 * "saans le rahe hain ambulance nahi aayi" is about the ambulance (it sits between).
 */
function negationBelongsToBreath(words: string[]): boolean {
  const neg = negationWordsIn(words);
  const nouns = words.map((w, i) => (isBreathNoun(w) ? i : -1)).filter((i) => i >= 0);
  return neg.some((n) =>
    nouns.some((b) => {
      const [lo, hi] = b < n ? [b, n] : [n, b];
      return !words.slice(lo + 1, hi).some(isOtherTopic);
    }),
  );
}

/**
 * Within the breathing clause a negation at any distance is "not breathing" ("saans abhi bhi bilkul
 * nahi chal rahi", "breathing ho rahi hai nahi"). After "but" (aana, kani, lekin, par) a negation
 * counts when that part has a breath word of its own or says nothing but the negation
 * ("breathing irukku, aana ippo illa"); "ఊపిరి తీసుకుంటున్నారు కానీ మాట్లాడటం లేదు" (breathing, but not
 * talking) is about talking. In RECOVERY and while asking, a mistake here lands on CPR, the safe side.
 */
function breathNegatedInClause(text: string): boolean {
  const clauses = clausesOf(text);
  let seenNoun = false;
  for (const words of clauses) {
    // Split the clause at "but" words; the first part is normal, later parts follow a contrast.
    const parts: Array<{ words: string[]; afterBut: boolean }> = [{ words: [], afterBut: false }];
    for (const w of words) {
      if (CONTRAST.has(w)) parts.push({ words: [], afterBut: true });
      else parts[parts.length - 1]!.words.push(w);
    }
    for (const part of parts) {
      const hasNoun = part.words.some(isBreathNoun);
      const hasNeg = negationWordsIn(part.words).length > 0;
      if (hasNeg && hasNoun && negationBelongsToBreath(part.words)) return true;
      if (hasNeg && !hasNoun && part.afterBut && seenNoun) {
        const rest = part.words.filter((w, i) => !negationWordsIn(part.words).includes(i) && !NEG_PARTICLES.has(w));
        if (rest.length === 0) return true;
      }
      if (hasNoun) seenNoun = true;
    }
  }
  return false;
}

/**
 * "he stopped", "no, he stopped", "she has stopped", "he stopped breathing": the person stopped.
 * "he stopped crying / talking / moving / responding" says nothing about breathing, so "stopped"
 * counts only at the end of the clause or followed by "breathing" or a particle.
 */
const STOPPED_TAIL = new Set(['breathing', 'again', 'now', 'completely', 'altogether', 'suddenly', 'totally', 'just']);
function personStopped(text: string): boolean {
  const SUBJECTS = new Set(['he', 'she', 'they', "he's", "she's", "they've", "they're"]);
  return clausesOf(text).some((words) =>
    words.some((w, k) => {
      if (w !== 'stopped') return false;
      let j = k - 1;
      while (j >= 0 && ['has', 'have', 'just', 'already'].includes(words[j]!)) j--;
      return j >= 0 && SUBJECTS.has(words[j]!) && words.slice(k + 1).every((x) => STOPPED_TAIL.has(x)) && !words.some((x) => CREW.some((c) => x === c));
    }),
  );
}

/** Question markers that end a sentence without a "?": tag questions and "-aa" endings. */
const TAG_WORDS = new Set(['na', 'ना', 'kya', 'क्या', 'kyaa', 'kada', 'కదా', 'thaane', 'தானே', 'illaya', 'இல்லையா']);
/** Kinship and address words that end in the same vowel sign without asking anything: "அப்பா", "அம்மா". */
const VOCATIVE = new Set(['நல்லா', 'நல்லாவே', 'சரியா', 'வேகமா', 'மெதுவா', 'பாதுகாப்பா', 'బాగా', 'మెల్లగా', 'వేగంగా', 'ஆமா', 'அப்பா', 'அம்மா', 'தாத்தா', 'அண்ணா', 'அக்கா', 'ஐயா', 'அய்யா', 'అమ్మా', 'నాన్నా', 'అక్కా', 'అన్నా', 'తాతా']);
const TA_TE_QUESTION_END = /[ாా]$|ல்ல$/;
/** The last word of a clause carries the Tamil/Telugu question ending. */
function endsAsQuestion(sentence: string): boolean {
  const last = normalize(sentence).split(' ').filter(Boolean).pop();
  return !!last && !VOCATIVE.has(last) && TA_TE_QUESTION_END.test(last);
}
/** A tag question or "-aa" question without a "?": "ambulance aa gayi na", "ambulance vachindi kada", "மூச்சு விடுறாங்கல்ல". */
function askedWithoutMark(text: string): boolean {
  if (normalize(text).split(' ').some((w) => TAG_WORDS.has(w))) return true;
  return text.split(/[,;.!?？।،\n]+/).some(endsAsQuestion);
}

/** The clause(s) holding a word that `hit` recognises; every clause if none does. */
function clausesWith(text: string, hit: (words: string[]) => boolean): { clause: string; near: string; after: string[] } {
  const all = clausesOf(text);
  let idx = all.map((w, i) => (hit(w) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) idx = all.map((_, i) => i);
  // The clause next to it counts too ("kharate le raha hai, saans chal rahi hai"), unless it starts with its own subject ("mujhe tez dard hai").
  const near = new Set(idx);
  for (const i of idx) for (const j of [i - 1, i + 1]) if (all[j] && !CLAUSE_STARTERS.has(all[j]![0]!)) near.add(j);
  const join = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b).map((i) => all[i]!.join(' ')).join(' | ');
  const last = Math.max(...idx);
  return { clause: join(idx), near: join(near), after: all[last + 1] ?? [] };
}

/** Words that may pad a bare qualifier: "thoda thoda", "bahut kam", "not really". */
const QUALIFIER_PADDING = new Set(['bahut', 'bohot', 'bohut', 'ekdum', 'bilkul', 'bas', 'sirf', 'very', 'really', 'so', 'too', 'only', 'just', 'romba', 'chala', 'बहुत', 'बस', 'सिर्फ']);
/**
 * A clause after the breathing clause made only of weak or negation words ("thoda thoda", "konjam",
 * "not really") has no subject or object of its own, so it qualifies the breathing:
 * "breathing ho rahi hai, thoda thoda" is weak breathing.
 */
function onlyQualifies(after: string[], langs: LoanLang[]): boolean {
  if (!after.length || CLAUSE_STARTERS.has(after[0]!)) return false;
  const weak = (w: string) => langs.some((l) => LOANWORDS[l].weak.includes(w));
  const negated = new Set(negationWordsIn(after));
  return after.some((w, i) => weak(w) || negated.has(i)) && after.every((w, i) => weak(w) || negated.has(i) || QUALIFIER_PADDING.has(w));
}

/**
 * Words that cancel or weaken breathing. Negation and "a little" must sit in the breathing clause
 * ("saans le rahe hain, mujhe thoda paani chahiye" is breathing plus a request for water).
 * Descriptions of abnormal breathing and guesses count anywhere in the sentence.
 */
function breathingDoubtIn(text: string, norm: string, langs: LoanLang[], hit: (words: string[]) => boolean): 'NOT_BREATHING' | 'UNSURE' | null {
  const { clause, near, after } = clausesWith(text, hit);
  const inClause = (pick: (l: Loanwords) => string[]) => langs.some((l) => pick(LOANWORDS[l]).some((n) => containsPhrase(clause, n)));
  const anywhere = (pick: (l: Loanwords) => string[]) => langs.some((l) => pick(LOANWORDS[l]).some((n) => containsPhrase(norm, n)));
  const nearby = (pick: (l: Loanwords) => string[]) => langs.some((l) => pick(LOANWORDS[l]).some((n) => containsPhrase(near, n)));
  if (inClause((l) => l.weak) || onlyQualifies(after, langs) || EN_NEGATION.test(clause) || EN_ABNORMAL.test(clause) || nearby((l) => l.abnormal)) return 'NOT_BREATHING';
  if (anywhere((l) => l.doubt) || EN_DOUBT.test(norm)) return 'UNSURE';
  return null;
}

/**
 * Loanword breathing. NOT_BREATHING when anything in its clause negates or weakens it, or the
 * sentence describes abnormal breathing; BREATHING only for a plain "is on" verb right after the
 * word, in the present, not asked.
 */
function loanBreathing(text: string, norm: string, lang: LoanLang, tag: boolean): { intent: 'NOT_BREATHING' | 'BREATHING' | 'UNSURE'; phrase: string } | null {
  const words = norm.split(' ');
  const lw = LOANWORDS[lang];
  const at = loanwordAt(words, lw.breathing, BREATHING_LATIN);
  if (at < 0) return null;
  const phrase = words[at]!;
  const doubt = breathingDoubtIn(text, norm, [lang], (cw) => loanwordAt(cw, lw.breathing, BREATHING_LATIN) >= 0);
  if (doubt) return { intent: doubt, phrase };
  if (tag || words.some((w) => TAG_QUESTION.has(w) || NOT_TODAY.has(w)) || conditionalOrQuestion(words, lang !== 'hi')) return null;
  let from = at + 1;
  while (from < words.length && GAP_PARTICLES.has(words[from]!)) from++;
  for (const v of lw.breathes) {
    const end = phraseEnd(words, v, from, 1);
    if (end < 0) continue;
    if (words.slice(end, end + 3).some((w) => NOT_NOW.has(w))) return null;
    return { intent: 'BREATHING', phrase };
  }
  return null;
}

/** Native-path breathing guard (issue #2): the same words that guard the loanword path guard the plain phrases. */
function nativeBreathingDoubt(text: string, norm: string, langs: LoanLang[], phrases: string[]): 'NOT_BREATHING' | 'UNSURE' | null {
  return breathingDoubtIn(text, norm, langs, (cw) => phrases.some((p) => containsPhrase(cw.join(' '), p)));
}

/** Question words that, in the sentence holding a "yes", make it a question: "kya woh jawab de rahe hain". */
const QUESTION_WORDS = new Set([
  'kya', 'kyaa', 'kaise', 'kab', 'kahan', 'kaun', 'kyun', 'kyu', 'क्या', 'कैसे', 'कब', 'कहाँ', 'कौन', 'क्यों',
  'enna', 'eppo', 'eppadi', 'yen', 'yaar', 'enga', 'என்ன', 'எப்போ', 'எப்படி', 'ஏன்', 'யார்', 'எங்க',
  'ela', 'enduku', 'eppudu', 'emiti', 'ఎలా', 'ఎందుకు', 'ఎప్పుడు', 'ఏమిటి', 'ఏంటి',
  'na', 'ना', 'kada', 'కదా', 'thaane', 'தானே', 'illaya', 'இல்லையா',
]);
/** A bare "yes" with a question mark is still a yes. */
const BARE_YES = new Set(['yes', 'yeah', 'yep', 'yup', 'haan', 'han', 'haanji', 'haan ji', 'ji', 'हाँ', 'हां', 'जी', 'हाँ जी', 'aama', 'aamaa', 'aamam', 'ஆமா', 'ஆமாம்', 'avunu', 'అవును']);
function yesIsAQuestion(text: string, phrase: string): boolean {
  const norm = normalize(text);
  if (BARE_YES.has(norm)) return false;
  // Judge only the sentence that holds the "yes": "Yes, he is awake. What do I do now?" is an answer.
  const sentences = text.split(/(?<=[.!?？।])\s+/);
  const own = sentences.find((sent) => containsPhrase(normalize(sent), phrase));
  const sentence = own ?? text;
  const sn = normalize(sentence);
  if (/[?？]\s*$/.test(sentence.trim()) || EN_QUESTION.test(sn)) return true;
  return sn.split(' ').some((w) => QUESTION_WORDS.has(w)) || endsAsQuestion(sentence);
}

/**
 * Crew words just before a bare arrival phrase, as its subject: "ambulance wale aa gaye". Only
 * particles may sit between ("ab", "wale", "sab"); another noun ("doctor ka beta aa gaye",
 * "డాక్టర్ కొడుకు వచ్చారు") means the crew word belongs to someone else.
 */
const SUBJECT_FILLER = new Set([
  ...ARRIVAL_GAP, 'the', 'sab', 'sabhi', 'log', 'logon', 'team', 'all', 'bhaiya', 'sahab', 'saab', 'sir', 'madam',
  'सब', 'लोग', 'भैया', 'साहब', 'వాళ్ళు', 'వాళ్లు', 'వాళ్ళూ', 'ஆளுங்க', 'ஆட்கள்', 'ஆளுங்களும்',
]);
function crewJustBefore(norm: string, phrase: string): boolean {
  const words = norm.split(' ');
  const p = normalize(phrase).split(' ');
  const isCrew = (w: string) => w === 'medical' || CREW.some((c) => !c.includes(' ') && (LATIN.test(normalize(c)) ? w === normalize(c) : w.includes(normalize(c))));
  for (let i = 0; i + p.length <= words.length; i++) {
    if (!p.every((w, k) => words[i + k] === w)) continue;
    const before = words.slice(Math.max(0, i - 3), i);
    const at = before.findIndex(isCrew);
    if (at < 0) continue;
    // "ke" is allowed only straight after an ambulance word ("ambulance ke log"); "doctor ke bhaiya" is someone's brother.
    const ambulanceWord = /^(ambul|embul)|बुलेंस|बुलैंस|புலன்|ులెన్స/.test(before[at]!);
    if (before.slice(at + 1).every((w, j) => SUBJECT_FILLER.has(w) || (j === 0 && ambulanceWord && (w === 'ke' || w === 'के')))) return true;
  }
  return false;
}

/** Intents that can stop the beat or would be wrong to act on when negated or asked about. */
const GUARDED: Intent[] = ['BREATHING', 'AMBULANCE', 'ARRIVED', 'TIRED', 'SCARED', 'YES'];
/** Intents that a question can never be: "is the ambulance here yet?", "saans le rahe hai kya?". */
const NOT_A_QUESTION: Intent[] = ['BREATHING', 'AMBULANCE', 'ARRIVED'];

/**
 * Find the intent in a transcript. Checks the given language and English together, because
 * people code-mix ("saans nahi le rahe, ambulance aa gayi").
 */
export function matchIntent(text: string, langIn: Lang | null): Match | null {
  // An unknown or missing code is the same as no language: every phrase set is tried, none is undefined.
  const lang: Lang | null = typeof langIn === 'string' && (LANGS as readonly string[]).includes(langIn) ? langIn : null;
  const norm = normalize(text);
  if (!norm) return null;
  const sets: Phrases[] =
    lang && lang !== 'en' ? [PHRASES[lang], EN] : lang === 'en' ? [EN, ROMANISED] : Object.values(PHRASES);
  const cancelLangs: Lang[] = lang
    ? [...new Set<Lang>([lang, 'en', ...(lang === 'en' ? (['hi'] as Lang[]) : [])])]
    : [...(Object.keys(PHRASES) as Lang[])];
  const enBreath = englishBreathing(norm);
  const enResponsive = englishResponsive(norm);
  // Speech recognition writes a question mark in every script; normalize() drops it, so look first.
  const asked = /[?？]/.test(text);
  const enQuestion = EN_QUESTION.test(norm);

  // Loanwords only for the languages that borrow them; with no language known, try all three.
  const loanLangs: LoanLang[] = lang === null ? LOAN_LANGS : LOAN_LANGS.filter((l) => l === lang);
  const tagAsked = askedWithoutMark(text);
  const loanBreath = loanLangs.map((l) => ({ l, r: loanBreathing(text, norm, l, tagAsked) })).find((x) => x.r);
  // "breathing ho rahi hai, ambulance aa gayi" has always been AMBULANCE; a loanword breathing report does not outrank it.
  const loanArrival = loanLangs.some((l) => loanAmbulanceArrival(norm, l, tagAsked) !== null);
  // A plain native or romanised breathing phrase that comes with an abnormal or uncertain word is NOT_BREATHING or UNSURE.
  const guardLangs: LoanLang[] = lang === null || lang === 'en' ? LOAN_LANGS : LOAN_LANGS.filter((l) => l === lang);
  const nativeBreathingHit = sets.some((set) => set !== EN && (set.BREATHING ?? []).some((p) => containsPhrase(norm, p)));
  const nativeBreathPhrases = sets.flatMap((set) => (set !== EN ? set.BREATHING ?? [] : [])).filter((p) => containsPhrase(norm, p));
  const nativeDoubt = nativeBreathingHit ? nativeBreathingDoubt(text, norm, guardLangs, nativeBreathPhrases) : null;
  // A breath noun and a negation in the same clause, however many particles sit between, is "not breathing".
  const negatedBreath = breathNegatedInClause(text) || personStopped(text);

  const allowed = (intent: Intent, phrase: string, set: Phrases): boolean => {
    if (!GUARDED.includes(intent)) return true;
    // A question is never a yes: "is he responding?", "kya woh jawab de rahe hain".
    if (intent === 'YES' && yesIsAQuestion(text, phrase)) return false;
    // "the ambulance is here இல்லை": a negation in any language, even under another language label, cancels an arrival.
    if ((intent === 'AMBULANCE' || intent === 'ARRIVED') && negationWordsIn(norm.split(' ')).length > 0) return false;
    if (asked && NOT_A_QUESTION.includes(intent)) return false;
    // Plain native or romanised breathing phrases get the same refusals as the loanword form:
    // conditionals, questions without "?", tag questions, other times, and a past or future marker after the phrase.
    if (intent === 'BREATHING' && set !== EN) {
      const words = norm.split(' ');
      if (tagAsked || words.some((w) => TAG_QUESTION.has(w) || NOT_TODAY.has(w)) || conditionalOrQuestion(words, set !== PHRASES.hi)) return false;
      const p = normalize(phrase);
      const at = norm.indexOf(p);
      if (at >= 0 && norm.slice(at + p.length).trim().split(' ').slice(0, 3).some((w) => NOT_NOW.has(w))) return false;
    }
    if (cancelled(norm, intent, cancelLangs)) return false;
    // News, calls, plans and the past are not the crew standing there ("ambulance ka phone aaya", "... aayi thi kal").
    if ((intent === 'AMBULANCE' || intent === 'ARRIVED') && (set === ROMANISED || LOAN_LANGS.some((l) => set === PHRASES[l])) && (tagAsked || norm.split(' ').some((w) => NOT_AN_ARRIVAL.has(w)) || conditionalOrQuestion(norm.split(' '), set !== PHRASES.hi))) return false;
    if (set === EN || LATIN.test(phrase)) {
      if (intent === 'YES') return !EN_NEGATION.test(norm);
      if (negatedBefore(norm, normalize(phrase))) return false;
      if (NOT_A_QUESTION.includes(intent) && enQuestion) return false;
      // Breathing words inside an English sentence that says otherwise ("woke up but not breathing").
      if (intent === 'BREATHING' && enBreath && enBreath !== 'BREATHING') return false;
    }
    return true;
  };

  for (const intent of INTENT_ORDER) {
    if (intent === 'NOT_BREATHING' && enBreath === 'NOT_BREATHING') return { intent, phrase: 'breathing (negated)' };
    if (intent === 'NOT_BREATHING' && negatedBreath) return { intent, phrase: 'breathing (negated)' };
    if (intent === 'NOT_BREATHING' && nativeDoubt === 'NOT_BREATHING') return { intent, phrase: 'breathing (abnormal or negated)' };
    if (intent === 'UNSURE' && nativeDoubt === 'UNSURE') return { intent, phrase: 'breathing (a guess)' };
    if (intent === 'SCARED' && enResponsive === 'NO') return { intent: 'NO', phrase: 'responding (negated)' };
    for (const set of sets) {
      for (const phrase of set[intent] ?? []) {
        if (containsPhrase(norm, phrase) && allowed(intent, phrase, set)) {
          if (intent === 'ARRIVED' && crewJustBefore(norm, phrase)) return { intent: 'AMBULANCE', phrase };
          return { intent, phrase };
        }
      }
    }
    if (intent === 'AMBULANCE') {
      for (const l of loanLangs) {
        const phrase = loanAmbulanceArrival(norm, l, tagAsked);
        if (phrase && allowed(intent, phrase, PHRASES[l])) return { intent, phrase };
      }
    }
    if (loanBreath && loanBreath.r!.intent === intent && (intent !== 'BREATHING' || (!loanArrival && allowed(intent, loanBreath.r!.phrase, PHRASES[loanBreath.l])))) {
      return { intent, phrase: `${loanBreath.r!.phrase} (loanword)` };
    }
    if (intent === 'UNSURE' && enBreath === 'UNSURE') return { intent, phrase: 'breathing (a guess)' };
    if (intent === 'BREATHING' && enBreath === 'BREATHING' && !asked && !cancelled(norm, 'BREATHING', cancelLangs)) return { intent, phrase: 'breathing' };
  }
  for (const intent of INTENT_ORDER) {
    // A one-letter slip is fine for "tired" or "repeat", never for words that can stop the beat.
    if (intent === 'AMBULANCE' || intent === 'ARRIVED' || intent === 'BREATHING') continue;
    for (const set of sets) {
      for (const phrase of set[intent] ?? []) {
        if (fuzzyWordMatch(norm, phrase) && allowed(intent, phrase, set)) return { intent, phrase };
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
