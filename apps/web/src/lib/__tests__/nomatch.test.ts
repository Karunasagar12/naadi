import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_MATCH_CPR_GAP_MS, TIMINGS } from '@naadi/core';
import { FakeAudio, FakeWebSocket, defaultServer, installBrowser, uninstallBrowser } from './fakes';

async function load() {
  vi.resetModules();
  return (await import('../runtime')).CoachRuntime;
}

describe('no-match reply and listening-off voice', () => {
  let audio: FakeAudio;
  beforeEach(() => {
    vi.useFakeTimers();
    audio = new FakeAudio();
  });
  afterEach(() => {
    vi.useRealTimers();
    uninstallBrowser();
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const count = (line: string) => audio.said.filter((s) => s.line === line).length;
  const unmatched = (text = 'what do I do') => FakeWebSocket.last.serverSend({ type: 'final', text, lang: 'en', intent: null, confidence: 0.9 });

  async function live() {
    installBrowser();
    const Runtime = await load();
    const rt = new Runtime('practice', 'en', audio.asEngine(), false);
    await rt.start();
    await settle();
    FakeWebSocket.last.serverOpen();
    FakeWebSocket.last.serverSend({ type: 'ready' });
    return rt;
  }

  describe('no-match reply', () => {
    it('answers unmatched speech (a question) with NO_MATCH, once per question', async () => {
      const rt = await live();
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      unmatched();
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      expect(audio.said.at(-1)).toEqual({ lang: 'en', line: 'NO_MATCH' });
      unmatched('hello hello');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE'); // the question stays open
      rt.dispose();
    });

    it('does not reply to speech that matched, and a next question gets its own reply', async () => {
      const rt = await live();
      FakeWebSocket.last.serverSend({ type: 'final', text: 'no', lang: 'en', intent: 'NO', confidence: 0.9 });
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      expect(rt.snapshot().state.phase).toBe('ASK_BREATHING');
      unmatched();
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      rt.dispose();
    });

    it('gets no reply before the question has been spoken in full, and the reply stays unused', async () => {
      installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      audio.holdSpeech = true;
      await rt.start();
      await settle();
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      unmatched('what');
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      audio.holdSpeech = false;
      audio.finishSpeech(); // the question ends; its wait starts
      await settle();
      unmatched('what do I do');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      rt.dispose();
    });

    it('ignores unmatched finals right after Naadi stopped speaking (echo of its own voice)', async () => {
      const rt = await live();
      audio.setSpeaking(true);
      audio.setSpeaking(false);
      await vi.advanceTimersByTimeAsync(500);
      unmatched('are they breathing');
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      await vi.advanceTimersByTimeAsync(500); // the echo window is over
      unmatched('what do I do');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      rt.dispose();
    });

    it('ignores a final whose speech started while Naadi was speaking', async () => {
      const rt = await live();
      audio.setSpeaking(true);
      FakeWebSocket.last.serverSend({ type: 'speech_start' });
      audio.setSpeaking(false);
      await vi.advanceTimersByTimeAsync(5000);
      unmatched('echo of the question');
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      FakeWebSocket.last.serverSend({ type: 'speech_start' }); // a fresh, real utterance
      unmatched('what do I do');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      rt.dispose();
    });

    it('stays quiet in the scripted demo, whatever is "heard"', async () => {
      installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), true);
      await rt.start();
      await settle();
      (rt as unknown as { onHeard(h: unknown): void }).onHeard({ text: 'blah', lang: 'en', intent: null, confidence: 1 });
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      rt.dispose();
    });

    it('a stop-confirmation that times out back to CPR keeps the CPR reply count', async () => {
      const rt = await live();
      rt.tap('NO');
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      for (let i = 0; i < 2; i++) {
        unmatched('noise');
        await settle();
        await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS);
      }
      expect(count('NO_MATCH')).toBe(2);
      rt.tap('BREATHING');
      await settle();
      expect(rt.snapshot().state.phase).toBe('CONFIRM_BREATHING');
      await vi.advanceTimersByTimeAsync(TIMINGS.confirmMs + 100);
      expect(rt.snapshot().state.phase).toBe('CPR');
      await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS);
      unmatched('noise');
      await settle();
      expect(count('NO_MATCH')).toBe(2);
      rt.dispose();
    });

    it('is not spoken over Naadi itself', async () => {
      const rt = await live();
      audio.speaking = true;
      unmatched();
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      rt.dispose();
    });

    async function intoCpr() {
      const rt = await live();
      rt.tap('NO');
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      expect(rt.snapshot().state.phase).toBe('CPR');
      return rt;
    }

    it('during CPR replies at most twice per stretch, 45 s apart, and never touches the beat or the phase', async () => {
      const rt = await intoCpr();
      unmatched('uh what');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        unmatched('more noise');
      }
      expect(count('NO_MATCH')).toBe(1);
      expect(rt.snapshot().state.phase).toBe('CPR');
      expect(audio.beating).toBe(true);
      expect(audio.stopBeat).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS);
      unmatched('and again');
      await settle();
      expect(count('NO_MATCH')).toBe(2);
      await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS * 3);
      unmatched('a third time');
      await settle();
      expect(count('NO_MATCH')).toBe(2);
      expect(audio.beating).toBe(true);
      rt.dispose();
    });

    it('no reply in a stop-confirmation question, so its window is not eaten', async () => {
      const rt = await intoCpr();
      rt.tap('BREATHING'); // asks CONFIRM_BREATHING; the beat runs on
      await settle();
      expect(rt.snapshot().state.phase).toBe('CONFIRM_BREATHING');
      unmatched('hmm');
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      expect(audio.beating).toBe(true);
      rt.dispose();
    });

    it('CPR restarted after a recovery gets its two replies back', async () => {
      const rt = await intoCpr();
      for (let i = 0; i < 2; i++) {
        unmatched('noise');
        await settle();
        await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS);
      }
      expect(count('NO_MATCH')).toBe(2);
      rt.tap('BREATHING');
      rt.tap('BREATHING'); // confirmed: recovery position
      await settle();
      expect(rt.snapshot().state.phase).toBe('RECOVERY');
      rt.resume();
      await settle();
      expect(rt.snapshot().state.phase).toBe('CPR');
      unmatched('noise');
      await settle();
      expect(count('NO_MATCH')).toBe(3);
      rt.dispose();
    });
  });

  describe('listening off', () => {
    it('speaks NO_VOICE once when the microphone is denied, and shows listening off', async () => {
      installBrowser({ mic: 'denied' });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('denied');
      expect(count('NO_VOICE')).toBe(1);
      rt.dispose();
    });

    it('with no language chosen yet, holds NO_VOICE until the first question is up, then speaks it once', async () => {
      installBrowser({ mic: 'denied' });
      const Runtime = await load();
      const rt = new Runtime('practice', null, audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().state.phase).toBe('LISTEN');
      expect(rt.snapshot().stt).toBe('denied');
      expect(count('NO_VOICE')).toBe(0);
      rt.chooseLang('hi');
      await settle();
      expect(audio.said.filter((s) => s.line === 'NO_VOICE')).toEqual([{ lang: 'hi', line: 'NO_VOICE' }]);
      rt.tap('NO');
      await settle();
      expect(count('NO_VOICE')).toBe(1);
      rt.dispose();
    });

    it('speaks NO_VOICE once when the server refuses the socket, and not again on later failures', async () => {
      const rt = await live();
      FakeWebSocket.last.serverClose(4003);
      await settle();
      expect(rt.snapshot().stt).toBe('error');
      expect(count('NO_VOICE')).toBe(1);
      rt.dispose();
    });

    it('does not speak NO_VOICE for a reconnect loop, then speaks once when it finally gives up, then never again', async () => {
      const rt = await live();
      for (let i = 0; i < 5; i++) {
        FakeWebSocket.last.serverClose(1006);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(rt.snapshot().stt).toBe('connecting');
      }
      expect(count('NO_VOICE')).toBe(0);
      FakeWebSocket.last.serverClose(1006);
      expect(rt.snapshot().stt).toBe('error');
      await vi.advanceTimersByTimeAsync(10_000);
      FakeWebSocket.last.serverClose(1006);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(count('NO_VOICE')).toBe(1);
      rt.dispose();
    });

    it('is quiet when listening works, and for a scripted demo', async () => {
      const rt = await live();
      expect(count('NO_VOICE')).toBe(0);
      rt.dispose();
      installBrowser();
      const Runtime = await load();
      const demo = new Runtime('practice', 'en', audio.asEngine(), true);
      await demo.start();
      await settle();
      expect(count('NO_VOICE')).toBe(0);
      demo.dispose();
    });

    it('speaks NO_VOICE when the server has no speech-to-text', async () => {
      installBrowser({ handler: defaultServer({ stt: false }) });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('unavailable');
      expect(count('NO_VOICE')).toBe(1);
      rt.dispose();
    });

    it('speaks NO_VOICE while CPR runs without touching the beat', async () => {
      installBrowser({ mic: 'denied' });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      rt.tap('NO');
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      expect(audio.beating).toBe(true);
      expect(audio.stopBeat).not.toHaveBeenCalled();
      expect(count('NO_VOICE')).toBe(1);
      expect(audio.said.filter((x) => x.line === 'NO_VOICE')).toHaveLength(1);
      rt.dispose();
    });

    it('a NO_VOICE dropped by a phase change before it played is queued again, and spoken exactly once', async () => {
      installBrowser({ mic: 'denied' });
      const Runtime = await load();
      audio.holdStart = true; // lines wait in the queue until they can start
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('denied');
      rt.tap('NO'); // phase change: cancelSpeech drops the queued NO_VOICE
      await settle();
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      expect(rt.snapshot().state.phase).toBe('CPR');
      audio.startQueued();
      await settle();
      expect(count('NO_VOICE')).toBe(1);
      rt.tap('BREATHING'); // more phase changes afterwards: no repeat
      await settle();
      audio.startQueued();
      await settle();
      expect(count('NO_VOICE')).toBe(1);
      expect(audio.beating).toBe(true);
      rt.dispose();
    });

    it('a NO_VOICE cut off mid-line by a phase change is spoken again in full, exactly once more', async () => {
      installBrowser({ mic: 'denied' });
      const Runtime = await load();
      audio.holdSpeech = true; // lines play until finishSpeech() or a cancel
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(count('NO_VOICE')).toBe(1); // started
      rt.tap('NO'); // phase change cuts it off mid-line
      await settle();
      expect(count('NO_VOICE')).toBe(2); // queued again
      audio.finishSpeech(); // the second one plays to the end
      await settle();
      rt.tap('NOT_BREATHING');
      await settle();
      audio.finishSpeech();
      await settle();
      expect(count('NO_VOICE')).toBe(2); // told: no more
      rt.dispose();
    });

    it('when listening comes back, a NO_VOICE still waiting for its turn is dropped', async () => {
      installBrowser(); // no language chosen yet, so NO_VOICE is held back
      const Runtime = await load();
      const rt2 = new Runtime('practice', null, audio.asEngine());
      await rt2.start();
      await settle();
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      FakeWebSocket.last.serverClose(4003);
      await settle();
      expect(rt2.snapshot().state.phase).toBe('LISTEN');
      FakeWebSocket.last.serverSend({ type: 'ready' }); // recognition is back
      expect(rt2.snapshot().listeningOff).toBe(false);
      const before = count('NO_VOICE');
      rt2.chooseLang('en');
      await settle();
      expect(count('NO_VOICE')).toBe(before);
      rt2.dispose();
    });

    it('listening failing in the middle of CPR speaks NO_VOICE once and leaves the beat alone', async () => {
      const rt = await live();
      rt.tap('NO');
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      expect(count('NO_VOICE')).toBe(0);
      FakeWebSocket.last.serverClose(4003);
      await settle();
      expect(count('NO_VOICE')).toBe(1);
      expect(rt.snapshot().listeningOff).toBe(true);
      expect(rt.snapshot().state.phase).toBe('CPR');
      expect(audio.beating).toBe(true);
      expect(audio.stopBeat).not.toHaveBeenCalled();
      rt.dispose();
    });

    it('keeps listening-off showing through the retry loop after giving up, and clears when listening returns', async () => {
      const rt = await live();
      for (let i = 0; i < 6; i++) {
        FakeWebSocket.last.serverClose(1006);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      expect(rt.snapshot().stt).toBe('connecting'); // a retry is under way
      expect(rt.snapshot().listeningOff).toBe(true);
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      expect(rt.snapshot().listeningOff).toBe(false);
      rt.dispose();
    });
  });
});
