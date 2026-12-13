import type { Lang } from '@naadi/core';

/**
 * On-screen text for the /coach2 preview (not spoken lines). Written per language, never
 * machine-translated at run time. Not native-reviewed: see docs/LANGUAGE_REVIEW.md.
 * Wording that already exists in packages/core/src/lines.ts is reused from there, not copied here.
 */
export interface C2Labels {
  start: string;
  startHint: string;
  stepShout: string;
  stepRecovery: string;
  shout: string;
  checkBreathing: string;
  hands: string;
  recovery: string;
  rest: string;
  handover: string;
  stopBreathing: string;
  stopAmbulance: string;
  toastPreview: string;
  countAloud: string;
  /** Shown on the push screen where the language has no recorded count: the count is on screen only. */
  countOnScreen: string;
  summaryUnavailable: string;
  cprTime: string;
  reportLink: string;
  previewTag: string;
  next: string;
}

export const C2: Record<Lang, C2Labels> = {
  en: {
    start: 'Start',
    startHint: "You're not alone. Step by step.",
    stepShout: 'Tap and shout',
    stepRecovery: 'Recovery position',
    shout: 'Tap their shoulders and shout.',
    checkBreathing: 'Look at the chest. Are they breathing normally?',
    hands: 'Heel of one hand on the centre of the chest. Other hand on top.',
    recovery: 'Turn them gently onto their side. Keep watching their breathing.',
    rest: 'Keep pushing. The count resumes in a moment.',
    handover: 'Show this to the ambulance team.',
    stopBreathing: "They're breathing",
    stopAmbulance: 'Ambulance crew is here',
    toastPreview: 'Preview: this would stop the count.',
    previewTag: 'Preview',
    next: 'Next',
    countAloud: 'Count aloud',
    countOnScreen: 'The count is shown on the screen only, not spoken.',
    summaryUnavailable: 'The full summary is on the report link.',
    cprTime: 'CPR time',
    reportLink: 'Full report',
  },
  hi: {
    start: 'शुरू करें',
    startHint: 'आप अकेले नहीं हैं। एक-एक कदम।',
    stepShout: 'थपथपाएँ और पुकारें',
    stepRecovery: 'करवट की स्थिति',
    shout: 'कंधे थपथपाएँ और ज़ोर से पुकारें।',
    checkBreathing: 'छाती देखें। क्या वे सामान्य रूप से साँस ले रहे हैं?',
    hands: 'छाती के बीच में एक हथेली की एड़ी रखें। दूसरा हाथ ऊपर।',
    recovery: 'उन्हें धीरे से करवट दिलाएँ। साँस पर नज़र रखें।',
    rest: 'दबाते रहें। गिनती थोड़ी देर में फिर शुरू होगी।',
    handover: 'यह एम्बुलेंस टीम को दिखाएँ।',
    stopBreathing: 'वे साँस ले रहे हैं',
    stopAmbulance: 'एम्बुलेंस टीम आ गई है',
    toastPreview: 'प्रीव्यू: इससे गिनती रुक जाएगी।',
    previewTag: 'प्रीव्यू',
    next: 'आगे',
    countAloud: 'गिनती बोलें',
    countOnScreen: 'गिनती सिर्फ़ स्क्रीन पर है, बोली नहीं जाएगी।',
    summaryUnavailable: 'पूरा सारांश रिपोर्ट लिंक पर है।',
    cprTime: 'सीपीआर का समय',
    reportLink: 'पूरी रिपोर्ट',
  },
  ta: {
    start: 'தொடங்கு',
    startHint: 'நீங்கள் தனியாக இல்லை. ஒவ்வொரு படியாக.',
    stepShout: 'தட்டுங்கள், கூப்பிடுங்கள்',
    stepRecovery: 'பக்கவாட்டு நிலை',
    shout: 'தோள்களைத் தட்டி, சத்தமாகக் கூப்பிடுங்கள்.',
    checkBreathing: 'மார்பைப் பாருங்கள். சாதாரணமாகச் சுவாசிக்கிறார்களா?',
    hands: 'மார்பின் நடுவில் ஒரு கையின் அடிப்பகுதியை வையுங்கள். மற்றொரு கை மேலே.',
    recovery: 'மெதுவாக ஒரு பக்கமாகத் திருப்புங்கள். சுவாசத்தைக் கவனியுங்கள்.',
    rest: 'தொடர்ந்து அழுத்துங்கள். எண்ணுதல் சற்று நேரத்தில் தொடரும்.',
    handover: 'இதை ஆம்புலன்ஸ் குழுவிடம் காட்டுங்கள்.',
    stopBreathing: 'சுவாசிக்கிறார்கள்',
    stopAmbulance: 'ஆம்புலன்ஸ் குழு வந்துவிட்டது',
    toastPreview: 'முன்னோட்டம்: இது எண்ணுவதை நிறுத்தும்.',
    previewTag: 'முன்னோட்டம்',
    next: 'அடுத்து',
    countAloud: 'சத்தமாக எண்ணவும்',
    countOnScreen: 'எண்ணிக்கை திரையில் மட்டும் தெரியும்; சொல்லப்படாது.',
    summaryUnavailable: 'முழு சுருக்கம் அறிக்கை இணைப்பில் உள்ளது.',
    cprTime: 'சிபிஆர் நேரம்',
    reportLink: 'முழு அறிக்கை',
  },
  te: {
    start: 'ప్రారంభించండి',
    startHint: 'మీరు ఒంటరి కాదు. అడుగడుగునా.',
    stepShout: 'తట్టి పిలవండి',
    stepRecovery: 'పక్క భంగిమ',
    shout: 'భుజాలను తట్టి, గట్టిగా పిలవండి.',
    checkBreathing: 'ఛాతీని చూడండి. సాధారణంగా శ్వాస తీసుకుంటున్నారా?',
    hands: 'ఛాతీ మధ్యలో ఒక చేతి అరచేతి అడుగు భాగం ఉంచండి. రెండో చేయి దానిపై.',
    recovery: 'నెమ్మదిగా పక్కకు తిప్పండి. శ్వాసను గమనిస్తూ ఉండండి.',
    rest: 'నొక్కుతూ ఉండండి. లెక్కింపు కాసేపట్లో మళ్లీ మొదలవుతుంది.',
    handover: 'దీన్ని అంబులెన్స్ బృందానికి చూపించండి.',
    stopBreathing: 'శ్వాస తీసుకుంటున్నారు',
    stopAmbulance: 'అంబులెన్స్ బృందం వచ్చింది',
    toastPreview: 'ప్రివ్యూ: ఇది లెక్కింపును ఆపుతుంది.',
    previewTag: 'ప్రివ్యూ',
    next: 'తదుపరి',
    countAloud: 'బిగ్గరగా లెక్కించండి',
    countOnScreen: 'లెక్క స్క్రీన్‌పై మాత్రమే కనిపిస్తుంది; చెప్పబడదు.',
    summaryUnavailable: 'పూర్తి సారాంశం రిపోర్ట్ లింక్‌లో ఉంది.',
    cprTime: 'సీపీఆర్ సమయం',
    reportLink: 'పూర్తి రిపోర్ట్',
  },
  kn: {
    start: 'ಪ್ರಾರಂಭಿಸಿ',
    startHint: 'ನೀವು ಒಬ್ಬರೇ ಅಲ್ಲ. ಹಂತ ಹಂತವಾಗಿ.',
    stepShout: 'ತಟ್ಟಿ ಕರೆಯಿರಿ',
    stepRecovery: 'ಪಕ್ಕದ ಸ್ಥಿತಿ',
    shout: 'ಭುಜ ತಟ್ಟಿ, ಜೋರಾಗಿ ಕರೆಯಿರಿ.',
    checkBreathing: 'ಎದೆಯನ್ನು ನೋಡಿ. ಸಾಮಾನ್ಯವಾಗಿ ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆಯೇ?',
    hands: 'ಎದೆಯ ಮಧ್ಯದಲ್ಲಿ ಒಂದು ಕೈಯ ಅಂಗೈ ಬುಡ ಇಡಿ. ಇನ್ನೊಂದು ಕೈ ಮೇಲೆ.',
    recovery: 'ನಿಧಾನವಾಗಿ ಒಂದು ಪಕ್ಕಕ್ಕೆ ತಿರುಗಿಸಿ. ಉಸಿರನ್ನು ಗಮನಿಸುತ್ತಿರಿ.',
    rest: 'ಒತ್ತುತ್ತಲೇ ಇರಿ. ಎಣಿಕೆ ಸ್ವಲ್ಪ ಹೊತ್ತಿನಲ್ಲಿ ಮತ್ತೆ ಶುರುವಾಗುತ್ತದೆ.',
    handover: 'ಇದನ್ನು ಆಂಬ್ಯುಲೆನ್ಸ್ ತಂಡಕ್ಕೆ ತೋರಿಸಿ.',
    stopBreathing: 'ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ',
    stopAmbulance: 'ಆಂಬ್ಯುಲೆನ್ಸ್ ತಂಡ ಬಂದಿದೆ',
    toastPreview: 'ಪ್ರಿವ್ಯೂ: ಇದು ಎಣಿಕೆಯನ್ನು ನಿಲ್ಲಿಸುತ್ತದೆ.',
    previewTag: 'ಪ್ರಿವ್ಯೂ',
    next: 'ಮುಂದೆ',
    countAloud: 'ಜೋರಾಗಿ ಎಣಿಸಿ',
    countOnScreen: 'ಎಣಿಕೆ ಪರದೆಯ ಮೇಲೆ ಮಾತ್ರ ಕಾಣಿಸುತ್ತದೆ; ಹೇಳಲಾಗುವುದಿಲ್ಲ.',
    summaryUnavailable: 'ಪೂರ್ಣ ಸಾರಾಂಶ ವರದಿಯ ಲಿಂಕ್‌ನಲ್ಲಿದೆ.',
    cprTime: 'ಸಿಪಿಆರ್ ಸಮಯ',
    reportLink: 'ಪೂರ್ಣ ವರದಿ',
  },
  ml: {
    start: 'തുടങ്ങുക',
    startHint: 'നിങ്ങൾ ഒറ്റയ്ക്കല്ല. ഓരോ ഘട്ടമായി.',
    stepShout: 'തട്ടി വിളിക്കുക',
    stepRecovery: 'വശം ചരിഞ്ഞ നില',
    shout: 'തോളിൽ തട്ടി, ഉറക്കെ വിളിക്കുക.',
    checkBreathing: 'നെഞ്ചിലേക്ക് നോക്കൂ. സാധാരണ പോലെ ശ്വസിക്കുന്നുണ്ടോ?',
    hands: 'നെഞ്ചിന്റെ നടുവിൽ ഒരു കൈയുടെ ഉള്ളംകൈയുടെ ചുവട് വയ്ക്കുക. മറ്റേ കൈ മുകളിൽ.',
    recovery: 'പതുക്കെ ഒരു വശത്തേക്ക് തിരിക്കുക. ശ്വാസം ശ്രദ്ധിച്ചുകൊണ്ടിരിക്കുക.',
    rest: 'അമർത്തിക്കൊണ്ടിരിക്കുക. എണ്ണൽ അല്പസമയത്തിനകം വീണ്ടും തുടങ്ങും.',
    handover: 'ഇത് ആംബുലൻസ് സംഘത്തെ കാണിക്കുക.',
    stopBreathing: 'ശ്വസിക്കുന്നുണ്ട്',
    stopAmbulance: 'ആംബുലൻസ് സംഘം എത്തി',
    toastPreview: 'പ്രിവ്യൂ: ഇത് എണ്ണൽ നിർത്തും.',
    previewTag: 'പ്രിവ്യൂ',
    next: 'അടുത്തത്',
    countAloud: 'ഉറക്കെ എണ്ണുക',
    countOnScreen: 'എണ്ണം സ്ക്രീനിൽ മാത്രം കാണിക്കും; പറയില്ല.',
    summaryUnavailable: 'പൂർണ്ണ സംഗ്രഹം റിപ്പോർട്ട് ലിങ്കിലുണ്ട്.',
    cprTime: 'സിപിആർ സമയം',
    reportLink: 'പൂർണ്ണ റിപ്പോർട്ട്',
  },
  bn: {
    start: 'শুরু করুন',
    startHint: 'আপনি একা নন। ধাপে ধাপে।',
    stepShout: 'চাপড় দিন, ডাকুন',
    stepRecovery: 'কাত অবস্থান',
    shout: 'কাঁধে চাপড় দিয়ে জোরে ডাকুন।',
    checkBreathing: 'বুকের দিকে তাকান। স্বাভাবিকভাবে শ্বাস নিচ্ছেন কি?',
    hands: 'বুকের মাঝখানে এক হাতের তালুর গোড়া রাখুন। অন্য হাত তার উপরে।',
    recovery: 'আস্তে করে কাত করে শোয়ান। শ্বাস লক্ষ্য করতে থাকুন।',
    rest: 'চাপ দিতে থাকুন। গোনা একটু পরে আবার শুরু হবে।',
    handover: 'এটি অ্যাম্বুলেন্স দলকে দেখান।',
    stopBreathing: 'শ্বাস নিচ্ছেন',
    stopAmbulance: 'অ্যাম্বুলেন্স দল এসেছে',
    toastPreview: 'প্রিভিউ: এতে গোনা থেমে যাবে।',
    previewTag: 'প্রিভিউ',
    next: 'পরের',
    countAloud: 'জোরে গুনুন',
    countOnScreen: 'গণনা শুধু স্ক্রিনে দেখা যাবে, বলা হবে না।',
    summaryUnavailable: 'পুরো সারাংশ রিপোর্ট লিঙ্কে আছে।',
    cprTime: 'সিপিআর সময়',
    reportLink: 'পূর্ণ রিপোর্ট',
  },
  mr: {
    start: 'सुरू करा',
    startHint: 'तुम्ही एकटे नाही. एक एक पाऊल.',
    stepShout: 'थोपटा, हाक मारा',
    stepRecovery: 'कुशीवरची स्थिती',
    shout: 'खांद्यावर थोपटा आणि मोठ्याने हाक मारा.',
    checkBreathing: 'छातीकडे पाहा. ते नेहमीसारखा श्वास घेत आहेत का?',
    hands: 'छातीच्या मध्यभागी एका हाताचा तळवा ठेवा. दुसरा हात त्यावर.',
    recovery: 'हळूच एका कुशीवर वळवा. श्वासावर लक्ष ठेवा.',
    rest: 'दाबत राहा. मोजणी थोड्या वेळात पुन्हा सुरू होईल.',
    handover: 'हे रुग्णवाहिका पथकाला दाखवा.',
    stopBreathing: 'ते श्वास घेत आहेत',
    stopAmbulance: 'रुग्णवाहिका पथक आले आहे',
    toastPreview: 'प्रीव्ह्यू: यामुळे मोजणी थांबेल.',
    previewTag: 'प्रीव्ह्यू',
    next: 'पुढे',
    countAloud: 'मोठ्याने मोजा',
    countOnScreen: 'मोजणी फक्त स्क्रीनवर दिसेल, बोलली जाणार नाही.',
    summaryUnavailable: 'संपूर्ण सारांश रिपोर्ट लिंकवर आहे.',
    cprTime: 'सीपीआर वेळ',
    reportLink: 'संपूर्ण रिपोर्ट',
  },
};

