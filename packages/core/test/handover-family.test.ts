import { describe, expect, it } from 'vitest';
import { HANDOVER_UI, buildHandover } from '../src/handover.js';
import { initialState, step, type CoachEvent } from '../src/machine.js';
import type { Lang } from '../src/types.js';

function run(lang: Lang | null) {
  const t0 = Date.UTC(2026, 10, 27, 16, 0);
  let s = initialState();
  const evs: CoachEvent[] = [
    { type: 'START', mode: 'practice', lang, now: t0 },
    { type: 'INTENT', intent: 'NO', source: 'voice', now: t0 + 5000 },
    { type: 'INTENT', intent: 'NO', source: 'voice', now: t0 + 10000 },
    { type: 'TIMER', id: 'position', now: t0 + 25000 },
    { type: 'TIMER', id: 'switch', now: t0 + 145000 },
    { type: 'INTENT', intent: 'AMBULANCE', source: 'button', now: t0 + 505000 },
    { type: 'INTENT', intent: 'YES', source: 'button', now: t0 + 506000 },
  ];
  const records: { at: number; kind: string; detail?: string }[] = [];
  for (const e of evs) {
    const r = step(s, e);
    s = r.state;
    for (const x of r.effects) if (x.type === 'record') records.push({ at: (e as { now: number }).now, kind: x.kind, detail: x.detail });
  }
  return buildHandover(s, t0 + 506000, records);
}

describe('handover in the family language', () => {
  it('Tamil family gets Tamil lines, and the crew keeps English', () => {
    const h = run('ta');
    expect(h.lines.join('\n')).toContain('Hands-only CPR guidance started at 9:30 PM');
    expect(h.family?.lang).toBe('ta');
    const t = h.family!.lines.join('\n');
    expect(t).toContain('9:30 PM: கைகளால் சிபிஆர் வழிகாட்டல் தொடங்கியது');
    expect(t).toContain('8 நிமிடம்');
    expect(t).toContain('ஆள் மாற்றச் சொன்னது: 1 முறை.');
    expect(t).toContain('ஆம்புலன்ஸ் குழு பொறுப்பேற்றது');
    expect(t).toContain('பயிற்சி');
  });

  it.each(['hi', 'te'] as const)('%s has the same facts', (lang) => {
    const f = run(lang).family!;
    expect(f.lang).toBe(lang);
    expect(f.lines.length).toBe(run('ta').family!.lines.length);
    expect(f.lines.join(' ')).toMatch(/9:30 PM/);
  });

  it('languages without handover words, and Auto, show English only', () => {
    expect(run('en').family).toBeNull();
    expect(run('kn').family).toBeNull();
    expect(run(null).family).toBeNull();
  });

  it('every report record has a label in each family language', () => {
    const kinds = ['responsive', 'unresponsive', 'breathing_normal', 'not_breathing', 'cpr_started', 'cpr_resumed', 'rescuer_tired', 'rescuer_scared', 'switch_prompt', 'rosc', 'ambulance_arrived', 'confirm_declined'];
    for (const lang of ['hi', 'ta', 'te'] as const) for (const k of kinds) expect(HANDOVER_UI[lang]!.records[k], `${lang} ${k}`).toBeTruthy();
  });
});
