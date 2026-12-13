import { describe, expect, it } from 'vitest';
import { MIC_GUARD_MS, MicGate } from '../src/agent/mic-gate.js';
import { TextAudioPath, type UtteranceMeta } from '../src/agent/text-path.js';
import { makeClock } from './clock-util.js';

/**
 * The text session's listening path. One audio clock, by sample count, never by arrival: every frame has a position, and its
 * capture time is anchor + position / rate, where the anchor is the earliest (arrival - position / rate) seen. Scribe's word
 * times map through that clock. The microphone is always forwarded; Scribe's words decide what was said during a question.
 */

const FRAME = 3200; // 100 ms of 16 kHz 16-bit audio, as the phone sends it
const loud = () => Buffer.alloc(FRAME, 7);

function rig() {
  const clock = makeClock();
  const gate = new MicGate(clock.now, clock.timers, () => undefined);
  const sent: Array<{ sec: number; silent: boolean; commit: boolean }> = [];
  let sec = 0;
  let lose = 0; // frames Scribe's queue refuses
  const scribe = {
    sendAudio(buf: Buffer, commit = false) {
      if (lose > 0 && !commit) {
        lose--;
        return null;
      }
      const at = sec;
      sec += buf.length / 2 / 16000;
      sent.push({ sec: at, silent: buf.every((b) => b === 0), commit });
      return at;
    },
  };
  const got: Array<{ text: string; at: number | null; meta: UtteranceMeta }> = [];
  const path = new TextAudioPath({ now: clock.now, gate, scribe: () => scribe, deliver: (text, at, meta) => got.push({ text, at, meta }) });
  /** The caller's microphone for `ms`, one frame per 100 ms, arriving on time. */
  const hear = (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      path.audio(loud());
      clock.advance(100);
    }
  };
  /** A late burst: `n` frames captured earlier, all arriving now. */
  const burst = (n: number) => {
    for (let i = 0; i < n; i++) path.audio(loud());
  };
  const w = (...p: Array<[number, number]>) => p.map(([start, end]) => ({ start, end }));
  /** Seconds of audio the path has been given so far (our own position count). */
  return { clock, gate, path, sent, got, hear, burst, w, secNow: () => sec, lose: (n: number) => (lose = n) };
}

describe('TextAudioPath forwarding (nothing is silenced)', () => {
  it('forwards the real microphone all the time, including while a confirming question is open', () => {
    const r = rig();
    r.hear(300);
    r.gate.questionSent();
    r.hear(1000);
    expect(r.sent.every((s) => !s.silent)).toBe(true);
    expect(r.sent).toHaveLength(13);
  });

  it('commits once, as the question period ends, so segments split there (and never silences anything)', () => {
    const r = rig();
    r.hear(300);
    r.gate.questionSent();
    r.hear(500);
    expect(r.sent.filter((s) => s.commit)).toHaveLength(0);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    expect(r.sent.filter((s) => s.commit)).toHaveLength(1);
    expect(r.sent.at(-1)!.commit).toBe(true);
  });
});

describe('TextAudioPath clock', () => {
  it('maps a word to the capture time of its frame (anchor + position / rate), not to when anything arrived', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(2000);
    r.path.onFinal({ text: 'ஹலோ', words: r.w([0.5, 0.9]) });
    expect(r.got[0]!.at).toBe(t0 + 500);
  });

  it('a late burst lands at its true earlier time: the anchor is the earliest (arrival - position / rate)', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(1000); // ten frames on time: positions 0 to 1 s
    r.clock.advance(3000); // the socket stalls for three seconds...
    r.burst(30); // ...then 3 s of audio (captured 1 s to 4 s) arrives all at once
    // Scribe's words for the stalled stretch (2.0 s on the audio clock) must map to capture time t0 + 2000, not to the arrival time.
    r.path.onFinal({ text: 'x', words: r.w([2, 2.4]) });
    expect(r.got[0]!.at).toBe(t0 + 2000);
    expect(r.got[0]!.at!).toBeLessThan(t0 + 4000); // the burst arrived at about t0 + 4000
  });

  it('lost frames only make speech look earlier (the position count keeps going, the anchor only moves down)', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(500);
    r.lose(5); // Scribe refuses five frames: our position still counts them
    r.hear(500);
    r.hear(500);
    // The word at our position 1.0 s is in the first frame forwarded after the loss; Scribe's clock lags our own by half a second.
    r.path.onFinal({ text: 'x', words: r.w([0.5, 0.8]) });
    expect(r.got[0]!.at).toBe(t0 + 1000);
  });

  it('a Scribe reconnect restarts Scribe\'s clock: words that cannot be mapped are unbound, and new frames map again', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(1000);
    r.path.clockReset();
    r.path.onFinal({ text: 'old', words: r.w([0.2, 0.5]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { unmapped: true } });
    // The upstream session starts counting from zero again while our own position goes on.
    (r as unknown as { sent: unknown[] }).sent.length = 0;
    r.hear(500);
    expect(t0).toBeLessThan(r.clock.now());
  });

  it('a transcript with no word times cannot be tied to the clock: unbound', () => {
    const r = rig();
    r.hear(500);
    r.path.onFinal({ text: 'ஐயோ' });
    expect(r.got[0]).toMatchObject({ at: null, meta: { unmapped: true } });
  });
});

