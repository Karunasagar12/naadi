import type { CoachState } from './machine.js';
import { cprElapsedMs } from './machine.js';
import { LANG_META } from './types.js';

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
  };
}
