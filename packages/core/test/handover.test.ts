import { describe, expect, it } from 'vitest';
import { buildHandover, istClock } from '../src/handover.js';
import { initialState, step, type CoachEvent } from '../src/machine.js';

describe('handover summary', () => {
  it('formats India time', () => {
    // 2026-11-27 16:12 UTC = 9:42 PM IST
    expect(istClock(Date.UTC(2026, 10, 27, 16, 12))).toBe('9:42 PM');
  });

  it('reports only what the app knows', () => {
    const t0 = Date.UTC(2026, 10, 27, 16, 0);
    let s = initialState();
    const evs: CoachEvent[] = [
      { type: 'START', mode: 'live', lang: 'ta', now: t0 },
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
    const h = buildHandover(s, t0 + 506000, records);
    const text = h.lines.join('\n');
    expect(text).toContain('Tamil');
    expect(text).toContain('Hands-only CPR started at 9:30 PM');
    expect(text).toMatch(/(CPR time so far|Total CPR time): 8 min/);
    expect(text).toContain('Rescuer change prompted 1 time.');
    expect(text).toContain('Ambulance arrived at 9:38 PM');
    expect(text).not.toMatch(/depth|quality|pause/i);
    expect(h.collapseToCprSec).toBe(25);
    expect(h.spoken).toContain('CPR started at 9:30 PM');
  });

  it('says when a finding came from a not-sure answer', () => {
    const t0 = Date.UTC(2026, 10, 27, 16, 0);
    let s = initialState();
    const records: { at: number; kind: string; detail?: string }[] = [];
    for (const e of [
      { type: 'START', mode: 'live', lang: 'en', now: t0 },
      { type: 'INTENT', intent: 'UNSURE', source: 'button', now: t0 + 5000 },
      { type: 'INTENT', intent: 'UNSURE', source: 'button', now: t0 + 9000 },
    ] as CoachEvent[]) {
      const r = step(s, e);
      s = r.state;
      for (const x of r.effects) if (x.type === 'record') records.push({ at: 'now' in e ? e.now : 0, kind: x.kind, detail: x.detail });
    }
    const text = buildHandover(s, t0 + 20000, records).lines.join('\n');
    expect(text).toContain('Not responding at 9:30 PM (family not sure; treated as no).');
    expect(text).toContain('Not breathing normally at 9:30 PM (family not sure; treated as no).');
  });
});
