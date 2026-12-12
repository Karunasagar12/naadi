import type { LineId } from './types.js';

/**
 * The rescue network around one incident: trained responders nearby, the ambulance, the
 * receiving hospital and the 108 operator's approvals. Everything here is written by the
 * server (simulated in the prototype) and read by every side. It never decides CPR: the
 * family phone only hears fixed lines from it, and "ambulance arrived" goes through the
 * coach's own yes/no confirmation before the beat stops.
 */

export type ResponderRole = 'nurse' | 'doctor' | 'first_aider' | 'security';

export interface ResponderSeed {
  id: string;
  name: string;
  role: ResponderRole;
  /** Straight-line distance from the patient, metres. */
  distanceM: number;
  lat: number;
  lng: number;
}

export type CopilotAction = 'dispatch_ambulance' | 'alert_responders' | 'prealert_hospital';

export type NetEvent =
  | { net: 'responders_alerted'; responders: ResponderSeed[] }
  | { net: 'responder'; id: string; status: 'accepted' | 'declined' | 'arrived'; etaMin?: number }
  | { net: 'ambulance'; status: 'dispatched' | 'arrived'; unit?: string; etaMin?: number }
  | { net: 'ambulance_eta'; etaMin: number }
  | { net: 'hospital'; status: 'prealerted' | 'ready'; name?: string }
  | { net: 'copilot'; action: CopilotAction; by: 'operator' };

export type ResponderStatus = 'alerted' | 'accepted' | 'declined' | 'arrived';

export interface Responder extends ResponderSeed {
  status: ResponderStatus;
  etaMin: number | null;
  at: number;
}

export interface NetworkState {
  responders: Responder[];
  ambulance: { status: 'none' | 'dispatched' | 'arrived'; unit: string | null; etaMin: number | null; at: number | null };
  hospital: { status: 'none' | 'prealerted' | 'ready'; name: string | null; at: number | null };
  approved: CopilotAction[];
}

export function emptyNetwork(): NetworkState {
  return {
    responders: [],
    ambulance: { status: 'none', unit: null, etaMin: null, at: null },
    hospital: { status: 'none', name: null, at: null },
    approved: [],
  };
}

/** Fold one event into the state. Pure; unknown or out-of-order events leave it unchanged. */
export function reduceNetwork(s: NetworkState, ev: NetEvent, at: number): NetworkState {
  switch (ev.net) {
    case 'responders_alerted': {
      const known = new Set(s.responders.map((r) => r.id));
      const fresh = ev.responders.filter((r) => !known.has(r.id)).map((r) => ({ ...r, status: 'alerted' as const, etaMin: null, at }));
      return { ...s, responders: [...s.responders, ...fresh] };
    }
    case 'responder':
      return {
        ...s,
        responders: s.responders.map((r) => {
          if (r.id !== ev.id || r.status === 'arrived' || r.status === 'declined') return r;
          if (ev.status === 'arrived' && r.status !== 'accepted') return r;
          return { ...r, status: ev.status, etaMin: ev.status === 'accepted' ? (ev.etaMin ?? r.etaMin) : ev.status === 'arrived' ? 0 : null, at };
        }),
      };
    case 'ambulance':
      if (s.ambulance.status === 'arrived') return s;
      if (ev.status === 'arrived' && s.ambulance.status !== 'dispatched') return s;
      if (ev.status === 'dispatched' && s.ambulance.status !== 'none') return s;
      return {
        ...s,
        ambulance: { status: ev.status, unit: ev.unit ?? s.ambulance.unit, etaMin: ev.status === 'arrived' ? 0 : (ev.etaMin ?? null), at },
      };
    case 'ambulance_eta':
      if (s.ambulance.status !== 'dispatched') return s;
      return { ...s, ambulance: { ...s.ambulance, etaMin: Math.max(0, ev.etaMin) } };
    case 'hospital':
      if (s.hospital.status === 'ready') return s;
      if (ev.status === 'ready' && s.hospital.status !== 'prealerted') return s;
      if (ev.status === 'prealerted' && s.hospital.status !== 'none') return s;
      return { ...s, hospital: { status: ev.status, name: ev.name ?? s.hospital.name, at } };
    case 'copilot':
      return s.approved.includes(ev.action) ? s : { ...s, approved: [...s.approved, ev.action] };
  }
}

