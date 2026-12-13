import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { periodMs } from '@naadi/core';
import { COUNT_WORDS, VoiceEndDetector, CallerDuck, ClipDuckCap, ClipPlayer, cancelAllSpeech, countVolume, countWordsDue, pickWordToSpeak, speakText, MAX_LATE_MS } from '../coach2-audio';
import { AudioResume } from '../coach2-audio-resume';
import { COUNT_OFF_MS, COUNT_ON_MS } from '../coach2-count';

const P = periodMs(110);

describe('countWordsDue (which word is spoken when)', () => {
  it('speaks one..four in order at one beat per period, starting at 0', () => {
    const due = countWordsDue(-1, 4 * P + 1, true);
    expect(due.map((d) => d.beat)).toEqual([1, 2, 3, 4, 1]);
  });
  it('returns nothing when not counting', () => {
    expect(countWordsDue(-1, 10_000, false)).toEqual([]);
  });
  it('returns each beat once: windows that touch do not repeat a beat', () => {
    const a = countWordsDue(-1, P * 1.5, true);
    const b = countWordsDue(P * 1.5, P * 3.5, true);
    expect([...a, ...b].map((d) => d.beat)).toEqual([1, 2, 3, 4]);
  });
  it('is silent during the rest and resumes at 1 on the next burst', () => {
    expect(countWordsDue(COUNT_ON_MS, COUNT_ON_MS + COUNT_OFF_MS - 1, true)).toEqual([]);
    const next = countWordsDue(COUNT_ON_MS + COUNT_OFF_MS - 1, COUNT_ON_MS + COUNT_OFF_MS + 1, true);
    expect(next.map((d) => d.beat)).toEqual([1]);
  });
  it('never schedules a beat past the end of the 20 s burst', () => {
    const due = countWordsDue(-1, COUNT_ON_MS + COUNT_OFF_MS - 1, true);
    expect(due.every((d) => d.atMs < COUNT_ON_MS)).toBe(true);
  });
  it('has words for English and Hindi', () => {
    expect(COUNT_WORDS.en).toEqual(['one', 'two', 'three', 'four']);
    expect(COUNT_WORDS.hi).toEqual(['एक', 'दो', 'तीन', 'चार']);
  });
});

describe('countVolume', () => {
  it('is silent while a clip or the Live voice is audible (one voice at a time), else full', () => {
    expect(countVolume({ clip: false, live: false })).toBe(1);
    expect(countVolume({ clip: true, live: false })).toBe(0);
    expect(countVolume({ clip: false, live: true })).toBe(0);
  });
});

