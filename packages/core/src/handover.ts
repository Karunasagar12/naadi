import type { CoachState } from './machine.js';
import { cprElapsedMs } from './machine.js';
import { LANG_META, type Lang } from './types.js';

export interface HandoverEvent {
  at: number;
  kind: string;
  detail?: string;
}

export interface HandoverSummary {
  /** Plain-English lines for the paramedic, newest facts last. */
  lines: string[];
  /** One paragraph suitable for reading aloud. */
  spoken: string;
  /** How long the beat ran, in milliseconds. */
  cprMs: number;
  collapseToCprSec: number | null;
  /** The same facts in the family's language, where Naadi has the words for it. The crew reads `lines`. */
  family: { lang: Lang; lines: string[] } | null;
}

/** Words for the handover in the family's language. Hindi, Tamil and Telugu so far; others show English. */
interface HandoverWords {
  started: (t: string, practice: boolean) => string;
  finding: Record<'unresponsive' | 'not_breathing' | 'breathing_normal', (t: string) => string>;
  noAnswer: string;
  unsure: string;
  cprStarted: (t: string) => string;
  cprRan: (d: string) => string;
  cprSoFar: (d: string) => string;
  noCpr: string;
  switches: (n: number) => string;
  tired: (n: number) => string;
  rosc: (t: string) => string;
  ambulance: (t: string) => string;
  duration: (m: number, s: number) => string;
}