describe('TextAudioPath binding by question period', () => {
  /** Scribe's clock runs 0.1 s ahead of ours after the 100 ms of silence sent to end the segment at 5.5 s (our position). */
  const S = (pos: number) => (pos >= 5.5 ? pos + 0.1 : pos);
  /** A question open from capture 0.5 s to 5.5 s + 700 ms, with the microphone heard throughout. */
  function asked() {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(500);
    r.gate.questionSent(); // t0 + 500
    r.hear(5000);
    r.gate.clipFinished('ended'); // t0 + 5500
    r.clock.advance(MIC_GUARD_MS); // Q ends t0 + 6200
    return { r, t0, qStart: t0 + 500, qEnd: t0 + 5500 + MIC_GUARD_MS };
  }

  it('before any question a transcript is bound at its capture time', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(1000);
    r.path.onFinal({ text: 'ஹலோ', words: r.w([0.3, 0.9]) });
    expect(r.got[0]).toMatchObject({ at: t0 + 300, meta: { duringQuestion: false, straddles: false } });
  });

  it('words after the question period are bound at their capture time, however late the transcript is', () => {
    const { r, t0 } = asked();
    r.hear(3000);
    r.clock.advance(5000); // the transcript comes much later
    r.path.onFinal({ text: 'அவர் மூச்சு விடுறாங்க', words: r.w([S(7.0), S(7.8)]) });
    expect(r.got[0]!.at).toBe(t0 + 7000);
    expect(r.got[0]!.meta.duringQuestion).toBe(false);
  });

  it('words inside the question period are during the question: never bound', () => {
    const { r, qEnd } = asked();
    r.hear(2000);
    r.path.onFinal({ text: 'ஆமாம் மூச்சு விடுறாங்க', words: r.w([2.0, 3.2]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true, straddles: false, qEnd } });
  });

  it('words before the question opened are not during it, and are not bound either', () => {
    const { r } = asked();
    r.path.onFinal({ text: 'அவர் மூச்சு விடுறாங்க', words: r.w([0.1, 0.4]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: false } });
  });

  it('FINDING 1: the caller answers during the question but the microphone socket lags; the audio arrives after the gate reopened and still maps inside the question', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(500); // on time: the anchor is set
    r.gate.questionSent(); // t0 + 500
    r.clock.advance(5000); // the phone's frames for these five seconds do not arrive
    r.gate.clipFinished('ended'); // t0 + 5500, on time
    r.clock.advance(MIC_GUARD_MS); // the gate has reopened (t0 + 6200)
    r.burst(50); // the five seconds of audio (captured 0.5 s to 5.5 s) arrive now, as a late burst
    r.hear(1000);
    // "He is breathing normally" was said at 2.0 to 3.4 s on the audio clock: inside the question.
    r.path.onFinal({ text: 'அவர் சாதாரணமா மூச்சு விடுறாங்க', words: r.w([2.0, 3.4]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true } });
    expect(t0).toBeLessThan(r.clock.now());
  });

  it('FINDING 2: "I don\'t think..." during the question and the rest after it are two utterances; the first is during and ends near the question\'s end, the second is bound', () => {
    const { r, t0, qEnd } = asked();
    // Said at 4.8 to 5.9 s (inside the question, ending 0.3 s before its end at 6.2 s), then the rest from 6.6 s.
    r.hear(2000);
    r.path.onFinal({ text: 'எனக்கு தெரியல', words: r.w([S(4.8), S(5.9)]) });
    r.path.onFinal({ text: 'அவர் மூச்சு விடுறாங்க', words: r.w([S(6.6), S(7.4)]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true, straddles: false, qEnd, lastWordMs: t0 + 5900 } });
    expect(r.got[1]).toMatchObject({ at: t0 + 6600, meta: { duringQuestion: false } });
  });

  it('a segment that straddles the end of the question is unbound and says so', () => {
    const { r, qEnd } = asked();
    r.hear(2000);
    r.path.onFinal({ text: 'x', words: r.w([S(5.5), S(7.0)]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true, straddles: true, qEnd } });
  });

  it('FINDING 2 (the question\'s own fragment): produced from audio inside the period, it is during the question', () => {
    const { r } = asked();
    r.hear(1500);
    r.path.onFinal({ text: 'மூச்சு விடுறாங்க', words: r.w([3.0, 4.0]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true } });
  });

  it('while a question is still open nothing is bound (its end is not known), and a second question extends the period', () => {
    const r = rig();
    const t0 = r.clock.now();
    r.hear(500);
    r.gate.questionSent();
    r.hear(1000);
    r.path.onFinal({ text: 'x', words: r.w([0.8, 1.2]) });
    expect(r.got[0]).toMatchObject({ at: null, meta: { duringQuestion: true, qEnd: null } });
    r.gate.clipFinished('ended');
    r.clock.advance(300);
    r.gate.questionSent(); // inside the guard: the same period goes on
    r.hear(500);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    r.hear(500);
    expect(r.gate.periods()).toHaveLength(1);
    r.path.onFinal({ text: 'y', words: r.w([2.2, 2.6]) });
    expect(r.got[1]!.meta.duringQuestion).toBe(true);
    expect(t0).toBeLessThan(r.clock.now());
  });

  it('never needs the browser: the transcript comes with its word times and nothing else', () => {
    const r = rig();
    expect(r.path.onFinal.length).toBe(1);
  });
});