export function networkOf(events: Iterable<{ at: number; ev: NetEvent }>): NetworkState {
  let s = emptyNetwork();
  for (const e of events) s = reduceNetwork(s, e.ev, e.at);
  return s;
}

export type NewsLine = 'RESPONDER_COMING' | 'RESPONDER_HERE' | 'AMBULANCE_COMING' | 'HOSPITAL_READY';
export const NEWS_LINES: NewsLine[] = ['RESPONDER_COMING', 'RESPONDER_HERE', 'AMBULANCE_COMING', 'HOSPITAL_READY'];

/**
 * What the family phone does about a change, given the state before it. Spoken updates are
 * fixed lines with no numbers (minutes show on screen only). The ambulance's arrival is only
 * ever a question to the rescuer, never a stop.
 */
export type FamilyCue = { news: NewsLine } | { askAmbulance: true };

export function familyCue(before: NetworkState, ev: NetEvent, at: number): FamilyCue | null {
  const after = reduceNetwork(before, ev, at);
  if (after === before) return null;
  switch (ev.net) {
    case 'responder': {
      const was = before.responders.find((r) => r.id === ev.id);
      const now = after.responders.find((r) => r.id === ev.id);
      if (!was || !now || was.status === now.status) return null;
      // Only the first helper to accept or arrive is announced; more would crowd the beat.
      if (now.status === 'accepted' && !before.responders.some((r) => r.status === 'accepted' || r.status === 'arrived')) return { news: 'RESPONDER_COMING' };
      if (now.status === 'arrived' && !before.responders.some((r) => r.status === 'arrived')) return { news: 'RESPONDER_HERE' };
      return null;
    }
    case 'ambulance':
      if (after.ambulance.status === 'dispatched') return { news: 'AMBULANCE_COMING' };
      if (after.ambulance.status === 'arrived') return { askAmbulance: true };
      return null;
    case 'hospital':
      return after.hospital.status === 'ready' ? { news: 'HOSPITAL_READY' } : null;
    default:
      return null;
  }
}

export const isNewsLine = (id: LineId): id is NewsLine => (NEWS_LINES as string[]).includes(id);

/** Phase names the copilot needs, kept loose so this file doesn't depend on the server's types. */
export interface CopilotFacts {
  cprStarted: boolean;
  located: boolean;
  ended: boolean;
}

export interface Suggestion {
  action: CopilotAction;
  /** One line for the operator, in English. */
  why: string;
}

/**
 * The 108 copilot: plain rules over what is known. It only suggests; the operator approves,
 * and nothing happens without that tap.
 */
export function suggest(facts: CopilotFacts, net: NetworkState): Suggestion[] {
  if (facts.ended) return [];
  const out: Suggestion[] = [];
  if (facts.cprStarted && net.ambulance.status === 'none' && !net.approved.includes('dispatch_ambulance'))
    out.push({ action: 'dispatch_ambulance', why: 'CPR is under way and no ambulance is assigned.' });
  if (facts.located && net.responders.length === 0 && !net.approved.includes('alert_responders'))
    out.push({ action: 'alert_responders', why: 'Trained responders are registered near the caller.' });
  if (net.ambulance.status === 'dispatched' && net.hospital.status === 'none' && !net.approved.includes('prealert_hospital'))
    out.push({ action: 'prealert_hospital', why: 'Ambulance is on the way; the receiving hospital can get ready.' });
  return out;
}

/** Real life: one minute is 60 s. */
export const REAL_MINUTE_MS = 60_000;

/**
 * The simulated network runs faster than real time so a demo fits in a couple of minutes
 * (server NET_MINUTE_MS). Returns a short note saying so, or null when minutes are real or unknown.
 */
export function demoTimeNote(minuteMs: number | null | undefined): string | null {
  if (minuteMs == null || !Number.isFinite(minuteMs) || minuteMs <= 0 || minuteMs === REAL_MINUTE_MS) return null;
  const secs = Math.round((minuteMs / 1000) * 10) / 10;
  return `demo time, 1 min = ${secs} s`;
}

/** "8 min", or "8 min · demo time, 1 min = 10 s" when the minute is not a real one. */
export function etaText(min: number | null | undefined, minuteMs: number | null | undefined): string {
  const base = `${min ?? '?'} min`;
  const note = demoTimeNote(minuteMs);
  return note ? `${base} · ${note}` : base;
}
