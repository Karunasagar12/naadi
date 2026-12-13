/**
 * The opt-in conversation log (AGENT_CONVERSATION_LOG=1): what callers and the coach said, one line per event, so a conversation
 * can be read back in order with its timings. Off by default: when it is off nothing here runs and no words are logged anywhere.
 * It records what callers say: it must stay off for real callers until there is a consent and retention policy.
 */
export const CONVO_MAX_CHARS = 300;

/**
 * Text that is safe to write: any run of 8 or more digits (a phone number, however it is spaced or punctuated) is masked, long
 * token-like strings (keys, incident tokens, short link codes) are masked, key shapes are masked, and the whole is capped.
 */
export function convoText(s: unknown): string {
  if (typeof s !== 'string') return '';
  let out = s
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[key]')
    .replace(/ek_[A-Za-z0-9_-]{8,}/g, '[token]')
    .replace(/Bearer\s+[A-Za-z0-9_.-]{12,}/g, 'Bearer [key]')
    // a phone number: 8 or more digits with at most a space, dash, dot or bracket between them
    .replace(/\+?\(?\d(?:[\s().-]{0,2}\d){7,}\)?/g, '[number]')
    // a token, a key or the short link code: 20 or more letters, digits, dashes or underscores in one piece
    .replace(/[A-Za-z0-9_-]{20,}/g, '[code]');
  if (out.length > CONVO_MAX_CHARS) out = out.slice(0, CONVO_MAX_CHARS - 1) + '…';
  return out;
}

export interface ConvoLine {
  /** Seconds since the session started, one decimal in the written line. */
  t: number;
  phase: string;
  kind: string;
  [k: string]: unknown;
}

/** The single log line: `convo <short id> <seconds>s <phase> <kind> {fields}`. */
export function formatConvo(shortId: string, l: ConvoLine): string {
  const { t, phase, kind, ...rest } = l;
  return `convo ${shortId} ${t.toFixed(1)}s ${phase} ${kind} ${JSON.stringify(rest)}`;
}

/** The hook a session is given: only when AGENT_CONVERSATION_LOG=1, else undefined (and the session then logs no words at all). */
export function convoSink(info: (msg: string) => void, incidentId: string, env: NodeJS.ProcessEnv = process.env): ((l: ConvoLine) => void) | undefined {
  if (env.AGENT_CONVERSATION_LOG !== '1') return undefined;
  return (l) => info(formatConvo(incidentId.slice(0, 6), l));
}