const WORDS: Partial<Record<Lang, HandoverWords>> = {
  hi: {
    started: (t, p) => `${t} IST: नाड़ी शुरू हुई (${p ? 'अभ्यास' : 'असली'})।`,
    finding: {
      unresponsive: (t) => `${t}: जवाब नहीं दे रहे थे`,
      not_breathing: (t) => `${t}: ठीक से साँस नहीं ले रहे थे`,
      breathing_normal: (t) => `${t}: ठीक से साँस ले रहे थे`,
    },
    noAnswer: ' (सवाल का जवाब नहीं मिला, इसलिए नहीं माना गया)',
    unsure: ' (परिवार को पक्का नहीं पता था, इसलिए नहीं माना गया)',
    cprStarted: (t) => `${t}: हाथों से सीपीआर का मार्गदर्शन शुरू हुआ, 110 प्रति मिनट।`,
    cprRan: (d) => `सीपीआर मार्गदर्शन चला: ${d}।`,
    cprSoFar: (d) => `अब तक सीपीआर मार्गदर्शन: ${d}।`,
    noCpr: 'नाड़ी सीपीआर मार्गदर्शन तक नहीं पहुँची।',
    switches: (n) => `बचाने वाले को बदलने को कहा: ${n} बार।`,
    tired: (n) => `बचाने वाले ने थकान बताई: ${n} बार।`,
    rosc: (t) => `${t}: परिवार ने बताया कि ठीक से साँस ले रहे हैं।`,
    ambulance: (t) => `${t}: एम्बुलेंस टीम ने संभाल लिया।`,
    duration: (m, s) => (m === 0 ? `${s} सेकंड` : s === 0 ? `${m} मिनट` : `${m} मिनट ${s} सेकंड`),
  },
  ta: {
    started: (t, p) => `${t} IST: நாடி தொடங்கியது (${p ? 'பயிற்சி' : 'நேரடி'}).`,
    finding: {
      unresponsive: (t) => `${t}: பதில் அளிக்கவில்லை`,
      not_breathing: (t) => `${t}: சாதாரணமாக மூச்சு விடவில்லை`,
      breathing_normal: (t) => `${t}: சாதாரணமாக மூச்சு விடுகிறார்`,
    },
    noAnswer: ' (கேள்விக்கு பதில் வரவில்லை; இல்லை என்று எடுத்துக்கொள்ளப்பட்டது)',
    unsure: ' (குடும்பத்தினருக்கு உறுதியாகத் தெரியவில்லை; இல்லை என்று எடுத்துக்கொள்ளப்பட்டது)',
    cprStarted: (t) => `${t}: கைகளால் சிபிஆர் வழிகாட்டல் தொடங்கியது, நிமிடத்திற்கு 110.`,
    cprRan: (d) => `சிபிஆர் வழிகாட்டல் நடந்த நேரம்: ${d}.`,
    cprSoFar: (d) => `இதுவரை சிபிஆர் வழிகாட்டல்: ${d}.`,
    noCpr: 'நாடி சிபிஆர் வழிகாட்டல் வரை செல்லவில்லை.',
    switches: (n) => `ஆள் மாற்றச் சொன்னது: ${n} முறை.`,
    tired: (n) => `களைப்பாக இருப்பதாகச் சொன்னது: ${n} முறை.`,
    rosc: (t) => `${t}: சாதாரணமாக மூச்சு விடுவதாகக் குடும்பத்தினர் சொன்னார்கள்.`,
    ambulance: (t) => `${t}: ஆம்புலன்ஸ் குழு பொறுப்பேற்றது.`,
    duration: (m, s) => (m === 0 ? `${s} வினாடி` : s === 0 ? `${m} நிமிடம்` : `${m} நிமிடம் ${s} வினாடி`),
  },
  te: {
    started: (t, p) => `${t} IST: నాడి ప్రారంభమైంది (${p ? 'అభ్యాసం' : 'ప్రత్యక్షం'}).`,
    finding: {
      unresponsive: (t) => `${t}: స్పందించడం లేదు`,
      not_breathing: (t) => `${t}: మామూలుగా ఊపిరి తీసుకోవడం లేదు`,
      breathing_normal: (t) => `${t}: మామూలుగా ఊపిరి తీసుకుంటున్నారు`,
    },
    noAnswer: ' (ప్రశ్నకు జవాబు రాలేదు; లేదు అని తీసుకున్నాం)',
    unsure: ' (కుటుంబానికి ఖచ్చితంగా తెలియలేదు; లేదు అని తీసుకున్నాం)',
    cprStarted: (t) => `${t}: చేతులతో సీపీఆర్ మార్గదర్శనం ప్రారంభమైంది, నిమిషానికి 110.`,
    cprRan: (d) => `సీపీఆర్ మార్గదర్శనం జరిగిన సమయం: ${d}.`,
    cprSoFar: (d) => `ఇప్పటివరకు సీపీఆర్ మార్గదర్శనం: ${d}.`,
    noCpr: 'నాడి సీపీఆర్ మార్గదర్శనం వరకు వెళ్లలేదు.',
    switches: (n) => `మనిషిని మార్చమని చెప్పింది: ${n} సార్లు.`,
    tired: (n) => `అలసిపోయామని చెప్పారు: ${n} సార్లు.`,
    rosc: (t) => `${t}: మామూలుగా ఊపిరి తీసుకుంటున్నారని కుటుంబం చెప్పింది.`,
    ambulance: (t) => `${t}: అంబులెన్స్ బృందం బాధ్యత తీసుకుంది.`,
    duration: (m, s) => (m === 0 ? `${s} సెకన్లు` : s === 0 ? `${m} నిమిషాలు` : `${m} నిమిషాలు ${s} సెకన్లు`),
  },
};

/** Labels on the handover screen and the report, in the family's language. English stays beside them for the crew. */
export interface HandoverUi {
  cprGuidance: string;
  startToCpr: string;
  switchPrompts: string;
  fullTimeline: string;
  scan: string;
  openHere: string;
  readAloud: string;
  share: string;
  inEnglish: string;
  timeline: string;
  summary: string;
  note: string;
  records: Record<string, string>;
}

