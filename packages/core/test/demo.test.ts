import { describe, expect, it } from 'vitest';
import { DEMO_LANG, DEMO_SCRIPT } from '../src/demo.js';
import { matchIntent } from '../src/intents.js';
import { initialState, step, type CoachState } from '../src/machine.js';

describe('demo script', () => {
  it('every line is understood and carries the rescue from first words to handover', () => {
    // The demo page opens the phone with Tamil already chosen.
    let s: CoachState = step(initialState('en'), { type: 'START', mode: 'practice', lang: DEMO_LANG, now: 1 }).state;
    expect(s.phase).toBe('ASK_RESPONSIVE');
    expect(DEMO_SCRIPT[0]!.phase).toBe('ASK_RESPONSIVE');
    let t = 2;
    const say = (text: string) => {
      const m = matchIntent(text, s.lang);
      expect(m, text).not.toBeNull();
      s = step(s, { type: 'INTENT', intent: m!.intent, source: 'voice', now: (t += 1000) }).state;
    };
    const line = (i: number) => DEMO_SCRIPT[i]!.text;
    say(line(0));
    expect(s.phase).toBe('POSITION');
    say(line(1));
    expect(s.phase).toBe('CPR');
    say(line(2));
    expect(s.phase).toBe('CPR');
    say(line(3));
    expect(s.phase).toBe('CPR');
    // The network reports the ambulance; only the rescuer's yes ends CPR.
    s = step(s, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: (t += 1000) }).state;
    expect(s.phase).toBe('CONFIRM_AMBULANCE');
    say(line(4));
    expect(s.phase).toBe('HANDOVER');
  });
});
