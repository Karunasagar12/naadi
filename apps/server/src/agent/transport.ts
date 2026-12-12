import type { Lang, LineId } from '@naadi/core';

/**
 * How a phone call is wired into an `AgentSession`. The web coach needs none: its fixed lines are clips the
 * browser plays, announced on the session's stream. A call has no clips, so each fixed line is read by the Live
 * voice and the transport reports when it was heard.
 */
export interface AgentTransport {
  kind: 'call';
  /**
   * A fixed line was just asked of the Live voice (read exactly). Resolves when its audio was heard to the end,
   * rejects if it never started or was cut off.
   */
  sayFixed(line: LineId, lang: Lang, text: string): Promise<void>;
  /** Drop the Live voice for `ms`: nothing it says in that time reaches the caller, and queued audio is cleared. */
  mute(ms: number): void;
  /** The Live session ended (limit, idle, lost) or the call is being handed over: end the call side. */
  close(reason: string): void;
  /** Say one last line, then hang up once it was heard (or after `maxMs`). */
  closeWithLine?(text: string, maxMs: number, reason?: string): Promise<void>;
}

/** The operator's own tools. Only a call has them: the web coach cannot send texts or end a call. */
export interface OperatorHooks {
  /** How long after a sent link, with no web join, the operator is reminded once. */
  readonly linkTimeoutMs: number;
  sendLink(lang: Lang): Promise<'sent' | 'failed' | 'limit'>;
  /** The call dropped while compressions were running: text the link again at once. */
  sendDropped(lang: Lang): Promise<'sent' | 'failed' | 'limit'>;
  closingLine(reason: 'not_emergency' | 'other_emergency', lang: Lang): string;
  reminder(): string;
}

/** Who holds the floor: the only transport whose caller audio, tool calls and speech count. */
export type Floor = 'call' | 'web' | null;