const order: string[] = [];
function clipDeps(over: { fetchOk?: boolean; duration?: number } = {}) {
  order.length = 0;
  const audio = { onended: null as null | (() => void), onerror: null as null | (() => void), play: vi.fn(async () => undefined), pause: vi.fn(), duration: over.duration as number | undefined };
  const spoken: string[] = [];
  let speakEnd: ((ok: boolean) => void) | null = null;
  const deps = {
    fetch: vi.fn(async () => ({ ok: over.fetchOk ?? true, blob: async () => new Blob(['x']) }) as unknown as Response),
    createAudio: vi.fn(() => audio),
    objectUrl: { create: () => 'blob:1', revoke: vi.fn() },
    speak: vi.fn((text: string, _lang: string, onEnd: (ok: boolean) => void) => {
      spoken.push(text);
      speakEnd = onEnd;
      return () => {
        order.push('cancel-speech');
        speakEnd = null;
        onEnd(false);
      };
    }),
    muteLive: vi.fn((m: boolean) => void order.push(m ? 'mute' : 'unmute')),
    onClipEnded: vi.fn(),
    onPlayed: vi.fn(),
    onBlocked: vi.fn(),
    lineText: (_l: string, id: string) => `text of ${id}`,
  };
  return { deps, audio, spoken, endSpeech: (ok = true) => speakEnd?.(ok) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ClipPlayer', () => {
  it('fetches the clip from the existing voice endpoint, mutes Live while it plays, then reports', async () => {
    const { deps, audio } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 4 });
    expect(deps.fetch).toHaveBeenCalledWith('/api/voice/en/CONFIRM_BREATHING');
    expect(deps.muteLive).toHaveBeenLastCalledWith(true);
    expect(p.playing).toBe(true);
    audio.onended?.();
    expect(deps.muteLive).toHaveBeenLastCalledWith(false);
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_BREATHING');
    expect(deps.onPlayed).toHaveBeenCalledWith(4);
    expect(p.playing).toBe(false);
  });
  it('does not report played when there is no confirmationId', async () => {
    const { deps, audio } = clipDeps();
    await new ClipPlayer(deps).play({ line: 'KEEP_GOING', lang: 'hi' });
    audio.onended?.();
    expect(deps.onClipEnded).toHaveBeenCalledWith('KEEP_GOING');
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('fetch failure: speaks the text; played only when the speech ends without error', async () => {
    const { deps, spoken, endSpeech } = clipDeps({ fetchOk: false });
    await new ClipPlayer(deps).play({ line: 'CONFIRM_AMBULANCE', lang: 'en', confirmationId: 9 });
    expect(spoken).toEqual(['text of CONFIRM_AMBULANCE']);
    endSpeech(true);
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_AMBULANCE');
    expect(deps.onPlayed).toHaveBeenCalledWith(9);
  });
  it('speech error, cancel or no voice: clipEnded only, never played', async () => {
    const { deps, endSpeech } = clipDeps({ fetchOk: false });
    await new ClipPlayer(deps).play({ line: 'CONFIRM_AMBULANCE', lang: 'hi', confirmationId: 9 });
    endSpeech(false);
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_AMBULANCE');
    expect(deps.onPlayed).not.toHaveBeenCalled();
    expect(deps.muteLive).toHaveBeenLastCalledWith(false);
  });
  it('audio element error falls back to speech, same rule', async () => {
    const { deps, audio, spoken, endSpeech } = clipDeps();
    await new ClipPlayer(deps).play({ line: 'START', lang: 'en', confirmationId: 2 });
    audio.onerror?.();
    expect(spoken).toEqual(['text of START']);
    endSpeech(false);
    expect(deps.onPlayed).not.toHaveBeenCalled();
    expect(deps.onClipEnded).toHaveBeenCalledWith('START');
  });
  it('a blocked play() shows the tap prompt and reports clipEnded only', async () => {
    const { deps, audio } = clipDeps();
    audio.play = vi.fn(async () => {
      throw new Error('NotAllowedError');
    });
    await new ClipPlayer(deps).play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 5 });
    expect(deps.onBlocked).toHaveBeenCalled();
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_BREATHING');
    expect(deps.onPlayed).not.toHaveBeenCalled();
    expect(deps.muteLive).toHaveBeenLastCalledWith(false);
  });
  it('reports once even if both ended and error fire', async () => {
    const { deps, audio } = clipDeps();
    await new ClipPlayer(deps).play({ line: 'KEEP_GOING', lang: 'en' });
    audio.onended?.();
    audio.onerror?.();
    expect(deps.onClipEnded).toHaveBeenCalledTimes(1);
  });
  it('a clip that never ends is failed after its duration + 3 s (15 s + 3 s if unknown): clipEnded only', async () => {
    const a = clipDeps({ duration: 2 });
    const p = new ClipPlayer(a.deps);
    await p.play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 1 });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(a.deps.onClipEnded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(a.deps.onClipEnded).toHaveBeenCalledTimes(1);
    expect(a.deps.onPlayed).not.toHaveBeenCalled();
    expect(a.deps.muteLive).toHaveBeenLastCalledWith(false);
    const b = clipDeps();
    await new ClipPlayer(b.deps).play({ line: 'START', lang: 'en' });
    await vi.advanceTimersByTimeAsync(17_900);
    expect(b.deps.onClipEnded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(b.deps.onClipEnded).toHaveBeenCalledTimes(1);
  });
  it('the watchdog pauses the stalled clip BEFORE unmuting the Live voice', async () => {
    const { deps, audio } = clipDeps({ duration: 1 });
    const order: string[] = [];
    audio.pause = vi.fn(() => void order.push('pause'));
    deps.muteLive = vi.fn((m: boolean) => void order.push(m ? 'mute' : 'unmute'));
    await new ClipPlayer(deps).play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 3 });
    await vi.advanceTimersByTimeAsync(4_100);
    expect(order).toEqual(['mute', 'pause', 'unmute']);
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('watchdog on a line being SPOKEN cancels the speech before unmuting Live; played is never reported', async () => {
    const { deps } = clipDeps({ fetchOk: false });
    await new ClipPlayer(deps).play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 8 });
    expect(order).toEqual(['mute']);
    await vi.advanceTimersByTimeAsync(18_100);
    expect(order).toEqual(['mute', 'cancel-speech', 'unmute']);
    expect(deps.onClipEnded).toHaveBeenCalledTimes(1);
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('a replacement clip cancels a line still being spoken, before anything else is heard or unmuted', async () => {
    const { deps } = clipDeps({ fetchOk: false });
    const p = new ClipPlayer(deps);
    await p.play({ line: 'CONFIRM_BREATHING', lang: 'en' });
    deps.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }) as unknown as Response);
    await p.play({ line: 'KEEP_GOING', lang: 'en' });
    expect(order.slice(0, 3)).toEqual(['mute', 'cancel-speech', 'unmute']);
    expect(order.at(-1)).toBe('mute'); // the new clip's own mute comes last: Live is never audible over the old line
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('res.blob() that hangs falls back instead of blocking', async () => {
    const { deps, spoken } = clipDeps();
    deps.fetch = vi.fn(async () => ({ ok: true, blob: () => new Promise<Blob>(() => undefined) }) as unknown as Response);
    const pr = new ClipPlayer(deps).play({ line: 'START', lang: 'en' });
    await vi.advanceTimersByTimeAsync(9_000);
    await pr;
    expect(spoken).toEqual(['text of START']);
  });
  it('a new play stops the previous clip (clipEnded only for it)', async () => {
    const { deps, audio } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'POSITION', lang: 'en' });
    await p.play({ line: 'KEEP_GOING', lang: 'en' });
    expect(audio.pause).toHaveBeenCalled();
    expect(deps.onClipEnded).toHaveBeenCalledWith('POSITION');
    expect(deps.onPlayed).not.toHaveBeenCalled();
    expect(p.playing).toBe(true);
  });
});

