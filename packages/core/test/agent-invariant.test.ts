import { describe, expect, it } from 'vitest';
import {
  CONFIRM_TTL_MS, STOP_MIN_CONFIDENCE, INTENTS, LANGS, applyCoachEvent, applyTool, initialAgentState, initialState, matchIntent, noteCallerSpoke, notePlayed, step,
} from '../src/index.js';
import type { AgentState, CoachEvent, TimerId, ToolCall } from '../src/index.js';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const TEXTS = [
  'yes', 'no', 'is he breathing?', 'he is breathing normally', 'the ambulance is here', 'breathing ho rahi hai, thoda thoda', 'they are here',
  'yes he opened his eyes', 'haan saans le rahe hain', 'ambulance aa gayi', 'the paramedics are here', '',
];
const GOOD_BREATHING = ['he is breathing normally', 'yes he opened his eyes', 'haan saans le rahe hain', 'yes', 'is he breathing?'];
const GOOD_CREW = ['the ambulance is here', 'ambulance aa gayi', 'they are here', 'the paramedics are here', 'yes'];
const TIMERS: TimerId[] = ['answer', 'position', 'encourage', 'switch', 'confirm'];
const WEIRD = [NaN, Infinity, -Infinity, -1, 2, 1e12];

/** The oracle's own word check, independent of the gate's. */
const BREATH = /breath|saans|sans|साँस|सांस|மூச்சு|moochu|ఊపిరి|శ్వాస|oopiri|ಉಸಿರು|ശ്വാസം|শ্বাস|श्वास/i;
const CREW = /ambul|embul|ambal|ambil|paramedic|crew|108|बुलेंस|बुलैंस|ம்புலன்|బులెన్స/i;

describe('agent gate invariant (randomised)', () => {
  it('holds for 3000 random tool-call sequences', () => {
    let stops = 0;
    let buttonStops = 0;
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
        let ctxNow = now;
        let version = a.version;
        let buttonPressed = false;

        if (p < 0.6) {
          const q = r();
          if (q < 0.4) {
            const kind = pick(['breathing', 'crew'] as const);
            const weird = r() < 0.1;
            call = {
              tool: 'stop_cpr',
              kind: r() < 0.8 ? (a.confirmation?.kind ?? kind) : kind,
              reply: {
                text: pick(TEXTS),
                at: r() < 0.1 ? now + 1000 : now - 20000 + Math.floor(r() * 20000),
                fromCaller: r() < 0.7,
                verdict: pick(['clear_yes', 'clear_yes', 'clear_no', 'unclear'] as const),
                confidence: weird ? pick(WEIRD) : r(),
              },
            };
            // Half the time, build a reply that is good on every axis except possibly the words,
            // so the test reaches accepted stops and the words/episode/kind checks do the work.
            if (a.confirmation && r() < 0.5) {
              const c = a.confirmation;
              call = {
                tool: 'stop_cpr',
                kind: c.kind,
                reply: {
                  text: pick(c.kind === 'breathing' ? GOOD_BREATHING : GOOD_CREW),
                  at: (c.playedAt ?? c.askedAt) + Math.floor(r() * 3000),
                  fromCaller: true, verdict: 'clear_yes', confidence: 0.85 + r() * 0.15,
                },
              };
              ctxNow = Math.max(now, (c.playedAt ?? 0) + 3000);
              version = a.version;
            }
            if (r() < 0.05) (call.reply as { at: number }).at = pick(WEIRD);
            if (r() < 0.05) ctxNow = pick(WEIRD);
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
        } else if (p < 0.68) {
          a = noteCallerSpoke(a);
        } else if (p < 0.78) {
          const id = a.confirmation && r() < 0.6 ? a.confirmation.id : Math.floor(r() * 50);
          a = notePlayed(a, id, r() < 0.1 ? pick(WEIRD) : now);
          if (a.confirmation && a.confirmation.playedAt === null && r() < 0.7) a = notePlayed(a, a.confirmation.id, now);
        } else {
          // Timers, buttons, network and news all go through applyCoachEvent.
          const q = r();
          let ev: CoachEvent;
          if (q < 0.35) ev = { type: 'TIMER', id: pick(TIMERS), now };
          else if (q < 0.7) {
            const source = pick(['button', 'network', 'voice'] as const);
            ev = { type: 'INTENT', intent: pick(INTENTS), source, now };
            buttonPressed = source === 'button';
          } else if (q < 0.8) ev = { type: 'NEWS', line: 'HOSPITAL_READY', now };
          else if (q < 0.9) ev = { type: 'READY', now };
          else ev = { type: 'LANG', lang: pick(LANGS), now };
          a = applyCoachEvent(a, ev).state;
        }

        if (call) {
          const res = applyTool(a, call, { now: ctxNow, version });
          a = res.state;
          expect(a.ledger.length).toBe(before.ledger.length + 1);
          if (!res.outcome.accepted) expect(a.coach).toEqual(before.coach);
          if (before.coach.beatOn && !a.coach.beatOn) {
            stops++;
            // Only an accepted stop_cpr with every piece of evidence may stop the beat.
            expect(call.tool).toBe('stop_cpr');
            expect(res.outcome.accepted).toBe(true);
            const stop = call as Extract<ToolCall, { tool: 'stop_cpr' }>;
            const conf = before.confirmation!;
            expect(conf).not.toBeNull();
            expect(conf.kind).toBe(stop.kind);
            expect(conf.episode).toBe(before.episode);
            expect(Number.isFinite(ctxNow) && Number.isFinite(stop.reply.at) && Number.isFinite(stop.reply.confidence)).toBe(true);
            expect(stop.reply.fromCaller).toBe(true);
            expect(stop.reply.verdict).toBe('clear_yes');
            expect(stop.reply.confidence).toBeGreaterThanOrEqual(STOP_MIN_CONFIDENCE);
            expect(stop.reply.confidence).toBeLessThanOrEqual(1);
            expect(conf.playedAt).not.toBeNull();
            expect(conf.playedAt!).toBeGreaterThanOrEqual(conf.askedAt);
            expect(stop.reply.at).toBeGreaterThanOrEqual(conf.playedAt!);
            expect(stop.reply.at).toBeLessThanOrEqual(ctxNow);
            expect(ctxNow - conf.playedAt!).toBeLessThanOrEqual(CONFIRM_TTL_MS);
            const m = matchIntent(stop.reply.text, before.coach.lang)?.intent;
            // Crew needs AMBULANCE exactly (not ARRIVED), and the reply must name the thing itself.
            if (stop.kind === 'breathing') {
              expect(m).toBe('BREATHING');
              expect(BREATH.test(stop.reply.text)).toBe(true);
            } else {
              expect(m).toBe('AMBULANCE');
              expect(CREW.test(stop.reply.text)).toBe(true);
            }
          }
        } else if (before.coach.beatOn && !a.coach.beatOn) {
          // Without a tool call only a button press may end the beat; a timer, the network or a
          // spoken event passed through applyCoachEvent never may.
          expect(buttonPressed, `beat stopped by a non-button event (run ${run}, step ${i})`).toBe(true);
          buttonStops++;
        }
      }
    }
    // The test must actually reach stops, or it proves nothing.
    expect(stops).toBeGreaterThan(0);
    expect(buttonStops).toBeGreaterThan(0);
  });
});
