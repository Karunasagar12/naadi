import { describe, expect, it } from 'vitest';
import { initialState, step, type CoachEvent, type CoachState } from '../src/machine.js';
import { matchIntent } from '../src/intents.js';
import type { Lang } from '../src/types.js';

/** Feed what the family said, word for word, through the matcher and the coach, as the phone does. */
function hear(lines: string[], lang: Lang, s: CoachState) {
  let now = 100_000;
  for (const text of lines) {
    now += 2000;
    const m = matchIntent(text, lang);
    if (!m) continue;
    const e: CoachEvent = { type: 'INTENT', intent: m.intent, source: 'voice', now };
    s = step(s, e).state;
  }
  return s;
}

function cpr(lang: Lang): CoachState {
  let s = step(initialState(), { type: 'START', mode: 'live', lang, now: 0 }).state;
  s = step(s, { type: 'INTENT', intent: 'NOT_BREATHING', source: 'voice', now: 5000 }).state;
  s = step(s, { type: 'TIMER', id: 'position', now: 15000 }).state;
  expect(s.phase).toBe('CPR');
  return s;
}

describe('from transcript to coach state', () => {
  const keepsPushing: Array<[Lang, string[]]> = [
    ['en', ['he is not even breathing']],
    ['en', ['no longer breathing', 'yes']],
    ['en', ['is he breathing?', 'yes', 'yes']],
    ['en', ['he is breathing funny', 'yes']],
    ['en', ['call the ambulance', 'yes']],
    ['en', ['Is the ambulance coming?', 'haan']],
    ['en', ['Yes, we called, but they are not here']],
    ['en', ['the ambulance is here', 'yes', 'yes', 'ok yes']],
    ['en', ['I am not tired']],
    ['hi', ['एम्बुलेंस आ गई', 'हाँ', 'जी']],
    ['hi', ['ambulance bulao', 'haan']],
    ['ta', ['ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆமா']],
    ['en', ['the ambulance is here', 'they are here']],
    ['hi', ['एम्बुलेंस आ गई', 'वे आ गए']],
    ['ta', ['ஆம்புலன்ஸ் வந்துடுச்சு', 'வந்துட்டாங்க']],
  ];
  it.each(keepsPushing)('%s: %j keeps CPR going', (lang, lines) => {
    const s = hear(lines, lang, cpr(lang));
    expect(s.beatOn).toBe(true);
    expect(s.phase === 'CPR' || s.phase.startsWith('CONFIRM_')).toBe(true);
  });

  const stops: Array<[Lang, string[], string]> = [
    ['en', ['the ambulance is here', 'the ambulance is here'], 'HANDOVER'],
    ['en', ['he is breathing normally', 'breathing normally'], 'RECOVERY'],
    ['hi', ['एम्बुलेंस आ गई', 'एम्बुलेंस आ गई'], 'HANDOVER'],
    ['ta', ['ஆம்புலன்ஸ் வந்துடுச்சு', 'ஆம்புலன்ஸ் வந்துடுச்சு'], 'HANDOVER'],
  ];
  it.each(stops)('%s: %j stops on a clear second answer', (lang, lines, phase) => {
    const s = hear(lines, lang, cpr(lang));
    expect(s.phase).toBe(phase);
    expect(s.beatOn).toBe(false);
  });
});