export const HANDOVER_UI: Partial<Record<Lang, HandoverUi>> = {
  hi: {
    cprGuidance: 'सीपीआर मार्गदर्शन',
    startToCpr: 'शुरुआत से सीपीआर मार्गदर्शन तक',
    switchPrompts: 'बदलने के संकेत',
    fullTimeline: 'टीम के लिए पूरी समय-रेखा',
    scan: 'परिवार के शब्दों और समय वाली रिपोर्ट खोलने के लिए स्कैन करें।',
    openHere: 'इसी फ़ोन पर खोलें',
    readAloud: 'ज़ोर से पढ़ें (अंग्रेज़ी में)',
    share: 'रिपोर्ट भेजें',
    inEnglish: 'टीम के लिए, अंग्रेज़ी में',
    timeline: 'समय-रेखा',
    summary: 'सारांश',
    note: 'समय परिवार के फ़ोन से हैं, IST में। नाड़ी सिर्फ़ ताल बताती है; दबाव की गहराई नहीं माप सकती। यह रिपोर्ट 24 घंटे बाद मिटा दी जाती है।',
    records: {
      responsive: 'जवाब दे रहे हैं',
      unresponsive: 'जवाब नहीं दे रहे',
      breathing_normal: 'ठीक से साँस ले रहे हैं',
      not_breathing: 'ठीक से साँस नहीं ले रहे',
      cpr_started: 'हाथों से सीपीआर का मार्गदर्शन शुरू',
      cpr_resumed: 'सीपीआर फिर शुरू',
      rescuer_tired: 'बचाने वाले थक गए',
      rescuer_scared: 'बचाने वाले डरे हुए थे, हिम्मत दी गई',
      switch_prompt: 'बचाने वाले को बदलने को कहा',
      rosc: 'परिवार के अनुसार साँस आ रही है',
      ambulance_arrived: 'एम्बुलेंस टीम आ गई',
      confirm_declined: 'पुष्टि नहीं हुई, सीपीआर जारी',
    },
  },
  ta: {
    cprGuidance: 'சிபிஆர் வழிகாட்டல்',
    startToCpr: 'தொடக்கத்திலிருந்து சிபிஆர் வழிகாட்டல் வரை',
    switchPrompts: 'ஆள் மாற்ற நினைவூட்டல்கள்',
    fullTimeline: 'குழுவுக்கான முழு நேரவரிசை',
    scan: 'குடும்பத்தினர் சொன்னதும் நேரங்களும் உள்ள அறிக்கையைத் திறக்க ஸ்கேன் செய்யுங்கள்.',
    openHere: 'இந்த போனிலேயே திறக்கவும்',
    readAloud: 'சத்தமாகப் படி (ஆங்கிலத்தில்)',
    share: 'அறிக்கையைப் பகிர்',
    inEnglish: 'குழுவுக்காக, ஆங்கிலத்தில்',
    timeline: 'நேரவரிசை',
    summary: 'சுருக்கம்',
    note: 'நேரங்கள் குடும்பத்தின் போனில் இருந்து, IST-ல். நாடி தாளத்தை மட்டுமே வழிகாட்டுகிறது; அழுத்தத்தின் ஆழத்தை அளக்க முடியாது. இந்த அறிக்கை 24 மணி நேரத்தில் நீக்கப்படும்.',
    records: {
      responsive: 'பதில் அளிக்கிறார்',
      unresponsive: 'பதில் அளிக்கவில்லை',
      breathing_normal: 'சாதாரணமாக மூச்சு விடுகிறார்',
      not_breathing: 'சாதாரணமாக மூச்சு விடவில்லை',
      cpr_started: 'கைகளால் சிபிஆர் வழிகாட்டல் தொடங்கியது',
      cpr_resumed: 'சிபிஆர் மீண்டும் தொடங்கியது',
      rescuer_tired: 'உதவுபவர் களைத்துவிட்டார்',
      rescuer_scared: 'உதவுபவர் பயந்தார், தைரியம் சொல்லப்பட்டது',
      switch_prompt: 'ஆள் மாற்றச் சொன்னது',
      rosc: 'மூச்சு வருவதாகக் குடும்பத்தினர் சொன்னார்கள்',
      ambulance_arrived: 'ஆம்புலன்ஸ் குழு வந்தது',
      confirm_declined: 'உறுதிசெய்யப்படவில்லை, சிபிஆர் தொடர்கிறது',
    },
  },
  te: {
    cprGuidance: 'సీపీఆర్ మార్గదర్శనం',
    startToCpr: 'ప్రారంభం నుండి సీపీఆర్ మార్గదర్శనం వరకు',
    switchPrompts: 'మార్పు సూచనలు',
    fullTimeline: 'బృందం కోసం పూర్తి కాలక్రమం',
    scan: 'కుటుంబం చెప్పిన మాటలు, సమయాలతో ఉన్న నివేదికను తెరవడానికి స్కాన్ చేయండి.',
    openHere: 'ఈ ఫోన్‌లోనే తెరవండి',
    readAloud: 'గట్టిగా చదువు (ఇంగ్లీష్‌లో)',
    share: 'నివేదికను పంచుకోండి',
    inEnglish: 'బృందం కోసం, ఇంగ్లీష్‌లో',
    timeline: 'కాలక్రమం',
    summary: 'సారాంశం',
    note: 'సమయాలు కుటుంబం ఫోన్ నుండి, IST లో. నాడి లయను మాత్రమే చెబుతుంది; నొక్కే లోతును కొలవలేదు. ఈ నివేదిక 24 గంటల తర్వాత తొలగించబడుతుంది.',
    records: {
      responsive: 'స్పందిస్తున్నారు',
      unresponsive: 'స్పందించడం లేదు',
      breathing_normal: 'మామూలుగా ఊపిరి తీసుకుంటున్నారు',
      not_breathing: 'మామూలుగా ఊపిరి తీసుకోవడం లేదు',
      cpr_started: 'చేతులతో సీపీఆర్ మార్గదర్శనం ప్రారంభం',
      cpr_resumed: 'సీపీఆర్ మళ్లీ ప్రారంభం',
      rescuer_tired: 'సహాయం చేసేవారు అలసిపోయారు',
      rescuer_scared: 'సహాయం చేసేవారు భయపడ్డారు, ధైర్యం చెప్పాం',
      switch_prompt: 'మనిషిని మార్చమని చెప్పింది',
      rosc: 'ఊపిరి వస్తోందని కుటుంబం చెప్పింది',
      ambulance_arrived: 'అంబులెన్స్ బృందం వచ్చింది',
      confirm_declined: 'నిర్ధారణ కాలేదు, సీపీఆర్ కొనసాగుతోంది',
    },
  },
};

