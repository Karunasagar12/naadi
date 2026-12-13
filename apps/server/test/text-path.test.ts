import { describe, expect, it } from 'vitest';
import { MIC_GUARD_MS, MicGate } from '../src/agent/mic-gate.js';
import { TextAudioPath } from '../src/agent/text-path.js';
import { makeClock } from './clock-util.js';

/**
 * The text session's listening path: what the speech proxy forwards, when, and which transcript may be a reply. The browser's
 * timing is not an input anywhere here.
 */

const FRAME = 3200; // 100 ms of 16 kHz 16-bit audio, as the phone sends it
const loud = () => Buffer.alloc(FRAME, 7);

function rig() {
  const clock = makeClock();
  const gate = new MicGate(clock.now, clock.timers, () => undefined);
  const sent: Array<{ sec: number; silent: boolean; commit: boolean }> = [];
  let sec = 0;
  const scribe = {
    sendAudio(buf: Buffer, commit = false) {
      const at = sec;
      sec += buf.length / 2 / 16000;
      sent.push({ sec: at, silent: buf.every((b) => b === 0), commit });
      return at;
    },
  };
  const got: Array<{ text: string; at: number | null; beforeQuestion: boolean }> = [];
  const path = new TextAudioPath({ now: clock.now, gate, scribe: () => scribe, deliver: (text, at, meta) => got.push({ text, at, beforeQuestion: meta.beforeQuestion }) });
  /** The caller's microphone for `ms`, one frame per 100 ms. */
  const hear = (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      path.audio(loud());
      clock.advance(100);
    }
  };
  const words = (...w: Array<[number, number]>) => w.map(([start, end]) => ({ start, end }));
  return { clock, gate, path, sent, got, hear, words, secNow: () => sec };
}

describe('TextAudioPath forwarding', () => {
  it('forwards the microphone as it comes while no question is playing', () => {
    const r = rig();
    r.hear(500);
    expect(r.sent).toHaveLength(5);
    expect(r.sent.every((s) => !s.silent && !s.commit)).toBe(true);
  });

  it('while a confirming question plays, the microphone is NOT forwarded: silence goes up instead, and nothing the caller said reaches listening', () => {
    const r = rig();
    r.hear(300);
    r.gate.questionSent();
    r.hear(1000);
    const during = r.sent.slice(r.sent.findIndex((s) => s.commit));
    expect(during.slice(1).every((s) => s.silent)).toBe(true);
    expect(r.sent.filter((s) => !s.silent)).toHaveLength(3); // only the three frames before the question
  });

  it('ends the segment on both sides of the period (a commit as the drop starts, another as it ends)', () => {
    const r = rig();
    r.hear(300);
    r.gate.questionSent();
    expect(r.sent.at(-1)!.commit).toBe(true);
    r.hear(500);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    expect(r.sent.at(-1)).toMatchObject({ commit: true, silent: true });
    expect(r.sent.filter((s) => s.commit)).toHaveLength(2);
  });

  it('forwards real audio again only after the guard, and the audio clock keeps running through the silence', () => {
    const r = rig();
    r.gate.questionSent();
    r.hear(1000);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS - 1);
    r.hear(100);
    expect(r.sent.filter((s) => !s.silent)).toHaveLength(0); // still inside the guard (the 100 ms frame above was dropped)
    r.clock.advance(1);
    const before = r.sent.length;
    r.hear(200);
    expect(r.sent.slice(before).every((s) => !s.silent)).toBe(true);
  });
});

describe('TextAudioPath binding', () => {
  it('a sentence said after the question is bound to the server time of the frame where it began', () => {
    const r = rig();
    r.gate.questionSent();
    r.hear(1000);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    const resumedAt = r.clock.now();
    const startSec = r.secNow() + 0.2; // the caller starts 200 ms after the first real frame
    r.hear(2000);
    r.path.onFinal({ text: 'மூச்சு விடுறாங்க', words: r.words([startSec, startSec + 1.5]) });
    expect(r.got).toEqual([{ text: 'மூச்சு விடுறாங்க', at: resumedAt + 200, beforeQuestion: false }]);
  });

  it('FINDING 1: a sentence said DURING the question whose transcript arrives late is not bound after the question: it is earliest possible', () => {
    const r = rig();
    r.hear(300);
    r.gate.questionSent();
    const duringStart = r.secNow() + 0.5; // spoken half a second into the question
    r.hear(3000);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    r.hear(1000); // the transcript only comes now, with the caller's word times inside the dropped period
    r.path.onFinal({ text: 'ஆமாம் மூச்சு விடுறாங்க', words: r.words([duringStart, duringStart + 1.2]) });
    expect(r.got).toEqual([{ text: 'ஆமாம் மூச்சு விடுறாங்க', at: null, beforeQuestion: true }]);
  });

  it('FINDING 2: the question\'s own fragment, produced from audio inside the dropped period, is refused as a reply (unbound)', () => {
    const r = rig();
    r.hear(200);
    r.gate.questionSent();
    r.hear(4000); // the question is playing and its sound comes back through the microphone, but none of it is forwarded
    const echoSec = r.secNow() - 2;
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    r.hear(1500);
    // Even if Scribe produced the fragment "மூச்சு விடுறாங்க" from that stretch, it can only carry word times inside it.
    r.path.onFinal({ text: 'மூச்சு விடுறாங்க', words: r.words([echoSec, echoSec + 1]) });
    expect(r.got[0]).toMatchObject({ at: null, beforeQuestion: true });
  });

  it('a transcript with no word times cannot be tied to a segment: earliest possible', () => {
    const r = rig();
    r.hear(500);
    r.path.onFinal({ text: 'ஐயோ' });
    expect(r.got).toEqual([{ text: 'ஐயோ', at: null, beforeQuestion: false }]);
  });

  it('a transcript whose first word starts before the first post-reset frame is unbound, even by a hair', () => {
    const r = rig();
    r.gate.questionSent();
    r.hear(500);
    r.gate.clipFinished('ended');
    r.clock.advance(MIC_GUARD_MS);
    const first = r.secNow();
    r.hear(1000);
    r.path.onFinal({ text: 'x', words: r.words([first - 0.01, first + 0.8]) });
    expect(r.got[0]!.at).toBeNull();
    r.path.onFinal({ text: 'y', words: r.words([first, first + 0.8]) });
    expect(r.got[1]!.at).not.toBeNull();
  });

  it('a fresh upstream session (the audio clock restarted) forgets earlier word times: the next transcript must be tied to new frames', () => {
    const r = rig();
    r.hear(1000);
    r.path.clockReset();
    r.path.onFinal({ text: 'old', words: r.words([0.1, 0.5]) });
    expect(r.got[0]!.at).toBeNull();
  });

  it('before any question a transcript is bound normally (there is no question to answer yet)', () => {
    const r = rig();
    r.hear(1000);
    r.path.onFinal({ text: 'ஹலோ', words: r.words([0.3, 0.9]) });
    expect(r.got[0]!.at).not.toBeNull();
    expect(r.got[0]!.beforeQuestion).toBe(false);
  });

  it('never needs the browser: the transcript comes with its word times and nothing else', () => {
    const r = rig();
    expect(r.path.onFinal.length).toBe(1);
  });
});
