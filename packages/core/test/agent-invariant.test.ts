import { describe, expect, it } from 'vitest';
import {
  CONFIRM_TTL_MS, STOP_MIN_CONFIDENCE, LANGS, applyTool, initialAgentState, initialState, matchIntent, noteCallerSpoke, notePlayed, step,
} from '../src/index.js';
import type { AgentState, TimerId, ToolCall } from '../src/index.js';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const TEXTS = ['yes', 'no', 'is he breathing?', 'he is breathing normally', 'the ambulance is here', 'breathing ho rahi hai, thoda thoda', 'they are here', ''];
const TIMERS: TimerId[] = ['answer', 'position', 'encourage', 'switch', 'confirm'];

describe('agent gate invariant (randomised)', () => {
  it('holds for 3000 random tool-call sequences', () => {
    for (let run = 0; run < 3000; run++) {
      const r = rng(run + 1);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
      let now = 0;
      const start = step(initialState('en'), {
        type: 'START', mode: r() < 0.5 ? 'live' : 'practice', lang: r() < 0.3 ? null : pick(LANGS), now,
      });
      let a: AgentState = initialAgentState(start.state);

      for (let i = 0; i < 80; i++) {
        now += Math.floor(r() * 8000);
        const before = a;
        const p = r();
        let call: ToolCall | null = null;
        let version = a.version;

        if (p < 0.65) {
          const q = r();
          if (q < 0.4) {
            const kind = pick(['breathing', 'crew'] as const);
            call = {
              tool: 'stop_cpr',
              kind: r() < 0.8 ? (a.confirmation?.kind ?? kind) : kind,
              reply: {
                text: pick(TEXTS),
                at: now - 20000 + Math.floor(r() * 20000),
                fromCaller: r() < 0.7,
                verdict: pick(['clear_yes', 'clear_yes', 'clear_no', 'unclear'] as const),
                confidence: r(),
              },
            };
          } else if (q < 0.6) {
            call = { tool: 'ask_stop_confirmation', kind: pick(['breathing', 'crew'] as const) };
          } else {
            call = pick<ToolCall>([
              { tool: 'start_compressions' },
              { tool: 'restart_cpr' },
              { tool: 'record', fact: 'x' },
              { tool: 'set_language', lang: pick(LANGS) },
              { tool: 'report_responsive', answer: pick(['yes', 'no', 'unsure'] as const) },
              { tool: 'report_breathing', answer: pick(['normal', 'not_normal', 'unsure'] as const) },
            ]);
          }
          if (r() < 0.15) version = a.version - 1; // stale
        } else if (p < 0.75) {
          a = noteCallerSpoke(a);
        } else if (p < 0.9) {
          const id = a.confirmation && r() < 0.6 ? a.confirmation.id : Math.floor(r() * 50);
          a = notePlayed(a, id, now);
        } else {
          const res = step(a.coach, { type: 'TIMER', id: pick(TIMERS), now });
          a = { ...a, coach: res.state };
        }

        if (call) {
          const res = applyTool(a, call, { now, version });
          a = res.state;
          expect(a.ledger.length).toBe(before.ledger.length + 1);
          if (!res.outcome.accepted) expect(a.coach).toEqual(before.coach);
          if (before.coach.beatOn && !a.coach.beatOn) {
            // Only an accepted stop_cpr with every piece of evidence may stop the beat.
            expect(call.tool).toBe('stop_cpr');
            expect(res.outcome.accepted).toBe(true);
            const stop = call as Extract<ToolCall, { tool: 'stop_cpr' }>;
            const conf = before.confirmation!;
            expect(conf).not.toBeNull();
            expect(stop.reply.fromCaller).toBe(true);
            expect(stop.reply.verdict).toBe('clear_yes');
            expect(stop.reply.confidence).toBeGreaterThanOrEqual(STOP_MIN_CONFIDENCE);
            expect(conf.playedAt).not.toBeNull();
            expect(stop.reply.at).toBeGreaterThanOrEqual(conf.playedAt!);
            expect(now - conf.playedAt!).toBeLessThanOrEqual(CONFIRM_TTL_MS);
            const m = matchIntent(stop.reply.text, before.coach.lang)?.intent;
            expect(stop.kind === 'breathing' ? m === 'BREATHING' : m === 'AMBULANCE' || m === 'ARRIVED').toBe(true);
          }
        } else if (before.coach.beatOn && !a.coach.beatOn) {
          // Nothing but a gated stop may end the beat: not a timer, not a late played notice.
          throw new Error(`beat stopped without a tool call (run ${run}, step ${i})`);
        }
      }
    }
  });
});