describe('pickWordToSpeak (no backlog)', () => {
  const due = (...ats: number[]) => ats.map((atMs, i) => ({ beat: ((i % 4) + 1) as 1 | 2 | 3 | 4, atMs }));
  it('speaks only the newest due word', () => {
    expect(pickWordToSpeak(due(100, 645, 1190), 1200, false)?.atMs).toBe(1190);
  });
  it('drops a word that is MAX_LATE_MS or more late', () => {
    expect(MAX_LATE_MS).toBe(150);
    expect(pickWordToSpeak(due(1000), 1149, false)).not.toBeNull();
    expect(pickWordToSpeak(due(1000), 1150, false)).toBeNull();
  });
  it('after a long background pause (tens of seconds of beats) nothing stale is spoken', () => {
    const many = due(...Array.from({ length: 40 }, (_, i) => i * 545));
    expect(pickWordToSpeak(many, 40 * 545 + 5000, false)).toBeNull();
  });
  it('skips while the speech engine is busy, and when nothing is due', () => {
    expect(pickWordToSpeak(due(1000), 1010, true)).toBeNull();
    expect(pickWordToSpeak([], 1010, false)).toBeNull();
  });
});

describe('AudioResume (tap to resume sound)', () => {
  it('a rejected play() shows the prompt; a tap retries and clears it', async () => {
    const el = { play: vi.fn().mockRejectedValueOnce(new Error('NotAllowed')).mockResolvedValue(undefined) };
    const r = new AudioResume();
    const seen: boolean[] = [];
    r.subscribe((b) => seen.push(b));
    await r.attempt(el);
    expect(r.blocked).toBe(true);
    await r.tap(el);
    expect(r.blocked).toBe(false);
    expect(seen).toEqual([true, false]);
  });
  it('a successful play() never shows the prompt', async () => {
    const r = new AudioResume();
    await r.attempt({ play: async () => undefined });
    expect(r.blocked).toBe(false);
  });
  it('markBlocked (from the connection) shows the prompt too', () => {
    const r = new AudioResume();
    r.markBlocked();
    expect(r.blocked).toBe(true);
  });
});


describe('cancelling speech (the count code cancels the speech engine)', () => {
  function stubSpeech() {
    const utterances: { text: string; onend: (() => void) | null; onerror: (() => void) | null; voice?: unknown; lang?: string }[] = [];
    vi.stubGlobal('SpeechSynthesisUtterance', class { onend = null; onerror = null; constructor(public text: string) { utterances.push(this as never); } });
    vi.stubGlobal('speechSynthesis', { getVoices: () => [{ lang: 'en-IN' }], speak: vi.fn(), cancel: vi.fn(), speaking: false, pending: false });
    return utterances;
  }
  afterEach(() => vi.unstubAllGlobals());
  it('a cut-off fallback line never reports heard, even if the engine fires end (Safari)', () => {
    const u = stubSpeech();
    const onEnd = vi.fn();
    speakText('Are they breathing normally?', 'en', onEnd);
    cancelAllSpeech();
    u[0]!.onend?.(); // Safari fires end, not error, on cancel
    expect(onEnd.mock.calls).toEqual([[false]]);
    expect((globalThis as unknown as { speechSynthesis: { cancel: () => void } }).speechSynthesis.cancel).toHaveBeenCalled();
  });
  it('speakText returns a cancel that cancels the engine THEN reports not heard once, ignoring a later end', () => {
    const u = stubSpeech();
    const calls: string[] = [];
    (globalThis as unknown as { speechSynthesis: { cancel: () => void } }).speechSynthesis.cancel = () => void calls.push('engine-cancel');
    const cancel = speakText('line', 'en', (ok) => calls.push(`end:${ok}`)) as unknown as () => void;
    cancel();
    u[0]!.onend?.();
    expect(calls).toEqual(['engine-cancel', 'end:false']);
  });
  it('a line that finishes by itself still reports heard, once', () => {
    const u = stubSpeech();
    const onEnd = vi.fn();
    speakText('hello', 'en', onEnd);
    u[0]!.onend?.();
    u[0]!.onend?.();
    cancelAllSpeech();
    expect(onEnd.mock.calls).toEqual([[true]]);
  });
});

