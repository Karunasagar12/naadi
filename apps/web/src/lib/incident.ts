import type { Lang, NetEvent } from '@naadi/core';

export type ServerEvent = { n: number; at: number; cid: string } & (
  | { kind: 'record'; record: string; detail?: string }
  | { kind: 'phase'; phase: string }
  | { kind: 'utterance'; text: string; lang: Lang | null; source: 'voice' | 'button' | 'script'; intent?: string | null }
  | { kind: 'translation'; ref: number; en: string }
  | { kind: 'location'; lat: number; lng: number; accuracy: number | null }
  | { kind: 'lang'; lang: Lang }
  | { kind: 'handover'; lines: string[]; family?: { lang: Lang; lines: string[] } }
  | { kind: 'ended' }
  | { kind: 'net'; ev: NetEvent }
);

export interface Summary {
  id: string;
  createdAt: number;
  updatedAt: number;
  mode: 'live' | 'practice';
  lang: Lang | null;
  phase: string;
  location: { lat: number; lng: number; accuracy: number | null; at: number } | null;
  ended: boolean;
  cprStartedAt: number | null;
  lastUtterance: string | null;
  /** When the phone last checked in. */
  seenAt?: number;
  serverNow?: number;
}

export interface Detail {
  id: string;
  createdAt: number;
  mode: 'live' | 'practice';
  lang: Lang | null;
  phase: string;
  ended: boolean;
  location?: Summary['location'];
  events: ServerEvent[];
}

/** Totals derived from the event log; the same numbers on the console and the report. */
export function totals(events: ServerEvent[], now: number) {
  let cprMs = 0;
  let beatSince: number | null = null;
  let cprStartedAt: number | null = null;
  let startedAt: number | null = null;
  let switches = 0;
  let tired = 0;
  for (const e of events) {
    if (e.kind === 'record') {
      if (e.record === 'started') startedAt ??= e.at;
      if (e.record === 'cpr_started' || e.record === 'cpr_resumed') {
        cprStartedAt ??= e.at;
        beatSince ??= e.at;
      }
      if ((e.record === 'rosc' || e.record === 'ambulance_arrived') && beatSince != null) {
        cprMs += e.at - beatSince;
        beatSince = null;
      }
      if (e.record === 'switch_prompt') switches++;
      if (e.record === 'rescuer_tired') tired++;
    }
    if (e.kind === 'ended' && beatSince != null) {
      cprMs += e.at - beatSince;
      beatSince = null;
    }
  }
  if (beatSince != null) cprMs += now - beatSince;
  // Measured from the phone's own start, rounded like the handover on the phone, so all three screens agree.
  const toFirstPushMs = cprStartedAt != null && startedAt != null ? Math.round((cprStartedAt - startedAt) / 1000) * 1000 : null;
  return { cprMs, cprStartedAt, toFirstPushMs, switches, tired, running: beatSince != null };
}
