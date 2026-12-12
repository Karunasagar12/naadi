import { describe, expect, it } from 'vitest';
import { initialState, step, TIMINGS, type CoachEvent, type CoachState, type Effect, type TimerId } from '../src/machine.js';
import { INTENTS, LANGS, type Intent } from '../src/types.js';
import { NEWS_LINES } from '../src/network.js';
import { LINES } from '../src/lines.js';

function run(events: CoachEvent[], s: CoachState = initialState()) {
  const effects: Effect[] = [];
  for (const e of events) {
    const r = step(s, e);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects };
}
const said = (effects: Effect[]) => effects.flatMap((e) => (e.type === 'say' || e.type === 'ask' ? [e.line] : []));
const I = (intent: Intent, now = 1000): CoachEvent => ({ type: 'INTENT', intent, source: 'voice', now });
const T = (id: TimerId, now = 1000): CoachEvent => ({ type: 'TIMER', id, now });

/** Drive to CPR the fastest way: start in Hindi, "not breathing", then the position timer. */
function toCpr(now = 0) {
  return run([
    { type: 'START', mode: 'live', lang: 'hi', now },
    I('NOT_BREATHING', now + 5000),
    T('position', now + 15000),
  ]);
}

describe('coach state machine', () => {
  it('runs the full happy path: check, alert, hands, push, handover', () => {
    const { s, effects } = run([
      { type: 'START', mode: 'live', lang: 'en', now: 0 },
      I('NO', 4000),
      I('NOT_BREATHING', 8000),
      T('position', 20000),
      T('encourage', 38000),
      I('AMBULANCE', 300000),
      // A bare spoken "yes" only repeats the question; "they're here" answers it.
      I('YES', 301000),
      I('AMBULANCE', 303000),
    ]);
    expect(s.phase).toBe('HANDOVER');
    expect(said(effects)).toEqual([
      'GREETING',
      'ASK_RESPONSIVE',
      'ASK_BREATHING',
      'ALERT',
      'POSITION',
      'START',
      'ENCOURAGE_1',
      'CONFIRM_AMBULANCE',
      'CONFIRM_AMBULANCE',
      'HANDOVER',
    ]);
    expect(effects.filter((e) => e.type === 'alert')).toHaveLength(1);
    expect(effects.some((e) => e.type === 'handover')).toBe(true);
    expect(s.cprStartedAt).toBe(20000);
    expect(s.cprMs).toBe(303000 - 20000);
    expect(s.beatOn).toBe(false);
  });

  it('jumps straight to the alert when the first words say "not breathing"', () => {
    const { s, effects } = run([
      { type: 'START', mode: 'live', lang: 'hi', now: 0 },
      I('NOT_BREATHING', 2000),
    ]);
    expect(s.phase).toBe('POSITION');
    expect(said(effects)).toEqual(['GREETING', 'ASK_RESPONSIVE', 'ALERT', 'POSITION']);
  });

  it('treats "not sure" about breathing as not breathing', () => {
    const { s } = run([{ type: 'START', mode: 'live', lang: 'ta', now: 0 }, I('NO'), I('UNSURE')]);
    expect(s.phase).toBe('POSITION');
  });

  it('repeats an unanswered question once, then assumes the worst', () => {
    let r = run([{ type: 'START', mode: 'live', lang: 'en', now: 0 }, T('answer')]);
    expect(r.s.phase).toBe('ASK_RESPONSIVE');
    expect(said(r.effects).filter((l) => l === 'ASK_RESPONSIVE')).toHaveLength(2);
    r = run([T('answer')], r.s);
    expect(r.s.phase).toBe('ASK_BREATHING');
    r = run([T('answer'), T('answer')], r.s);
    expect(r.s.phase).toBe('POSITION');
  });

  it('uses the practice alert line in practice mode', () => {
    const { effects } = run([{ type: 'START', mode: 'practice', lang: 'en', now: 0 }, I('NOT_BREATHING')]);
    expect(said(effects)).toContain('ALERT_PRACTICE');
    expect(said(effects)).not.toContain('ALERT');
  });

  it('greets in two languages and shows the language grid when the language is unknown', () => {
    let r = run([{ type: 'START', mode: 'live', lang: null, now: 0 }]);
    expect(r.s.phase).toBe('LISTEN');
    r = run([T('answer')], r.s);
    expect(r.effects).toContainEqual({ type: 'langGrid', show: true });
    r = run([{ type: 'LANG', lang: 'te', now: 9000 }], r.s);
    expect(r.s.lang).toBe('te');
    expect(r.s.phase).toBe('ASK_RESPONSIVE');
    expect(r.effects.find((e) => e.type === 'ask')).toMatchObject({ line: 'ASK_RESPONSIVE', lang: 'te' });
  });

  it('starts the beat in CPR and cycles encouragement, switch prompts and tiredness', () => {
    let r = toCpr();
    expect(r.s.phase).toBe('CPR');
    expect(r.effects).toContainEqual({ type: 'beat', on: true });
    r = run([T('encourage'), T('encourage'), T('encourage'), T('encourage'), T('switch'), I('TIRED')], r.s);
    expect(said(r.effects)).toEqual(['ENCOURAGE_1', 'ENCOURAGE_2', 'ENCOURAGE_3', 'ENCOURAGE_1', 'SWITCH', 'TIRED']);
    // The timer prompted once and the reply to "I'm tired" asked them to switch too.
    expect(r.s.switchPrompts).toBe(2);
    expect(r.s.tiredCount).toBe(1);
    expect(r.s.beatOn).toBe(true);
  });

  it('reassures a scared rescuer without touching the beat', () => {
    let r = toCpr();
    r = run([I('SCARED')], r.s);
    expect(said(r.effects)).toEqual(['SCARED']);
    expect(r.effects).toContainEqual({ type: 'record', kind: 'rescuer_scared' });
    expect(r.effects.some((e) => e.type === 'beat' || e.type === 'clearTimer')).toBe(false);
    expect(r.s.phase).toBe('CPR');
    expect(r.s.beatOn).toBe(true);
  });

  it('speaks network news only during CPR and never changes state', () => {
    let r = toCpr();
    const before = r.s;
    r = run([{ type: 'NEWS', line: 'RESPONDER_COMING', now: 1 }], r.s);
    expect(said(r.effects)).toEqual(['RESPONDER_COMING']);
    expect(r.s).toEqual(before);
    const idle = step(initialState(), { type: 'NEWS', line: 'AMBULANCE_COMING', now: 1 });
    expect(idle.effects).toEqual([]);
  });

  it('turns a network "ambulance arrived" into a question, not a stop', () => {
    let r = toCpr();
    r = run([{ type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 1 }], r.s);
    expect(r.s.phase).toBe('CONFIRM_AMBULANCE');
    expect(r.s.beatOn).toBe(true);
    expect(said(r.effects)).toEqual(['CONFIRM_AMBULANCE']);
  });

  it('keeps going when a "breathing" report is not confirmed', () => {
    let r = toCpr();
    r = run([I('BREATHING'), T('confirm')], r.s);
    expect(r.s.phase).toBe('CPR');
    expect(r.s.beatOn).toBe(true);
    expect(said(r.effects)).toEqual(['CONFIRM_BREATHING', 'KEEP_GOING']);
    r = run([I('BREATHING'), I('NO')], r.s);
    expect(r.s.phase).toBe('CPR');
    expect(r.s.beatOn).toBe(true);
  });

  it('stops only on a confirmed "breathing", and restarts if it stops again', () => {
    let r = toCpr();
    r = run([I('BREATHING', 60000), I('BREATHING', 62000)], r.s);
    expect(r.s.phase).toBe('RECOVERY');
    expect(r.s.beatOn).toBe(false);
    expect(r.s.roscAt).toBe(62000);
    r = run([I('NOT_BREATHING', 90000)], r.s);
    expect(r.s.phase).toBe('POSITION');
    expect(said(r.effects)).toEqual(['RESTART']);
    r = run([T('position', 92000)], r.s);
    expect(r.s.phase).toBe('CPR');
    expect(r.s.beatOn).toBe(true);
    expect(r.s.roscAt).toBeNull();
    expect(r.effects).toContainEqual({ type: 'record', kind: 'cpr_resumed' });
  });

  it('keeps coaching when the ambulance comes up before CPR', () => {
    for (const lang of [null, 'en'] as const) {
      const { s } = run([{ type: 'START', mode: 'live', lang, now: 0 }, I('AMBULANCE'), I('NO'), I('AMBULANCE')]);
      expect(s.phase).toBe('ASK_BREATHING');
    }
    const pos = run([{ type: 'START', mode: 'live', lang: 'en', now: 0 }, I('NOT_BREATHING'), I('AMBULANCE')]);
    expect(pos.s.phase).toBe('POSITION');
  });

  it('never stops the beat on a bare spoken "yes", however often it is said', () => {
    for (const ask of ['BREATHING', 'AMBULANCE'] as const) {
      let r = toCpr();
      r = run([I(ask), I('YES'), I('YES'), I('YES')], r.s);
      expect(r.s.beatOn).toBe(true);
      expect(r.s.phase).toBe(`CONFIRM_${ask}`);
      r = run([T('confirm')], r.s);
      expect(r.s.phase).toBe('CPR');
      expect(r.s.beatOn).toBe(true);
    }
  });

  it('takes a tap on the labelled confirm button, never the network', () => {
    let r = toCpr();
    r = run([{ type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 1 }, { type: 'INTENT', intent: 'AMBULANCE', source: 'network', now: 2 }], r.s);
    expect(r.s.beatOn).toBe(true);
    r = run([{ type: 'INTENT', intent: 'YES', source: 'button', now: 3 }], r.s);
    expect(r.s.phase).toBe('HANDOVER');
    expect(r.s.beatOn).toBe(false);
  });

  it('starts CPR again from the handover screen', () => {
    let r = toCpr();
    r = run([I('AMBULANCE', 40000), I('AMBULANCE', 42000)], r.s);
    expect(r.s.phase).toBe('HANDOVER');
    r = run([{ type: 'RESUME', now: 50000 }], r.s);
    expect(r.s.phase).toBe('POSITION');
    expect(said(r.effects)).toEqual(['RESTART']);
    r = run([T('position', 51000)], r.s);
    expect(r.s.beatOn).toBe(true);
    expect(r.effects).toContainEqual({ type: 'record', kind: 'cpr_resumed' });
  });

  it('moves on from listening when nobody speaks', () => {
    const r = run([{ type: 'START', mode: 'live', lang: null, now: 0 }, T('answer')]);
    expect(r.s.phase).toBe('ASK_RESPONSIVE');
    expect(r.effects).toContainEqual({ type: 'langGrid', show: true });
    const later = run([T('answer'), T('answer'), T('answer'), T('answer'), T('position')], r.s);
    expect(later.s.phase).toBe('CPR');
  });

  it('switches language mid-CPR without stopping the beat', () => {
    let r = toCpr();
    r = run([{ type: 'LANG', lang: 'bn', now: 30000 }, T('encourage')], r.s);
    expect(r.s.beatOn).toBe(true);
    expect(r.effects.filter((e) => e.type === 'say').every((e) => e.type === 'say' && e.lang === 'bn')).toBe(true);
  });

  it('every line the machine can say exists in every language', () => {
    for (const lang of LANGS) for (const text of Object.values(LINES[lang])) expect(text.trim().length).toBeGreaterThan(3);
  });

  it('timings follow the guidance: 110 per minute, 2-minute switch', () => {
    expect(TIMINGS.bpm).toBe(110);
    expect(TIMINGS.switchMs).toBe(120000);
  });
});