describe('countWordsDue, continuous', () => {
  it('has no rests: words keep coming through what would be the 10 s gap, numbered by one clock', () => {
    const due = countWordsDue(20_000, 31_000, true, undefined, true);
    expect(due.length).toBeGreaterThan(15);
    for (const d of due) expect(d.beat).toBe(((Math.floor(d.atMs / 545) % 4) + 1) as 1 | 2 | 3 | 4);
  });
  it('the old shape (with rests) is the default', () => {
    expect(countWordsDue(20_100, 29_900, true)).toEqual([]);
  });
});

describe('ClipPlayer: a play() that never settles does not keep the clip "playing" for ever', () => {
  it('the watchdog is armed before play(): the clip ends, Live is unmuted, even if play() hangs', async () => {
    vi.useFakeTimers();
    const mutes: boolean[] = [];
    const audio = { onended: null, onerror: null, pause: () => undefined, duration: NaN, play: () => new Promise<void>(() => undefined) };
    const p = new ClipPlayer({
      fetch: async () => ({ ok: true, blob: async () => new Blob(['x']) }) as Response,
      createAudio: () => audio as never,
      objectUrl: { create: () => 'blob:x', revoke: () => undefined },
      speak: () => () => undefined,
      muteLive: (m: boolean) => void mutes.push(m),
      onClipEnded: () => undefined,
      onPlayed: () => undefined,
    } as never);
    void p.play({ line: 'START', lang: 'en' });
    await vi.advanceTimersByTimeAsync(100);
    expect(p.playing).toBe(true);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(p.playing).toBe(false);
    expect(mutes.at(-1)).toBe(false);
    vi.useRealTimers();
  });
});

describe('ClipDuckCap: the spoken count is never silenced for longer than the clip plus 2 s (12 s when its length is unknown)', () => {
  it('known length: capped at length + 2 s', () => {
    const c = new ClipDuckCap();
    expect(c.active(true, 1, 4000, 0)).toBe(true);
    expect(c.active(true, 1, 4000, 5900)).toBe(true);
    expect(c.active(true, 1, 4000, 6100)).toBe(false);
  });
  it('unknown length: 12 s', () => {
    const c = new ClipDuckCap();
    expect(c.active(true, 1, null, 0)).toBe(true);
    expect(c.active(true, 1, null, 11_900)).toBe(true);
    expect(c.active(true, 1, null, 12_100)).toBe(false);
  });
  it('a new clip (new key) starts a new allowance; nothing playing resets it', () => {
    const c = new ClipDuckCap();
    c.active(true, 1, null, 0);
    expect(c.active(true, 2, null, 12_500)).toBe(true);
    expect(c.active(false, 2, null, 13_000)).toBe(false);
    expect(c.active(true, 2, null, 14_000)).toBe(true);
  });
});

describe('Codex sequence A (browser): a confirming question is never aborted by another clip', () => {
  it('a clip that arrives while the question plays waits behind it, and the question still counts as played', async () => {
    const { deps, audio } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'ASK_STOP_BREATHING', lang: 'en', confirmationId: 7 });
    await p.play({ line: 'KEEP_GOING', lang: 'en' }); // the late correction
    expect(p.playing).toBe(true);
    expect(deps.onClipEnded).not.toHaveBeenCalled(); // the question was not cut off
    audio.onended?.(); // the question ends
    expect(deps.onClipEnded).toHaveBeenCalledWith('ASK_STOP_BREATHING');
    expect(deps.onPlayed).toHaveBeenCalledWith(7);
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.fetch).toHaveBeenCalledWith('/api/voice/en/KEEP_GOING'); // and only then does the queued clip play
  });
  it('an ordinary clip is still replaced by a newer one', async () => {
    const { deps } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'START', lang: 'en' });
    await p.play({ line: 'KEEP_GOING', lang: 'en' });
    expect(deps.onClipEnded).toHaveBeenCalledWith('START');
  });
});


