import type { Lang, LineId } from '@naadi/core';

/**
 * How a phone call is wired into an `AgentSession`. The web is the other holder of the floor, but it needs no transport
 * object: its fixed lines are clips the browser plays, announced on the session's stream and reported back with
 * `/played` and `/clip-ended`, which are refused while a call holds the floor. A call has no clips, so each fixed line
 * is read by the Live voice and the transport reports when it was heard.
 */
export interface AgentTransport {
  kind: 'call';
  /**
   * A fixed line was just asked of the Live voice (read exactly). Resolves when its audio was heard to the end,
   * rejects if it never started or was cut off.
   */
  sayFixed(line: LineId, lang: Lang, text: string, own?: { graceMs: number; onSilent: () => void }): Promise<void>;
  /** One call-event log line (stream, text message, link, handover). Fields are numbers or plain words, never caller text. */
  event?(name: string, fields?: Record<string, string | number>): void;
  /** The session had to read a written line because the voice said nothing in time. */
  noteFallback?(): void;
  /** Drop the Live voice for `ms`: nothing it says in that time reaches the caller, and queued audio is cleared. */
  mute(ms: number): void;
  /** The Live session ended (limit, idle, lost) or the call is being handed over: end the call side. */
  close(reason: string): void;
  /** Say one last line, then hang up once it was heard (or after `maxMs`). */
  closeWithLine?(text: string, maxMs: number, reason?: string): Promise<void>;
}

/** `no_number`: the caller has no Indian mobile number to text (withheld, foreign, anonymous). */
export type SendResult = 'sent' | 'failed' | 'limit' | 'no_number';

/** The operator's own tools. Only a call has them: the web coach cannot send texts or end a call. */
export interface OperatorHooks {
  /** How long after a sent link, with no web join, the operator is reminded once. */
  readonly linkTimeoutMs: number;
  sendLink(lang: Lang): Promise<SendResult>;
  /** The call dropped while compressions were running: text the link again at once. */
  sendDropped(lang: Lang): Promise<SendResult>;
  /** The site's short address (host only, never a token), for the operator to read out when no text can be sent. */
  shortAddress(): string;
  closingLine(reason: 'not_emergency' | 'other_emergency', lang: Lang): string;
  reminder(): string;
  /** The demonstration dispatch: the simulated ambulance for this practice incident (nothing real is sent). */
  dispatchSimulated?(): void;
}

/** Who holds the floor: the only transport whose caller audio, tool calls and speech count. */
export type Floor = 'call' | 'web' | null;

/** The Live voice has this long to start a non-confirming line in its own words before the written one is read. */
export const OWN_WORDS_GRACE_MS = 2500;
