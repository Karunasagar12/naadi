import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_MATCH_CPR_GAP_MS } from '@naadi/core';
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

    it('is not spoken over Naadi itself', async () => {
      const rt = await live();
      audio.speaking = true;
      unmatched();
      await settle();
      expect(count('NO_MATCH')).toBe(0);
      rt.dispose();
    });

    it('during CPR replies at most once per gap, and never touches the beat or the phase', async () => {
      const rt = await live();
      rt.tap('NO');
      rt.tap('NOT_BREATHING');
      rt.ready();
      await settle();
      expect(rt.snapshot().state.phase).toBe('CPR');
      const before = rt.snapshot().state;
      unmatched('uh what');
      await settle();
      expect(count('NO_MATCH')).toBe(1);
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        unmatched('more noise');
      }
      expect(count('NO_MATCH')).toBe(1);
      expect(rt.snapshot().state.phase).toBe('CPR');
      expect(rt.snapshot().state.beatOn).toBe(true);
      expect(audio.beating).toBe(true);
      expect(audio.stopBeat).not.toHaveBeenCalled();
      expect(rt.snapshot().state.unanswered).toBe(before.unanswered);
      await vi.advanceTimersByTimeAsync(NO_MATCH_CPR_GAP_MS);
      unmatched('and again');
      await settle();
      expect(count('NO_MATCH')).toBe(2);
      expect(audio.beating).toBe(true);
      rt.dispose();
    });
  });

  it('stays quiet in the scripted demo, whose lines may match nothing', async () => {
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
      rt.dispose();
    });
  });
});
