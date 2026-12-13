import type { Lang } from '@naadi/core';

/**
 * The operator's own lines, written by hand per language (never machine-translated at run time). They live here,
 * not in `packages/core/src/lines.ts`, because the phone line may not edit core. The Hindi lines are NOT yet
 * reviewed by a native speaker (docs/LANGUAGE_REVIEW.md).
 */
export interface OperatorLineSet {
  /** The operator's first words. The operator never says "demo", and never says that this is 108. */
  opening: string;
  /** The one-line text message. `link` is appended after it. */
  sms: string;
  /** The text sent when the call dropped with compressions running. `link` is appended after it. */
  dropped: string;
  /** Said by the server itself if nothing usable was heard after the greeting: the caller never hears long silence. */
  firstQuestion: string;
  /** Said when the silence goes on (and for a caller turn the voice did not answer in time). */
  stillHere: string;
  endNotEmergency: string;
  /** No transcript of the caller ever arrived: the operator says so, and points to the text link and 108. */
  cannotHear: string;
  /** Another kind of emergency (chest pain while awake, an accident, bleeding...): nothing is dispatched, nothing is promised. */
  otherEmergency: string;
  /** The patient is a child or a baby: this coach is for adults only. */
  childPatient: string;
  /** "Is this 108?" or "are you a person?" */
  notA108: string;
  endOtherEmergency: string;
  /** Said once, as the screen takes over and the call ends. */
  handoverClose: string;
  /** Said once, before a call is cut at its time limit while compressions are running. */
  timeLimit: string;
}

export const OPERATOR_LINES: Record<'en' | 'hi', OperatorLineSet> = {
  en: {
    opening: "Naadi emergency coach. Tell me what's happened.",
    sms: 'Naadi CPR coach. Open:',
    dropped: 'Call dropped. Open:',
    firstQuestion: 'Is someone hurt, or has someone collapsed?',
    stillHere: "I'm still here. Tell me what's happened.",
    endNotEmergency: 'This line is only for emergencies. If you need an ambulance, call 108. Goodbye.',
    cannotHear: "I can't hear you well. Please open the text message I'm sending, or call 108.",
    otherEmergency: 'This line only coaches CPR for someone who has collapsed. For this, please call 108 or 112 right now.',
    childPatient: 'This coach is for adults only. Call 108 or 112 right now and stay on the line with them.',
    notA108: "No. I'm an automated CPR coach. For an ambulance call 108.",
    endOtherEmergency: 'Please call 108 right now. This line can only help with CPR. Goodbye.',
    handoverClose: 'The screen is taking over now. Keep pushing.',
    timeLimit: 'Keep pushing. Call back if you need me.',
  },
  hi: {
    opening: 'नादी इमरजेंसी कोच। बताइए, क्या हुआ?',
    // Roman letters on purpose: Devanagari would make the text UCS-2 (70 characters a segment), and a second segment was dropped by the carrier.
    sms: 'Naadi CPR coach. Open:',
    dropped: 'Call dropped. Open:',
    firstQuestion: 'क्या कोई घायल है, या कोई गिर गया है?',
    stillHere: 'मैं यहीं हूँ। बताइए, क्या हुआ?',
    cannotHear: 'मुझे आपकी आवाज़ साफ़ नहीं आ रही। कृपया मेरे भेजे टेक्स्ट संदेश का लिंक खोलिए, या 108 पर कॉल कीजिए।',
    endNotEmergency: 'यह लाइन सिर्फ़ आपातकाल के लिए है। एम्बुलेंस चाहिए तो 108 पर कॉल कीजिए। नमस्ते।',
    otherEmergency: 'यह लाइन सिर्फ़ उस इंसान के लिए सीपीआर सिखाती है जो गिर पड़ा हो। इसके लिए अभी 108 या 112 पर कॉल कीजिए।',
    childPatient: 'यह कोच सिर्फ़ बड़ों के लिए है। अभी 108 या 112 पर कॉल कीजिए और उनके साथ बने रहिए।',
    notA108: 'नहीं। मैं एक स्वचालित सीपीआर कोच हूँ। एम्बुलेंस के लिए 108 पर कॉल कीजिए।',
    endOtherEmergency: 'अभी 108 पर कॉल कीजिए। यह लाइन सिर्फ़ CPR में मदद कर सकती है। नमस्ते।',
    handoverClose: 'अब स्क्रीन आपकी मदद करेगी। दबाते रहिए।',
    timeLimit: 'दबाते रहिए। ज़रूरत हो तो फिर कॉल कीजिए।',
  },
};

export const operatorLines = (lang: Lang): OperatorLineSet => OPERATOR_LINES[lang === 'hi' ? 'hi' : 'en'];
