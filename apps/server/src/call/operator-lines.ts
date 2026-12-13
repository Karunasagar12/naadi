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
  endOtherEmergency: string;
  /** Said once, as the screen takes over and the call ends. */
  handoverClose: string;
  /** Said once, before a call is cut at its time limit while compressions are running. */
  timeLimit: string;
}

export const OPERATOR_LINES: Record<'en' | 'hi', OperatorLineSet> = {
  en: {
    opening: "Emergency line. Tell me what's happened.",
    sms: 'Naadi CPR coach. Open:',
    dropped: 'Call dropped. Open:',
    firstQuestion: 'Is someone hurt, or has someone collapsed?',
    stillHere: "I'm still here. Tell me what's happened.",
    endNotEmergency: 'This line is only for emergencies. If you need an ambulance, call 108. Goodbye.',
    endOtherEmergency: 'Please call 108 right now. This line can only help with CPR. Goodbye.',
    handoverClose: 'The screen is taking over now. Keep pushing.',
    timeLimit: 'Keep pushing. Call back if you need me.',
  },
  hi: {
    opening: 'इमरजेंसी लाइन। बताइए, क्या हुआ?',
    // Roman letters on purpose: Devanagari would make the text UCS-2 (70 characters a segment), and a second segment was dropped by the carrier.
    sms: 'Naadi CPR coach. Open:',
    dropped: 'Call dropped. Open:',
    firstQuestion: 'क्या कोई घायल है, या कोई गिर गया है?',
    stillHere: 'मैं यहीं हूँ। बताइए, क्या हुआ?',
    endNotEmergency: 'यह लाइन सिर्फ़ आपातकाल के लिए है। एम्बुलेंस चाहिए तो 108 पर कॉल कीजिए। नमस्ते।',
    endOtherEmergency: 'अभी 108 पर कॉल कीजिए। यह लाइन सिर्फ़ CPR में मदद कर सकती है। नमस्ते।',
    handoverClose: 'अब स्क्रीन आपकी मदद करेगी। दबाते रहिए।',
    timeLimit: 'दबाते रहिए। ज़रूरत हो तो फिर कॉल कीजिए।',
  },
};

export const operatorLines = (lang: Lang): OperatorLineSet => OPERATOR_LINES[lang === 'hi' ? 'hi' : 'en'];