/** Safety invariant: once CPR starts, the beat only stops after a confirmed "breathing" or "ambulance". */
describe('beat stop invariant (randomised)', () => {
  function rng(seed: number) {
    return () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
  }
  const timers: TimerId[] = ['answer', 'position', 'encourage', 'switch', 'confirm'];

  it('holds for 3000 random event sequences', () => {
    for (let run_ = 0; run_ < 3000; run_++) {
      const r = rng(run_ + 1);
      let s = initialState();
      let now = 0;
      let res = step(s, { type: 'START', mode: r() < 0.5 ? 'live' : 'practice', lang: r() < 0.3 ? null : LANGS[Math.floor(r() * LANGS.length)]!, now });
      s = res.state;
      for (let i = 0; i < 80; i++) {
        now += Math.floor(r() * 20000);
        const pick = r();
        const ev: CoachEvent =
          pick < 0.55
            ? { type: 'INTENT', intent: INTENTS[Math.floor(r() * INTENTS.length)]!, source: r() < 0.4 ? 'voice' : r() < 0.7 ? 'button' : 'network', now }
            : pick < 0.62
              ? { type: 'NEWS', line: NEWS_LINES[Math.floor(r() * NEWS_LINES.length)]!, now }
            : pick < 0.9
              ? { type: 'TIMER', id: timers[Math.floor(r() * timers.length)]!, now }
              : pick < 0.96
                ? { type: 'READY', now }
                : pick < 0.98
                  ? { type: 'RESUME', now }
                  : { type: 'LANG', lang: LANGS[Math.floor(r() * LANGS.length)]!, now };
        const before = s;
        res = step(s, ev);
        s = res.state;
        const stopped = res.effects.some((e) => e.type === 'beat' && !e.on);
        if (before.beatOn && (stopped || !s.beatOn)) {
          const confirmedYes =
            ev.type === 'INTENT' &&
            ev.source !== 'network' &&
            (before.phase === 'CONFIRM_BREATHING' || before.phase === 'CONFIRM_AMBULANCE') &&
            ((ev.intent === 'YES' && ev.source === 'button') ||
              (before.phase === 'CONFIRM_BREATHING' && ev.intent === 'BREATHING') ||
              (before.phase === 'CONFIRM_AMBULANCE' && ev.intent === 'AMBULANCE'));
          expect(confirmedYes, `run ${run_} step ${i}: ${before.phase} + ${JSON.stringify(ev)}`).toBe(true);
        }
        // Someone who was breathing is only put back on CPR by "not breathing" (or the Resume button), never by a "no".
        if (before.phase === 'RECOVERY' && s.phase === 'POSITION') {
          expect(ev.type === 'RESUME' || (ev.type === 'INTENT' && ev.intent === 'NOT_BREATHING'), `run ${run_} step ${i}: RECOVERY + ${JSON.stringify(ev)}`).toBe(true);
        }
        // The beat flag and beat effects never disagree.
        const on = res.effects.filter((e) => e.type === 'beat');
        if (on.length) expect((on[on.length - 1] as { on: boolean }).on).toBe(s.beatOn);
      }
    }
  });
});
