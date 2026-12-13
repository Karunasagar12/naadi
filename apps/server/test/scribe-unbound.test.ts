import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { scribeSession, wordTimes, type ScribeOut } from '../src/scribe.js';

/** Words that cannot be tied to the audio clock leave the whole utterance unbound; audio from before a reconnect is never replayed into the new clock. */

describe('wordTimes: one bad word leaves the whole utterance unbound', () => {
  it('a word with no valid timestamp makes the result undefined (it is not silently dropped)', () => {
    expect(wordTimes([{ text: 'a', start: 1, end: 1.4, type: 'word' }, { text: 'b', type: 'word' }, { text: 'c', start: 2, end: 2.3, type: 'word' }])).toBeUndefined();
    expect(wordTimes([{ text: 'a', start: 1, end: 1.4 }, { text: 'b', start: NaN, end: 2 }])).toBeUndefined();
    expect(wordTimes([{ text: 'a', start: 3, end: 2 }])).toBeUndefined();
    expect(wordTimes([null, { start: 1, end: 2 }])).toBeUndefined();
  });
  it('spacing and audio-event entries are not words and may carry no times', () => {
    expect(wordTimes([{ text: 'a', start: 1, end: 1.4, type: 'word' }, { text: ' ', type: 'spacing' }, { text: '(laughs)', type: 'audio_event' }])).toEqual([{ start: 1, end: 1.4 }]);
  });
  it('all valid words are kept', () => {
    expect(wordTimes([{ start: 0.5, end: 0.9 }, { start: 1, end: 1.2, type: 'word' }])).toEqual([{ start: 0.5, end: 0.9 }, { start: 1, end: 1.2 }]);
  });
});

describe('a Scribe reconnect before session_started', () => {
  let wss: WebSocketServer;
  afterEach(() => wss?.close());

  it('does not replay audio queued for the old session into the new clock: the first frame after the reconnect starts at zero and is the first the new session hears', async () => {
    wss = new WebSocketServer({ port: 0 });
    const conns: Array<{ chunks: Buffer[] }> = [];
    wss.on('connection', (ws) => {
      const c = { chunks: [] as Buffer[] };
      conns.push(c);
      if (conns.length === 1) {
        ws.close(1011); // dies before session_started, while audio is queued
        return;
      }
      ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's', config: {} }));
      ws.on('message', (raw) => c.chunks.push(Buffer.from(String(JSON.parse(raw.toString()).audio_base_64), 'base64')));
    });
    const outs: ScribeOut[] = [];
    const s = scribeSession({ key: 'k', url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/rt`, lang: 'ta', out: (m) => outs.push(m), done: () => undefined });
    const old = Buffer.alloc(3200, 9); // spoken during the question, queued
    expect(s.sendAudio(old)).toBe(0);
    expect(s.sendAudio(old)).toBeCloseTo(0.1);
    await new Promise((r) => setTimeout(r, 400)); // the first socket closed, a fresh session started
    expect(outs.some((o) => o.kind === 'clock_reset')).toBe(true);
    const fresh = Buffer.alloc(3200, 3);
    expect(s.sendAudio(fresh)).toBe(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(conns[1]!.chunks).toHaveLength(1);
    expect(conns[1]!.chunks[0]!.every((b) => b === 3)).toBe(true);
    s.close();
  });
});