/** The family-language summary, or null where Naadi has no handover words for that language yet. */
function familyLines(s: CoachState, now: number, events: HandoverEvent[]): { lang: Lang; lines: string[] } | null {
  const w = s.langLocked ? WORDS[s.lang] : undefined;
  if (!w) return null;
  const total = Math.floor(cprElapsedMs(s, now) / 1000);
  const dur = w.duration(Math.floor(total / 60), total % 60);
  const out: string[] = [];
  if (s.startedAt != null) out.push(w.started(istClock(s.startedAt), s.mode === 'practice'));
  for (const f of events) {
    if (f.kind !== 'unresponsive' && f.kind !== 'not_breathing' && f.kind !== 'breathing_normal') continue;
    const note = f.detail === 'no answer' ? w.noAnswer : f.detail === 'unsure' ? w.unsure : '';
    out.push(`${w.finding[f.kind](istClock(f.at))}${note}${s.lang === 'hi' ? '।' : '.'}`);
  }
  if (s.cprStartedAt != null) {
    out.push(w.cprStarted(istClock(s.cprStartedAt)));
    out.push(s.ambulanceAt != null || s.roscAt != null ? w.cprRan(dur) : w.cprSoFar(dur));
  } else out.push(w.noCpr);
  if (s.switchPrompts > 0) out.push(w.switches(s.switchPrompts));
  if (s.tiredCount > 0) out.push(w.tired(s.tiredCount));
  if (s.roscAt != null) out.push(w.rosc(istClock(s.roscAt)));
  if (s.ambulanceAt != null) out.push(w.ambulance(istClock(s.ambulanceAt)));
  return { lang: s.lang, lines: out };
}

/** Clock time in India Standard Time, e.g. "9:42 PM". */
export function istClock(ms: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(new Date(ms))
    .replace(/\s?(am|pm)$/i, (m) => ' ' + m.trim().toUpperCase());
}

