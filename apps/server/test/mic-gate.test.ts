import { describe, expect, it } from 'vitest';
import { MIC_GUARD_MS, MicGate, MAX_DROP_MS } from '../src/agent/mic-gate.js';
import { makeClock } from './clock-util.js';

/**
 * The server's own gate on a text session's microphone: from the moment a confirming question clip is sent until the browser
 * reports it ended (plus a guard), nothing the caller's microphone hears is forwarded to listening.
 */

function rig() {
  const clock = makeClock();
  const notes: Array<{ startedAt: number; endedAt: number; reason: string }> = [];
  const seen: string[] = [];
  const gate = new MicGate(clock.now, clock.timers, (n) => notes.push(n));
  gate.subscribe((e) => seen.push(e));
  return { clock, gate, notes, seen };
}

describe('MicGate periods', () => {
  it('records when each question was open, in server time, oldest first', () => {
    const { gate, clock } = rig();
    gate.questionSent();
    expect(gate.periods()).toEqual([{ start: 1_000_000, end: null }]);
    clock.advance(5000);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS);
    expect(gate.periods()).toEqual([{ start: 1_000_000, end: 1_000_000 + 5000 + MIC_GUARD_MS }]);
    clock.advance(1000);
    gate.questionSent();
    expect(gate.periods().map((p) => p.end)).toEqual([1_000_000 + 5000 + MIC_GUARD_MS, null]);
  });
  it('a second question while one is open extends the same period (it never closes in between)', () => {
    const { gate, clock } = rig();
    gate.questionSent();
    clock.advance(4000);
    gate.clipFinished('ended');
    clock.advance(300);
    gate.questionSent();
    clock.advance(4000);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS);
    expect(gate.periods()).toHaveLength(1);
    expect(gate.periods()[0]!.end).toBe(1_000_000 + 4000 + 300 + 4000 + MIC_GUARD_MS);
  });
  it('keeps only the recent periods', () => {
    const { gate, clock } = rig();
    for (let i = 0; i < 12; i++) {
      gate.questionSent();
      clock.advance(100);
      gate.clipFinished('ended');
      clock.advance(MIC_GUARD_MS);
    }
    expect(gate.periods()).toHaveLength(8);
  });
});

describe('MicGate', () => {
  it('drops from the moment the question clip is sent, and says so once', () => {
    const { gate, seen } = rig();
    expect(gate.open).toBe(false);
    gate.questionSent();
    gate.questionSent(); // a second question straight after is the same period
    expect(gate.open).toBe(true);
    expect(seen).toEqual(['drop']);
  });

  it('resumes only 700 ms after the clip was reported ended, and says so', () => {
    const { gate, clock, seen } = rig();
    gate.questionSent();
    clock.advance(9000);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS - 1);
    expect(gate.open).toBe(true);
    clock.advance(1);
    expect(gate.open).toBe(false);
    expect(seen).toEqual(['drop', 'resume']);
  });

  it('ledgers each dropped period once, with how long it lasted and why it ended', () => {
    const { gate, clock, notes } = rig();
    gate.questionSent();
    clock.advance(10_000);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS);
    expect(notes).toEqual([{ startedAt: 1_000_000, endedAt: 1_000_000 + 10_000 + MIC_GUARD_MS, reason: 'clip_ended' }]);
    gate.questionSent();
    clock.advance(2000);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS);
    expect(notes).toHaveLength(2);
  });

  it('a new question during the guard keeps the microphone dropped (one period, no resume in between)', () => {
    const { gate, clock, seen, notes } = rig();
    gate.questionSent();
    clock.advance(5000);
    gate.clipFinished('ended');
    clock.advance(300);
    gate.questionSent(); // the next question starts inside the guard
    clock.advance(1000);
    expect(gate.open).toBe(true);
    gate.clipFinished('ended');
    clock.advance(MIC_GUARD_MS);
    expect(gate.open).toBe(false);
    expect(seen).toEqual(['drop', 'resume']);
    expect(notes).toHaveLength(1);
  });

  it('if the clip is never reported ended it stays dropped until the session gives the clip up, then resumes (never for good)', () => {
    const { gate, clock, notes } = rig();
    gate.questionSent();
    clock.advance(14_000);
    expect(gate.open).toBe(true);
    gate.clipFinished('fallback'); // the session's own 15 s give-up for a clip that never ended
    clock.advance(MIC_GUARD_MS);
    expect(gate.open).toBe(false);
    expect(notes[0]!.reason).toBe('clip_gave_up');
  });

  it('has its own backstop: if the session never says the clip finished, it resumes at MAX_DROP_MS', () => {
    const { gate, clock, notes } = rig();
    gate.questionSent();
    clock.advance(MAX_DROP_MS - 1);
    expect(gate.open).toBe(true);
    clock.advance(1);
    expect(gate.open).toBe(false);
    expect(notes[0]!.reason).toBe('backstop');
  });

  it('a finish report with no question open changes nothing', () => {
    const { gate, clock, seen } = rig();
    gate.clipFinished('ended');
    clock.advance(5000);
    expect(seen).toEqual([]);
    expect(gate.open).toBe(false);
  });

  it('dispose ends the period quietly and stops every timer', () => {
    const { gate, clock, seen } = rig();
    gate.questionSent();
    gate.dispose();
    expect(gate.open).toBe(false);
    expect(clock.pending()).toBe(0);
    clock.advance(60_000);
    expect(seen).toEqual(['drop', 'resume']);
  });
});
