import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { scribeSession, type ScribeOut } from '../src/scribe.js';

/** A Scribe stand-in that commits "No" once, then again later, each with its timestamped echo. */
let fake: WebSocketServer;
let url: string;
let sock: WebSocket | null = null;

beforeAll(() => {
  fake = new WebSocketServer({ port: 0 });
  fake.on('connection', (ws) => {
    sock = ws;
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's', config: {} }));
  });
  url = `ws://127.0.0.1:${(fake.address() as AddressInfo).port}/rt`;
});
afterAll(() => fake.close());

const until = async (fn: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('Scribe finals', () => {
  it('drops the timestamped echo but keeps the same word said again later', async () => {
    let clock = 1_000_000;
    const out: ScribeOut[] = [];
    const s = scribeSession({ key: 'k', url, lang: 'en', out: (m) => out.push(m), done: () => undefined, now: () => clock });
    await until(() => sock != null && out.some((m) => m.kind === 'ready'));
    const commit = (text: string) => {
      sock!.send(JSON.stringify({ message_type: 'committed_transcript', text }));
      sock!.send(JSON.stringify({ message_type: 'committed_transcript_with_timestamps', text, language_code: 'eng', words: [] }));
    };
    const finals = () => out.filter((m) => m.kind === 'final');
    commit('No.');
    await until(() => finals().length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(finals()).toHaveLength(1);
    clock += 20_000;
    commit('No.');
    await until(() => finals().length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(finals()).toHaveLength(2);
    s.close();
  });
});