function mins(ms: number): string {
  const total = Math.floor(ms / 1000); // same rounding as the mm:ss clocks, so the numbers agree
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${s} seconds`;
  if (s === 0) return `${m} minute${m === 1 ? '' : 's'}`;
  return `${m} min ${s} s`;
}

/**
 * What the family hands to the ambulance crew. Only facts the app actually knows:
 * times it saw, answers it heard and how long the beat ran. It never claims compression
 * depth or quality, because a phone can't measure those.
 */
export function buildHandover(s: CoachState, now: number, events: HandoverEvent[] = []): HandoverSummary {
  const lines: string[] = [];
  const cpr = cprElapsedMs(s, now);
  if (s.startedAt != null) lines.push(`Naadi started at ${istClock(s.startedAt)} IST (${s.mode === 'practice' ? 'practice' : 'live'}).`);
  // Only a language the family chose or spoke; a default is not a fact about them.
  if (s.langLocked) lines.push(`Family spoke ${LANG_META[s.lang].name}.`);
  const findings = events.filter((e) => e.kind === 'unresponsive' || e.kind === 'not_breathing' || e.kind === 'breathing_normal');
  for (const f of findings) {
    const what = f.kind === 'unresponsive' ? 'Not responding' : f.kind === 'not_breathing' ? 'Not breathing normally' : 'Breathing normally';
    lines.push(`${what} at ${istClock(f.at)}${f.detail === 'no answer' ? ' (no answer to the question; treated as no)' : f.detail === 'unsure' ? ' (family not sure; treated as no)' : ''}.`);
  }
  let collapseToCprSec: number | null = null;
  if (s.cprStartedAt != null) {
    // The phone knows how long it guided, not what the hands did, so it says guidance.
    lines.push(`Hands-only CPR guidance started at ${istClock(s.cprStartedAt)}, beat at 110 per minute.`);
    if (s.startedAt != null) collapseToCprSec = Math.round((s.cprStartedAt - s.startedAt) / 1000);
    lines.push(`${s.ambulanceAt != null || s.roscAt != null ? 'CPR guidance ran for' : 'CPR guidance so far'}: ${mins(cpr)}.`);
  } else {
    lines.push('Naadi did not reach CPR guidance.');
  }
  if (s.switchPrompts > 0) lines.push(`Rescuer change prompted ${s.switchPrompts} time${s.switchPrompts === 1 ? '' : 's'}.`);
  if (s.tiredCount > 0) lines.push(`Rescuer said they were tired ${s.tiredCount} time${s.tiredCount === 1 ? '' : 's'}.`);
  if (s.roscAt != null) lines.push(`Family reported normal breathing at ${istClock(s.roscAt)}.`);
  if (s.ambulanceAt != null) lines.push(`Ambulance team took over at ${istClock(s.ambulanceAt)}.`);

  // Read aloud to the crew: the same facts as the screen, in the order they happened.
  const spokenParts: string[] = [];
  const unresp = findings.find((f) => f.kind === 'unresponsive');
  const notBreathing = findings.find((f) => f.kind === 'not_breathing');
  if (unresp) spokenParts.push(`Not responding at ${istClock(unresp.at)}.`);
  if (notBreathing) spokenParts.push(`Not breathing normally at ${istClock(notBreathing.at)}.`);
  if (s.cprStartedAt != null) {
    spokenParts.push(`CPR guidance started at ${istClock(s.cprStartedAt)} and ran for ${mins(cpr)}.`);
  } else {
    spokenParts.push('Naadi did not reach CPR guidance.');
  }
  if (s.switchPrompts > 0) spokenParts.push(`Rescuer change prompted ${s.switchPrompts} time${s.switchPrompts === 1 ? '' : 's'}.`);
  if (s.roscAt != null) spokenParts.push(`Family reported normal breathing at ${istClock(s.roscAt)}.`);
  if (s.ambulanceAt != null) spokenParts.push(`Ambulance team took over at ${istClock(s.ambulanceAt)}.`);
  spokenParts.push('The full timeline is on this screen.');

  return {
    lines,
    spoken: spokenParts.join(' '),
    cprMs: cpr,
    collapseToCprSec,
    family: familyLines(s, now, events),
  };
}
