import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIMINGS } from '@naadi/core';
import { FakeAudio, FakeWebSocket, defaultServer, installBrowser, postedEvents, uninstallBrowser, type Browser } from './fakes';

// api.ts caches the server config in module state, so load a fresh copy per test.
async function load() {
  vi.resetModules();
  return (await import('../runtime')).CoachRuntime;
}

describe('CoachRuntime', () => {
  let b: Browser;
  let audio: FakeAudio;
  beforeEach(() => {
    vi.useFakeTimers();
    audio = new FakeAudio();
  });
  afterEach(() => {
    vi.useRealTimers();
    uninstallBrowser();
  });

  // Let promise chains (fetch, speech, connect) settle without moving the clock.
  const settle = () => vi.advanceTimersByTimeAsync(0);

  describe('question waits', () => {
    it('does not start the no-answer clock until the question has finished being spoken', async () => {
      b = installBrowser();
      audio.holdSpeech = true;
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs * 3); // a long line is still playing
      expect(rt.snapshot().state.unanswered).toBe(0);
      expect(audio.said.map((s) => s.line)).toEqual(['GREETING', 'ASK_RESPONSIVE']); // never repeated
      audio.finishSpeech(); // now the line has ended: the wait starts
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs - 1);
      expect(audio.said).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(audio.said.map((s) => s.line)).toEqual(['GREETING', 'ASK_RESPONSIVE', 'ASK_RESPONSIVE']);
      rt.dispose();
    });

    it('repeats the question after one silence, then treats a second silence as not responding', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      await settle();
      expect(audio.said.map((s) => s.line)).toEqual(['GREETING', 'ASK_RESPONSIVE']);
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs);
      expect(audio.said.map((s) => s.line)).toEqual(['GREETING', 'ASK_RESPONSIVE', 'ASK_RESPONSIVE']);
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs);
      expect(rt.snapshot().state.phase).toBe('ASK_BREATHING');
      rt.dispose();
    });

    it('an answer cancels the pending wait', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), true);
      await rt.start();
      await settle();
      rt.tap('NO');
      const phase = rt.snapshot().state.phase;
      expect(phase).not.toBe('ASK_RESPONSIVE');
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs - 100);
      expect(rt.snapshot().state.phase).toBe(phase); // no stale timer from the old question
      rt.dispose();
    });

    it('a new state drops speech still queued from the last one', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), true);
      await rt.start();
      audio.cancelSpeech.mockClear();
      rt.tap('NO');
      expect(audio.cancelSpeech).toHaveBeenCalled();
      rt.dispose();
    });

    it('while someone is talking, the no-answer timer is pushed back to 6 s', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      await settle();
      const asked = audio.said.length;
      await vi.advanceTimersByTimeAsync(TIMINGS.answerMs - 1000);
      FakeWebSocket.last?.serverSend({ type: 'speech_start' });
      await vi.advanceTimersByTimeAsync(5900); // would have fired at 7 s without the push-back
      expect(audio.said.length).toBe(asked);
      await vi.advanceTimersByTimeAsync(200);
      expect(audio.said.length).toBe(asked + 1);
      rt.dispose();
    });

    it('in a noisy room, only the first two speech starts push the wait back', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      await settle();
      const asked = audio.said.length;
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        FakeWebSocket.last?.serverSend({ type: 'speech_start' });
      }
      // The second start (t=2 s) set the last deadline: t=8 s. Later starts must not move it.
      await vi.advanceTimersByTimeAsync(3999); // t=7999
      expect(audio.said.length).toBe(asked);
      await vi.advanceTimersByTimeAsync(1); // t=8000
      expect(audio.said.length).toBe(asked + 1);
      rt.dispose();
    });

    it('a new question gets its own two push-backs', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      await settle();
      // Use up the cap on the first ask: starts at 0.5, 1.0 and 1.5 s, so the deadline is 1.0 + 6 = 7.0 s.
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(500);
        FakeWebSocket.last?.serverSend({ type: 'speech_start' });
      }
      await vi.advanceTimersByTimeAsync(5500); // t=7.0 s: the question is asked again
      const asked = audio.said.length;
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      // Fresh question: a speech start at +2 s pushes its deadline to +8 s (it would be +7 s).
      await vi.advanceTimersByTimeAsync(2000);
      FakeWebSocket.last?.serverSend({ type: 'speech_start' });
      await vi.advanceTimersByTimeAsync(5900); // +7.9 s: would have fired at +7 s without the push-back
      expect(audio.said.length).toBe(asked);
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      await vi.advanceTimersByTimeAsync(100); // +8.0 s: now it fires, on time
      expect(rt.snapshot().state.phase).toBe('ASK_BREATHING');
      rt.dispose();
    });

    it('the CONSCIOUS recheck (a plain timer, not an ask) also gets its own two push-backs', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), false);
      await rt.start();
      await settle();
      for (let i = 0; i < 3; i++) {
        // Use up the cap on the first question.
        await vi.advanceTimersByTimeAsync(500);
        FakeWebSocket.last?.serverSend({ type: 'speech_start' });
      }
      rt.tap('YES');
      await settle(); // CONSCIOUS line spoken; the 20 s recheck starts now (t0)
      expect(rt.snapshot().state.phase).toBe('CONSCIOUS');
      await vi.advanceTimersByTimeAsync(TIMINGS.recheckMs - 2000);
      FakeWebSocket.last?.serverSend({ type: 'speech_start' }); // t0+18 s: deadline t0+24 s
      await vi.advanceTimersByTimeAsync(1000);
      FakeWebSocket.last?.serverSend({ type: 'speech_start' }); // t0+19 s: deadline t0+25 s
      await vi.advanceTimersByTimeAsync(1000);
      FakeWebSocket.last?.serverSend({ type: 'speech_start' }); // t0+20 s: over the cap, ignored
      expect(rt.snapshot().state.phase).toBe('CONSCIOUS'); // without the reset it would have fired at t0+20 s
      await vi.advanceTimersByTimeAsync(4999); // t0+24.999 s
      expect(rt.snapshot().state.phase).toBe('CONSCIOUS');
      await vi.advanceTimersByTimeAsync(1); // t0+25 s
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE');
      rt.dispose();
    });
  });

  describe('listening status (mic and socket)', () => {
    it('is off for a scripted practice session', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), true);
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('off');
      expect(FakeWebSocket.instances).toHaveLength(0);
      rt.dispose();
    });

    it('goes connecting, then listening when the socket is ready', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('connecting');
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      expect(rt.snapshot().stt).toBe('listening');
      rt.dispose();
    });

    it('is denied when the microphone is refused, and the coach carries on', async () => {
      b = installBrowser({ mic: 'denied' });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('denied');
      rt.tap('NO');
      expect(rt.snapshot().state.phase).not.toBe('ASK_RESPONSIVE'); // buttons still drive the machine
      rt.dispose();
    });

    it('is error when the browser has no microphone API', async () => {
      b = installBrowser({ mic: 'missing' });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('error');
      rt.dispose();
    });

    it('is error when the browser cannot do audio worklets', async () => {
      b = installBrowser();
      delete (audio.ctx as Record<string, unknown>).audioWorklet;
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('error');
      rt.dispose();
    });

    it('is unavailable when the server has no speech-to-text', async () => {
      b = installBrowser({ handler: defaultServer({ stt: false }) });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().stt).toBe('unavailable');
      rt.dispose();
    });

    it('drops to connecting when the socket dies, and recovers', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      FakeWebSocket.last.serverClose(1006);
      expect(rt.snapshot().stt).toBe('connecting');
      await vi.advanceTimersByTimeAsync(800);
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      expect(rt.snapshot().stt).toBe('listening');
      rt.dispose();
    });

    it('turns the speech heard into a machine event', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'final', text: 'no she is not responding', lang: 'en', intent: 'NO', confidence: 0.95 });
      expect(rt.snapshot().heard?.matched).toBe(true);
      expect(rt.snapshot().state.phase).not.toBe('ASK_RESPONSIVE');
      rt.dispose();
    });

    it('stops listening on dispose', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      const ws = FakeWebSocket.last;
      rt.dispose();
      expect(ws.closedWith).toBe(1000);
      expect(audio.stopBeat).toHaveBeenCalled();
    });
  });

  describe('offline start and sync', () => {
    it('starts offline, coaches anyway, and brings up listening and the network when the server is reached', async () => {
      b = installBrowser({ handler: () => 'fail' });
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      expect(rt.snapshot().online).toBe(false);
      expect(rt.snapshot().stt).toBe('connecting');
      expect(rt.snapshot().incident).toBeNull();
      expect(rt.snapshot().state.phase).toBe('ASK_RESPONSIVE'); // the coach never waits on the network
      rt.tap('NO');

      b.fetch.setHandler(defaultServer());
      await vi.advanceTimersByTimeAsync(2100);
      expect(rt.snapshot().online).toBe(true);
      expect(rt.snapshot().incident?.id).toBe('inc1');
      expect(FakeWebSocket.instances).toHaveLength(1); // connect() ran: the mic socket is up
      expect(b.fetch.calls.some((c) => c.url === '/api/incidents/inc1/net')).toBe(true);
      const kinds = postedEvents(b.fetch).map((e) => e.kind);
      expect(kinds).toContain('utterance'); // the button press made offline was kept and synced
      expect(kinds).toContain('record');
      rt.dispose();
    });

    it('goes offline in the view when the browser says so, and tells the socket to reconnect when back', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine());
      await rt.start();
      await settle();
      b.window.dispatchEvent(new Event('offline'));
      expect(rt.snapshot().online).toBe(false);
      FakeWebSocket.last.serverClose(1006);
      expect(FakeWebSocket.instances).toHaveLength(1);
      b.window.dispatchEvent(new Event('online'));
      expect(FakeWebSocket.instances).toHaveLength(2); // reconnect() fired at once, not after the backoff
      await vi.advanceTimersByTimeAsync(200);
      expect(rt.snapshot().online).toBe(true);
      rt.dispose();
    });
  });

  describe('safety: the beat', () => {
    it('keeps the beat going through a network drop and stops only on a confirmed answer', async () => {
      b = installBrowser();
      const Runtime = await load();
      const rt = new Runtime('practice', 'en', audio.asEngine(), true);
      await rt.start();
      await settle();
      rt.tap('NO'); // not responding
      rt.tap('NOT_BREATHING');
      rt.ready();
      expect(rt.snapshot().state.phase).toBe('CPR');
      expect(audio.beating).toBe(true);
      b.fetch.setHandler(() => 'fail');
      b.window.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(rt.snapshot().state.phase).toBe('CPR');
      expect(audio.beating).toBe(true);
      rt.dispose();
    });
  });
});
