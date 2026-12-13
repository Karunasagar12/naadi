import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SttClient, type Heard, type SttStatus } from '../stt';
import { FakeAudio, FakeWebSocket, FakeWorkletNode, installBrowser, uninstallBrowser, type Browser } from './fakes';

const ID = { id: 'inc1', token: 'tok1' };

function setup(opts: Parameters<typeof installBrowser>[0] = {}, lang: 'en' | 'hi' | null = null) {
  const b = installBrowser(opts);
  const audio = new FakeAudio();
  const statuses: SttStatus[] = [];
  const finals: Heard[] = [];
  const partials: string[] = [];
  const talking: boolean[] = [];
  const client = new SttClient(audio.asEngine(), ID, lang, {
    onStatus: (s) => statuses.push(s),
    onFinal: (h) => finals.push(h),
    onPartial: (t) => partials.push(t),
    onSpeech: (t) => talking.push(t),
  });
  return { b, audio, statuses, finals, partials, talking, client };
}

describe('SttClient', () => {
  let b: Browser;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    uninstallBrowser();
  });

  it('if the audio worklet cannot load after the microphone was granted: no unhandled rejection, the microphone is released and the status is error, no socket', async () => {
    const t = setup();
    b = t.b;
    t.audio.worklet.addModule.mockImplementationOnce(() => Promise.reject(new Error('worklet 404')));
    await expect(t.client.start()).resolves.toBeUndefined();
    expect(t.statuses).toEqual(['error']);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(t.b.stream.getTracks().every((tr: { stopped: boolean }) => tr.stopped)).toBe(true);
  });

  it('reports denied when the microphone is refused, and opens no socket', async () => {
    const t = setup({ mic: 'denied' });
    b = t.b;
    await t.client.start();
    expect(t.statuses).toEqual(['denied']);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('goes connecting then listening once the server says ready, with the incident and language in the URL', async () => {
    const t = setup({}, 'hi');
    await t.client.start();
    const ws = FakeWebSocket.last;
    expect(t.statuses).toEqual(['connecting']);
    const url = new URL(ws.url);
    expect(url.protocol).toBe('wss:');
    expect(url.pathname).toBe('/api/stt');
    expect(url.searchParams.get('id')).toBe('inc1');
    expect(url.searchParams.get('token')).toBe('tok1');
    expect(url.searchParams.get('lang')).toBe('hi');
    ws.serverOpen();
    ws.serverSend({ type: 'ready' });
    expect(t.statuses).toEqual(['connecting', 'listening']);
  });

  it('asks for language auto-detect when none is chosen', async () => {
    const t = setup();
    await t.client.start();
    expect(new URL(FakeWebSocket.last.url).searchParams.get('lang')).toBe('auto');
  });

  it('passes finals, partials and speech edges through, and ignores junk frames', async () => {
    const t = setup();
    await t.client.start();
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    ws.serverSend('not json');
    ws.serverSend({ type: 'partial', text: 'is she' });
    ws.serverSend({ type: 'speech_start' });
    ws.serverSend({ type: 'final', text: 'she is not breathing', lang: 'en', intent: 'NOT_BREATHING', confidence: 0.9 });
    ws.serverSend({ type: 'speech_end' });
    ws.serverSend({ type: 'final', text: '' });
    expect(t.partials).toEqual(['is she']);
    expect(t.talking).toEqual([true, false]);
    expect(t.finals).toEqual([{ text: 'she is not breathing', lang: 'en', intent: 'NOT_BREATHING', confidence: 0.9 }]);
  });

  it('mutes audio while Naadi speaks and for 350 ms after, then sends the real chunk', async () => {
    const t = setup();
    await t.client.start();
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    const node = FakeWorkletNode.first;
    const sentValue = (buf?: ArrayBuffer) => new Uint8Array(buf ?? new ArrayBuffer(0)).some((x) => x !== 0);

    const chunk = () => {
      const data = new ArrayBuffer(4);
      new Uint8Array(data).fill(7);
      node.port.onmessage?.({ data });
    };
    chunk();
    expect(sentValue(ws.binarySent()[0])).toBe(true);

    t.audio.setSpeaking(true);
    chunk();
    expect(sentValue(ws.binarySent()[1])).toBe(false);
    expect(ws.binarySent()[1]?.byteLength).toBe(4); // silence, same length: the stream stays in step

    t.audio.setSpeaking(false);
    chunk();
    expect(sentValue(ws.binarySent()[2])).toBe(false); // still in the 350 ms tail
    vi.setSystemTime(Date.now() + 400);
    vi.advanceTimersByTime(400);
    chunk();
    expect(sentValue(ws.binarySent()[3])).toBe(true);
  });

  it('does not send while the socket is not open', async () => {
    const t = setup();
    await t.client.start();
    FakeWorkletNode.first.chunk();
    expect(FakeWebSocket.last.sent).toHaveLength(0);
  });

  describe('socket failure', () => {
    it('retries with backoff and returns to listening when the server comes back', async () => {
      const t = setup();
      await t.client.start();
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      FakeWebSocket.last.serverClose(1006);
      expect(t.statuses.at(-1)).toBe('connecting');
      expect(FakeWebSocket.instances).toHaveLength(1);
      vi.advanceTimersByTime(800); // first retry after 800 ms
      expect(FakeWebSocket.instances).toHaveLength(2);
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      expect(t.statuses.at(-1)).toBe('listening');
    });

    it('backs off longer each time and turns to error after more than five failures, but keeps trying', async () => {
      const t = setup();
      await t.client.start();
      for (let i = 1; i <= 6; i++) {
        FakeWebSocket.last.serverClose(1006);
        expect(t.statuses.at(-1)).toBe(i > 5 ? 'error' : 'connecting');
        const before = FakeWebSocket.instances.length;
        vi.advanceTimersByTime(800 * i - 1);
        expect(FakeWebSocket.instances).toHaveLength(before);
        vi.advanceTimersByTime(1);
        expect(FakeWebSocket.instances).toHaveLength(before + 1);
      }
    });

    it('caps the backoff at 10 seconds', async () => {
      const t = setup();
      await t.client.start();
      for (let i = 1; i <= 14; i++) {
        FakeWebSocket.last.serverClose(1006);
        vi.advanceTimersByTime(10_000);
      }
      const before = FakeWebSocket.instances.length;
      FakeWebSocket.last.serverClose(1006);
      vi.advanceTimersByTime(10_000);
      expect(FakeWebSocket.instances).toHaveLength(before + 1);
    });

    it.each([
      [4001, 'unavailable'],
      [4004, 'unavailable'],
      [4003, 'error'],
    ] as const)('close code %i is final: status %s and no retry', async (code, status) => {
      const t = setup();
      await t.client.start();
      FakeWebSocket.last.serverClose(code);
      expect(t.statuses.at(-1)).toBe(status);
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('a successful ready resets the retry count', async () => {
      const t = setup();
      await t.client.start();
      for (let i = 0; i < 4; i++) {
        FakeWebSocket.last.serverClose(1006);
        vi.advanceTimersByTime(10_000);
      }
      FakeWebSocket.last.serverOpen();
      FakeWebSocket.last.serverSend({ type: 'ready' });
      FakeWebSocket.last.serverClose(1006);
      expect(t.statuses.at(-1)).toBe('connecting');
      const before = FakeWebSocket.instances.length;
      vi.advanceTimersByTime(800);
      expect(FakeWebSocket.instances).toHaveLength(before + 1);
    });
  });

  describe('reconnect()', () => {
    it('retries now instead of waiting out the backoff, and resets the count', async () => {
      const t = setup();
      await t.client.start();
      FakeWebSocket.last.serverClose(1006);
      expect(FakeWebSocket.instances).toHaveLength(1);
      t.client.reconnect();
      expect(FakeWebSocket.instances).toHaveLength(2);
      vi.advanceTimersByTime(10_000); // the old backoff timer was cancelled
      expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('does nothing while the socket is still connecting or open', async () => {
      const t = setup();
      await t.client.start();
      t.client.reconnect();
      expect(FakeWebSocket.instances).toHaveLength(1);
      FakeWebSocket.last.serverOpen();
      t.client.reconnect();
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('does nothing before the microphone is running or after stop()', async () => {
      const denied = setup({ mic: 'denied' });
      await denied.client.start();
      denied.client.reconnect();
      expect(FakeWebSocket.instances).toHaveLength(0);
      uninstallBrowser();
      const t = setup();
      await t.client.start();
      t.client.stop();
      t.client.reconnect();
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
  });

  it('sends pings every 20 s while open', async () => {
    const t = setup();
    await t.client.start();
    FakeWebSocket.last.serverOpen();
    vi.advanceTimersByTime(40_000);
    expect(FakeWebSocket.last.jsonSent().filter((m) => m.type === 'ping')).toHaveLength(2);
  });

  it('setLang tells an open socket and is used for the next connection', async () => {
    const t = setup();
    await t.client.start();
    const first = FakeWebSocket.last;
    t.client.setLang('ta'); // still connecting: nothing sent
    expect(first.sent).toHaveLength(0);
    first.serverOpen();
    t.client.setLang('te');
    expect(first.jsonSent()).toContainEqual({ type: 'lang', lang: 'te' });
    first.serverClose(1006);
    vi.advanceTimersByTime(800);
    expect(new URL(FakeWebSocket.last.url).searchParams.get('lang')).toBe('te');
  });

  describe('stop()', () => {
    it('closes the socket, releases the microphone, reports off and never reconnects', async () => {
      const t = setup();
      await t.client.start();
      const ws = FakeWebSocket.last;
      ws.serverOpen();
      t.client.stop();
      expect(ws.closedWith).toBe(1000);
      expect(t.b.stream.tracks.every((x) => x.stopped)).toBe(true);
      expect(FakeWorkletNode.first.connected).toBe(false);
      expect(t.statuses.at(-1)).toBe('off');
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('stopping while the permission prompt is open releases the mic as soon as it is granted', async () => {
      const t = setup();
      const started = t.client.start();
      t.client.stop();
      await started;
      expect(t.b.stream.tracks.every((x) => x.stopped)).toBe(true);
      expect(FakeWebSocket.instances).toHaveLength(0);
    });
  });
});
