import type { Lang } from '@naadi/core';
import type { OperatorHooks, SendResult } from '../agent/transport.js';
import { indianMobile } from './numbers.js';
import { operatorLines } from './operator-lines.js';
import type { SmsClient } from './twilio.js';

export interface OperatorDeps {
  publicUrl: string;
  sms: SmsClient;
  /**
   * The caller's number, only for the text message. It is read here and handed to the SMS client; it is never
   * written to the ledger, the stream, the report or a log, and it is not stored in the incident.
   */
  phone: () => string | null;
  incidentId: string;
  incidentToken: string;
  linkTimeoutMs: number;
  /** Makes the short address code for this call's link (see ShortLinks). When absent the long link is used. */
  shortCode?: (lang: Lang) => string;
  /** Triggers the simulated network's "ambulance dispatched" event for this call's practice incident. Nothing real is sent. */
  dispatch?: () => void;
  /** One call-event log line. */
  event?: (name: string, fields?: Record<string, string | number>) => void;
}

/** The operator's two tools beyond the coach's: the text message with the link, and ending the call. */
export class Operator implements OperatorHooks {
  private sends = 0;
  readonly linkTimeoutMs: number;

  constructor(private readonly d: OperatorDeps) {
    this.linkTimeoutMs = d.linkTimeoutMs;
  }

  link(lang: Lang): string {
    const base = this.d.publicUrl.replace(/\/+$/, '');
    // One short address with no query string: the text stays one segment, and the token never sits in a message.
    if (this.d.shortCode) return `${base}/c/${this.d.shortCode(lang)}`;
    const q = new URLSearchParams({ i: this.d.incidentId, t: this.d.incidentToken, lang: lang === 'hi' ? 'hi' : 'en' });
    // In the fragment, not the query: it never reaches a server log or a referrer. The page removes it after reading.
    return `${base}/coach2#${q.toString()}`;
  }

  /** One send and one resend per call. A failed send counts, so a broken route cannot be hammered. */
  async sendLink(lang: Lang): Promise<SendResult> {
    return this.send(lang, operatorLines(lang).sms);
  }

  /** The call dropped with compressions running: the resend that is left (or the first, if none was sent), at once. */
  async sendDropped(lang: Lang): Promise<SendResult> {
    return this.send(lang, operatorLines(lang).dropped);
  }

  private async send(lang: Lang, lead: string): Promise<SendResult> {
    if (this.sends >= 2) return 'limit';
    const to = indianMobile(this.d.phone());
    if (!to) return 'no_number';
    this.sends++;
    try {
      this.d.event?.('link_sms_requested');
      const r = await this.d.sms.send(to, `${lead} ${this.link(lang)}`);
      this.d.event?.('link_sms_result', {
        ok: r.ok ? 1 : 0,
        ...(r.status ? { status: r.status } : {}),
        ...(r.code !== undefined ? { error_code: r.code } : {}),
        ...(r.segments !== undefined ? { num_segments: r.segments } : {}),
      });
      return r.ok ? 'sent' : 'failed';
    } catch {
      this.d.event?.('link_sms_result', { ok: 0 });
      return 'failed';
    }
  }

  closingLine(reason: 'not_emergency' | 'other_emergency', lang: Lang): string {
    const l = operatorLines(lang);
    return reason === 'not_emergency' ? l.endNotEmergency : l.endOtherEmergency;
  }

  shortAddress(): string {
    try {
      return new URL(this.d.publicUrl).host;
    } catch {
      return this.d.publicUrl;
    }
  }

  /** The demonstration dispatch (the operator says an ambulance is being sent): the simulated network shows a simulated ambulance. */
  dispatchSimulated(): void {
    try {
      this.d.dispatch?.();
      this.d.event?.('dispatch_simulated');
    } catch {
      /* the demonstration never breaks a call */
    }
  }

  reminder(): string {
    return 'Once, calmly, mention that the text message with the link is waiting: tap it and press Start when they can. Keep the count going.';
  }
}