export function c2(lang: Lang, key: keyof C2Labels): string {
  return C2[lang][key];
}

/**
 * Extra on-screen text for the live coach, in all eight languages. English and Hindi run on GPT-Live; the other six on the text
 * transport (the speech proxy listens, recorded clips speak). Written per language, never machine-translated at run time. Not
 * native-reviewed (docs/LANGUAGE_REVIEW.md).
 */
export interface C2LiveLabels {
  connecting: string;
  cantHearButtons: string;
  handsReady: string;
  /** The two answer buttons on the question screens (en and hi flows; written for all eight, not native-reviewed). */
  answerAwake: string;
  answerNoResponse: string;
  answerBreathing: string;
  answerNotBreathing: string;
  notBreathing: string;
  resume: string;
  tapForSound: string;
  leash: string;
  connectionLost: string;
}

export const C2_LIVE: Record<Lang, C2LiveLabels> = {
  en: {
    connecting: 'Connecting…',
    cantHearButtons: "I can't hear you. Use the buttons.",
    handsReady: 'My hands are ready',
    answerAwake: 'Yes, awake',
    answerNoResponse: 'No response',
    answerBreathing: 'Yes, breathing',
    answerNotBreathing: 'Not breathing or not sure',
    notBreathing: 'They stopped breathing',
    resume: 'Start CPR again',
    tapForSound: 'Tap to turn the sound back on',
    leash: 'Presenter view',
    connectionLost: 'The connection dropped. Keep going. Use the buttons.',
  },
  hi: {
    connecting: 'जुड़ रहे हैं…',
    cantHearButtons: 'मुझे आपकी आवाज़ नहीं आ रही। बटन दबाइए।',
    handsReady: 'मेरे हाथ तैयार हैं',
    answerAwake: 'हाँ, होश में हैं',
    answerNoResponse: 'कोई जवाब नहीं',
    answerBreathing: 'हाँ, साँस ले रहे हैं',
    answerNotBreathing: 'साँस नहीं या पता नहीं',
    notBreathing: 'उन्होंने साँस लेना बंद कर दिया',
    resume: 'सीपीआर फिर शुरू करें',
    tapForSound: 'आवाज़ फिर चालू करने के लिए छुएँ',
    leash: 'प्रस्तुतकर्ता दृश्य',
    connectionLost: 'कनेक्शन टूट गया। जारी रखिए। बटन इस्तेमाल कीजिए।',
  },
  ta: {
    connecting: 'இணைக்கிறது…',
    cantHearButtons: 'உங்கள் குரல் கேட்கவில்லை. பொத்தான்களைப் பயன்படுத்துங்கள்.',
    handsReady: 'என் கைகள் தயார்',
    answerAwake: 'ஆம், விழித்திருக்கிறார்',
    answerNoResponse: 'பதில் இல்லை',
    answerBreathing: 'ஆம், மூச்சு விடுகிறார்',
    answerNotBreathing: 'மூச்சு இல்லை அல்லது தெரியவில்லை',
    notBreathing: 'அவர்கள் மூச்சு விடுவதை நிறுத்திவிட்டார்கள்',
    resume: 'CPR-ஐ மீண்டும் தொடங்கு',
    tapForSound: 'ஒலியை மீண்டும் இயக்கத் தொடுங்கள்',
    leash: 'வழங்குநர் காட்சி',
    connectionLost: 'இணைப்பு துண்டிக்கப்பட்டது. தொடர்ந்து அழுத்துங்கள். பொத்தான்களைப் பயன்படுத்துங்கள்.',
  },
  te: {
    connecting: 'కనెక్ట్ అవుతోంది…',
    cantHearButtons: 'మీ మాట వినిపించడం లేదు. బటన్లను వాడండి.',
    handsReady: 'నా చేతులు సిద్ధంగా ఉన్నాయి',
    answerAwake: 'అవును, స్పృహలో ఉన్నారు',
    answerNoResponse: 'స్పందన లేదు',
    answerBreathing: 'అవును, ఊపిరి తీసుకుంటున్నారు',
    answerNotBreathing: 'ఊపిరి లేదు లేదా తెలియదు',
    notBreathing: 'వారు ఊపిరి తీసుకోవడం ఆపేశారు',
    resume: 'సీపీఆర్ మళ్ళీ మొదలుపెట్టండి',
    tapForSound: 'శబ్దాన్ని మళ్ళీ ఆన్ చేయడానికి తాకండి',
    leash: 'ప్రెజెంటర్ వీక్షణ',
    connectionLost: 'కనెక్షన్ తెగిపోయింది. కొనసాగించండి. బటన్లను వాడండి.',
  },
  kn: {
    connecting: 'ಸಂಪರ್ಕಿಸಲಾಗುತ್ತಿದೆ…',
    cantHearButtons: 'ನಿಮ್ಮ ಧ್ವನಿ ಕೇಳಿಸುತ್ತಿಲ್ಲ. ಬಟನ್‌ಗಳನ್ನು ಬಳಸಿ.',
    handsReady: 'ನನ್ನ ಕೈಗಳು ಸಿದ್ಧವಾಗಿವೆ',
    answerAwake: 'ಹೌದು, ಎಚ್ಚರವಿದ್ದಾರೆ',
    answerNoResponse: 'ಪ್ರತಿಕ್ರಿಯೆ ಇಲ್ಲ',
    answerBreathing: 'ಹೌದು, ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆ',
    answerNotBreathing: 'ಉಸಿರಾಟ ಇಲ್ಲ ಅಥವಾ ಗೊತ್ತಿಲ್ಲ',
    notBreathing: 'ಅವರು ಉಸಿರಾಡುವುದನ್ನು ನಿಲ್ಲಿಸಿದ್ದಾರೆ',
    resume: 'ಸಿಪಿಆರ್ ಮತ್ತೆ ಆರಂಭಿಸಿ',
    tapForSound: 'ಧ್ವನಿಯನ್ನು ಮತ್ತೆ ಆನ್ ಮಾಡಲು ಸ್ಪರ್ಶಿಸಿ',
    leash: 'ಪ್ರಸ್ತುತಕರ್ತರ ನೋಟ',
    connectionLost: 'ಸಂಪರ್ಕ ಕಡಿತಗೊಂಡಿದೆ. ಮುಂದುವರಿಸಿ. ಬಟನ್‌ಗಳನ್ನು ಬಳಸಿ.',
  },
  ml: {
    connecting: 'ബന്ധിപ്പിക്കുന്നു…',
    cantHearButtons: 'നിങ്ങളുടെ ശബ്ദം കേൾക്കുന്നില്ല. ബട്ടണുകൾ ഉപയോഗിക്കുക.',
    handsReady: 'എന്റെ കൈകൾ തയ്യാറാണ്',
    answerAwake: 'അതെ, ബോധമുണ്ട്',
    answerNoResponse: 'പ്രതികരണമില്ല',
    answerBreathing: 'അതെ, ശ്വസിക്കുന്നുണ്ട്',
    answerNotBreathing: 'ശ്വാസമില്ല അല്ലെങ്കിൽ ഉറപ്പില്ല',
    notBreathing: 'അവർ ശ്വസിക്കുന്നത് നിർത്തി',
    resume: 'സിപിആർ വീണ്ടും തുടങ്ങുക',
    tapForSound: 'ശബ്ദം വീണ്ടും ഓണാക്കാൻ തൊടുക',
    leash: 'അവതാരകന്റെ കാഴ്ച',
    connectionLost: 'കണക്ഷൻ നഷ്ടപ്പെട്ടു. തുടരുക. ബട്ടണുകൾ ഉപയോഗിക്കുക.',
  },
  bn: {
    connecting: 'সংযোগ হচ্ছে…',
    cantHearButtons: 'আপনার কথা শুনতে পাচ্ছি না। বোতামগুলো ব্যবহার করুন।',
    handsReady: 'আমার হাত প্রস্তুত',
    answerAwake: 'হ্যাঁ, জেগে আছেন',
    answerNoResponse: 'সাড়া নেই',
    answerBreathing: 'হ্যাঁ, শ্বাস নিচ্ছেন',
    answerNotBreathing: 'শ্বাস নেই বা নিশ্চিত নই',
    notBreathing: 'উনি শ্বাস নেওয়া বন্ধ করেছেন',
    resume: 'সিপিআর আবার শুরু করুন',
    tapForSound: 'শব্দ আবার চালু করতে ছুঁয়ে দিন',
    leash: 'উপস্থাপক দৃশ্য',
    connectionLost: 'সংযোগ বিচ্ছিন্ন হয়েছে। চালিয়ে যান। বোতামগুলো ব্যবহার করুন।',
  },
  mr: {
    connecting: 'जोडत आहे…',
    cantHearButtons: 'तुमचा आवाज ऐकू येत नाही. बटणे वापरा.',
    handsReady: 'माझे हात तयार आहेत',
    answerAwake: 'हो, शुद्धीवर आहेत',
    answerNoResponse: 'प्रतिसाद नाही',
    answerBreathing: 'हो, श्वास घेत आहेत',
    answerNotBreathing: 'श्वास नाही किंवा खात्री नाही',
    notBreathing: 'त्यांनी श्वास घेणे थांबवले',
    resume: 'सीपीआर पुन्हा सुरू करा',
    tapForSound: 'आवाज पुन्हा सुरू करण्यासाठी स्पर्श करा',
    leash: 'सादरकर्ता दृश्य',
    connectionLost: 'कनेक्शन तुटले. चालू ठेवा. बटणे वापरा.',
  },
};

export function c2live(lang: Lang, key: keyof C2LiveLabels): string {
  return C2_LIVE[lang][key];
}