describe('caller speech wins', () => {
  it('a clip that is not the confirming question is cut off at once and Live is unmuted', async () => {
    const { deps, audio } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'POSITION', lang: 'en' });
    expect(p.playing).toBe(true);
    expect(p.duck()).toBe(true);
    expect(audio.pause).toHaveBeenCalled();
    expect(p.playing).toBe(false);
    expect(deps.onClipEnded).toHaveBeenCalledWith('POSITION');
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
  it('the confirming question keeps playing', async () => {
    const { deps } = clipDeps();
    const p = new ClipPlayer(deps);
    await p.play({ line: 'ASK_STOP_BREATHING', lang: 'en', confirmationId: 3 });
    expect(p.duck()).toBe(false);
    expect(p.playing).toBe(true);
  });
  it('nothing playing: nothing to cut', () => {
    const { deps } = clipDeps();
    expect(new ClipPlayer(deps).duck()).toBe(false);
  });
  it('CallerDuck fires once on sustained speech (three loud reads), not on a blip, and again after a quiet read', () => {
    const d = new CallerDuck();
    expect([0.2, 0.01, 0.2, 0.2].map((x) => d.read(x))).toEqual([false, false, false, false]);
    expect(d.read(0.2)).toBe(true);
    expect(d.read(0.2)).toBe(false);
    d.read(0);
    expect([0.2, 0.2, 0.2].map((x) => d.read(x))).toEqual([false, false, true]);
  });
});


describe('VoiceEndDetector: the browser reports the Live voice ended only for the question it was told about', () => {
  const run = (d: VoiceEndDetector, levels: Array<[number, number]>) => levels.map(([lv, t]) => d.feed(lv, t));
  it('does nothing until armed, so a voice that was already audible can never count', () => {
    const d = new VoiceEndDetector();
    expect(run(d, [[0.3, 0], [0.3, 120], [0, 600], [0, 1000]])).toEqual([null, null, null, null]);
  });
  it('audible then silent for 400 ms: reports the armed id once', () => {
    const d = new VoiceEndDetector();
    d.arm(7);
    const out = run(d, [[0.3, 0], [0.3, 120], [0.3, 240], [0, 360], [0, 520], [0, 700], [0, 800], [0, 900]]);
    expect(out.filter((x) => x !== null)).toEqual([7]);
    expect(out.indexOf(7)).toBeGreaterThanOrEqual(5);
    expect(run(d, [[0, 1200], [0, 1500]])).toEqual([null, null]);
  });
  it('silence alone (the voice never spoke) reports nothing', () => {
    const d = new VoiceEndDetector();
    d.arm(3);
    expect(run(d, [[0, 0], [0, 500], [0, 1000], [0, 5000]])).toEqual([null, null, null, null]);
  });
  it('a gap shorter than 400 ms inside the speech is not the end', () => {
    const d = new VoiceEndDetector();
    d.arm(2);
    expect(run(d, [[0.3, 0], [0.3, 120], [0, 240], [0, 360], [0.3, 480], [0.3, 600]])).toEqual([null, null, null, null, null, null]);
  });
  it('re-arming for a new question starts again', () => {
    const d = new VoiceEndDetector();
    d.arm(1);
    run(d, [[0.3, 0], [0.3, 200], [0, 300], [0, 800]]);
    d.arm(2);
    expect(run(d, [[0, 900], [0, 1500]])).toEqual([null, null]);
  });
});

describe('the recorded line in the Live voice, and never the phone\'s own speech (English and Hindi, web coach)', () => {
  it('fetches ?voice=live for English and Hindi when liveVoice is set', async () => {
    const { deps } = clipDeps();
    await new ClipPlayer({ ...deps, liveVoice: true }).play({ line: 'POSITION', lang: 'hi' });
    expect(deps.fetch).toHaveBeenCalledWith('/api/voice/hi/POSITION?voice=live');
  });
  it('a clip that cannot be fetched is not spoken by the phone: it just ends, unplayed', async () => {
    const { deps, spoken } = clipDeps({ fetchOk: false });
    await new ClipPlayer({ ...deps, liveVoice: true }).play({ line: 'CONFIRM_BREATHING', lang: 'en', confirmationId: 5 });
    expect(spoken).toEqual([]);
    expect(deps.onClipEnded).toHaveBeenCalledWith('CONFIRM_BREATHING');
    expect(deps.onPlayed).not.toHaveBeenCalled();
  });
});
