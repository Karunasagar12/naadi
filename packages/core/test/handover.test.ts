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
    expect(text).toContain('Hands-only CPR guidance started at 9:30 PM');
    expect(text).toMatch(/(CPR guidance so far|CPR guidance ran for): 8 min/);
    expect(text).toContain('Rescuer change prompted 1 time.');
    expect(text).toContain('Ambulance team took over at 9:38 PM');
    expect(text).not.toMatch(/depth|quality|pause/i);
    expect(h.collapseToCprSec).toBe(25);
    expect(h.spoken).toContain('CPR guidance started at 9:30 PM');
  });

  it('names the language only when the family chose or spoke it, and reads the key facts aloud', () => {
    const t0 = Date.UTC(2026, 10, 27, 16, 0);
    let s = initialState();
    const records: { at: number; kind: string; detail?: string }[] = [];
    for (const e of [
      { type: 'START', mode: 'live', lang: null, now: t0 },
      // With no language chosen, the first answer only ends the listening phase.
      { type: 'INTENT', intent: 'NO', source: 'button', now: t0 + 3000 },
      { type: 'INTENT', intent: 'NO', source: 'button', now: t0 + 5000 },
      { type: 'INTENT', intent: 'NO', source: 'button', now: t0 + 10000 },
      { type: 'TIMER', id: 'position', now: t0 + 25000 },
      { type: 'TIMER', id: 'switch', now: t0 + 145000 },
      { type: 'INTENT', intent: 'AMBULANCE', source: 'button', now: t0 + 300000 },
      { type: 'INTENT', intent: 'YES', source: 'button', now: t0 + 301000 },
    ] as CoachEvent[]) {
      const r = step(s, e);
      s = r.state;
      for (const x of r.effects) if (x.type === 'record') records.push({ at: (e as { now: number }).now, kind: x.kind, detail: x.detail });
    }
    const h = buildHandover(s, t0 + 301000, records);
    expect(h.lines.join('\n')).not.toContain('Family spoke');
    expect(h.spoken).toContain('Not responding at 9:30 PM');
    expect(h.spoken).toContain('Rescuer change prompted 1 time');
    expect(h.spoken).toContain('Ambulance team took over at');
    expect(h.spoken).not.toMatch(/CPR performed|CPR was given/);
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
