export function mmss(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export function clock(ms: number): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date(ms));
}

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/** The phone checks in every 15 s while coaching; three missed check-ins means the console should worry. */
export const SILENT_MS = 45_000;

export function silentFor(s: { ended: boolean; phase: string; seenAt?: number; updatedAt: number }, now: number): number | null {
  if (s.ended || s.phase === 'HANDOVER') return null;
  const quiet = now - (s.seenAt ?? s.updatedAt);
  return quiet > SILENT_MS ? quiet : null;
}

const PHASE_WORDS: Record<string, string> = {
  IDLE: 'Starting',
  LISTEN: 'Listening for the family',
  ASK_RESPONSIVE: 'Checking response',
  ASK_BREATHING: 'Checking breathing',
  CONSCIOUS: 'Responding, family watching',
  POSITION: 'Getting into position',
  CPR: 'CPR running',
  CONFIRM_BREATHING: 'CPR running, checking breathing',
  CONFIRM_AMBULANCE: 'CPR running, crew arriving',
  RECOVERY: 'Breathing, on their side',
  HANDOVER: 'Handed over to the crew',
};
export function phaseWords(phase: string): string {
  return PHASE_WORDS[phase] ?? phase;
}

export function phaseTone(phase: string): 'cpr' | 'ok' | 'check' | 'done' {
  if (phase === 'CPR' || phase === 'CONFIRM_BREATHING' || phase === 'CONFIRM_AMBULANCE' || phase === 'POSITION') return 'cpr';
  if (phase === 'RECOVERY' || phase === 'CONSCIOUS') return 'ok';
  if (phase === 'HANDOVER') return 'done';
  return 'check';
}

const RECORD_WORDS: Record<string, string> = {
  started: 'Naadi started',
  language: 'Language set',
  responsive: 'Patient responding',
  unresponsive: 'Not responding',
  breathing_normal: 'Breathing normally',
  not_breathing: 'Not breathing normally',
  cpr_started: 'Hands-only CPR started',
  cpr_resumed: 'CPR restarted',
  rescuer_tired: 'Rescuer tired',
  rescuer_scared: 'Rescuer scared, reassured',
  switch_prompt: '2 minutes: switch rescuer',
  rosc: 'Family reports breathing',
  ambulance_arrived: 'Ambulance crew arrived',
  confirm_declined: 'Not confirmed, CPR continues',
};
export function recordWords(kind: string, detail?: string): string {
  const w = RECORD_WORDS[kind] ?? kind;
  if (detail === 'no answer') return `${w} (no answer, treated as no)`;
  if (detail === 'unsure') return `${w} (family not sure, treated as no)`;
  return w;
}
