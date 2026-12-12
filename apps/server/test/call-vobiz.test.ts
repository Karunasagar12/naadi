import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeVobiz, realVobiz, signV1, signV3 } from '../src/call/vobiz.js';

const TOKEN = 'tok-NEVER-LEAK-1234';
const URL_ = 'https://naadi.example/api/call/answer';

describe('vobiz answer xml', () => {
  const v = realVobiz({ authId: 'MA_TEST', authToken: TOKEN });
  it('asks for a two-way mu-law 8 kHz stream that keeps the call alive (the documented attributes)', () => {
    expect(v.answerXml('wss://naadi.example/api/call/stream?c=inc1&k=key1')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">wss://naadi.example/api/call/stream?c=inc1&amp;k=key1</Stream>\n</Response>',
    );
  });
  it('escapes anything odd in the stream url', () => {
    expect(v.answerXml('wss://h/x?a=<b>&c="d"')).not.toMatch(/<b>|"d"/);
  });
  it('hangs up with a rejection', () => {
    expect(v.hangupXml()).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup reason="rejected"/>\n</Response>');
  });
});

describe('vobiz stream codec', () => {
  const v = realVobiz({ authId: 'MA_TEST', authToken: TOKEN });
  it('parses start, media, dtmf, cleared and other events', () => {
    expect(v.parse(JSON.stringify({ event: 'start', sequenceNumber: 0, start: { callId: 'CALL1', streamId: 'STR1', mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }))).toEqual({ type: 'start', callId: 'CALL1', streamId: 'STR1' });
    const payload = Buffer.from([1, 2, 3, 250]);
    const m = v.parse(JSON.stringify({ event: 'media', streamId: 'STR1', media: { track: 'inbound', payload: payload.toString('base64') } }));
    expect(m.type).toBe('media');
    expect(m.type === 'media' && m.payload.equals(payload)).toBe(true);
    expect(v.parse('{"event":"dtmf","dtmf":{"digit":"5"}}')).toEqual({ type: 'other' });
    expect(v.parse('{"event":"clearedAudio","streamId":"S"}')).toEqual({ type: 'cleared' });
    expect(v.parse('{"event":"playedStream","name":"x"}')).toEqual({ type: 'other' });
  });
  it('never throws on garbage', () => {
    for (const g of ['', 'nope', '[]', 'null', '42', '{"event":5}', '{"event":"media"}', '{"event":"media","media":{"payload":7}}', '{"event":"start"}', '{"event":"start","start":{"callId":3}}', 'x'.repeat(200_000)]) {
      expect(() => v.parse(g)).not.toThrow();
    }
    expect(v.parse('{"event":"media","media":{"payload":7}}')).toEqual({ type: 'other' });
    expect(v.parse('{"event":"start","start":{"callId":3}}')).toEqual({ type: 'other' });
    expect(v.parse('x'.repeat(200_000))).toEqual({ type: 'other' });
  });
  it('builds play and clear messages with the stream id, raw mu-law at 8000', () => {
    const p = JSON.parse(v.play('STR1', Buffer.from([9, 8, 7])));
    expect(p).toEqual({ event: 'playAudio', streamId: 'STR1', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: Buffer.from([9, 8, 7]).toString('base64') } });
    expect(JSON.parse(v.clear('STR1'))).toEqual({ event: 'clearAudio', streamId: 'STR1' });
  });
});

describe('vobiz webhook verification', () => {
  const form = { CallUUID: 'c-1', From: '+919876543210', To: '+918064272304', Event: 'StartApp' };
  const v = realVobiz({ authId: 'MA_TEST', authToken: TOKEN, now: () => 1_000_000 });
  const v1 = (f: Record<string, string>, url = URL_) => signV1(TOKEN, url, f);

  it('signs as the docs say: base url (query removed) plus sorted k=v joined with &, HMAC-SHA1, base64', () => {
    const msg = `${URL_}CallUUID=c-1&Event=StartApp&From=+919876543210&To=+918064272304`;
    expect(signV1(TOKEN, `${URL_}?x=1`, form)).toBe(createHmac('sha1', TOKEN).update(msg).digest('base64'));
    expect(signV3(TOKEN, URL_, '123')).toBe(createHmac('sha256', TOKEN).update(`${URL_}.123`).digest('base64'));
  });
  it('accepts a correct V1 signature', () => {
    expect(v.verifyWebhook({ 'x-vobiz-signature': v1(form) }, form, URL_)).toBe(true);
  });
  it('rejects a wrong, missing, tampered or other-url signature', () => {
    expect(v.verifyWebhook({ 'x-vobiz-signature': 'AAAA' }, form, URL_)).toBe(false);
    expect(v.verifyWebhook({}, form, URL_)).toBe(false);
    expect(v.verifyWebhook({ 'x-vobiz-signature': v1(form) }, { ...form, From: '+910000000000' }, URL_)).toBe(false);
    expect(v.verifyWebhook({ 'x-vobiz-signature': v1(form, 'https://evil.example/api/call/answer') }, form, URL_)).toBe(false);
    expect(v.verifyWebhook({ 'x-vobiz-signature': [v1(form)] as unknown as string }, form, URL_)).toBe(true);
    expect(v.verifyWebhook({ 'x-vobiz-signature': 'a'.repeat(5000) }, form, URL_)).toBe(false);
  });
  it('accepts a V3 signature once, and refuses the same nonce again', () => {
    const h = { 'x-vobiz-signature-v3': signV3(TOKEN, URL_, 'nonce-1'), 'x-vobiz-signature-v3-nonce': 'nonce-1' };
    expect(v.verifyWebhook(h, form, URL_)).toBe(true);
    expect(v.verifyWebhook(h, form, URL_)).toBe(false);
    expect(v.verifyWebhook({ 'x-vobiz-signature-v3': signV3('other-token', URL_, 'n2'), 'x-vobiz-signature-v3-nonce': 'n2' }, form, URL_)).toBe(false);
  });
  it('with no auth token configured nothing verifies', () => {
    const none = realVobiz({ authId: '', authToken: '' });
    expect(none.verifyWebhook({ 'x-vobiz-signature': signV1('', URL_, form) }, form, URL_)).toBe(false);
  });
});

describe('vobiz hangup api', () => {
  let srv: Server | null = null;
  afterEach(() => void srv?.close());
  const serve = async (status: number) => {
    const seen: Array<{ method?: string; url?: string; headers: IncomingMessage['headers'] }> = [];
    srv = createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      res.statusCode = status;
      res.end('{"secret":"body"}');
    });
    await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
    return { seen, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1` };
  };
  it('sends DELETE with the auth headers', async () => {
    const { seen, base } = await serve(204);
    await realVobiz({ authId: 'MA_TEST', authToken: TOKEN, apiBase: base }).hangup('CALL 1/x');
    expect(seen[0]!.method).toBe('DELETE');
    expect(seen[0]!.url).toBe('/api/v1/Account/MA_TEST/Call/CALL%201%2Fx/');
    expect(seen[0]!.headers['x-auth-id']).toBe('MA_TEST');
    expect(seen[0]!.headers['x-auth-token']).toBe(TOKEN);
  });
  it('an error never carries the token, the call id or the body', async () => {
    const { base } = await serve(500);
    const err = await realVobiz({ authId: 'MA_TEST', authToken: TOKEN, apiBase: base }).hangup('CALL-SECRET-9').then(() => new Error('no error'), (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).not.toMatch(/NEVER-LEAK|CALL-SECRET|secret|MA_TEST/);
  });
  it('a network failure is an error without the token', async () => {
    const err = await realVobiz({ authId: 'MA_TEST', authToken: TOKEN, apiBase: 'http://127.0.0.1:1/api/v1' }).hangup('c').then(() => new Error('no error'), (e: Error) => e);
    expect(String(err.message)).not.toContain(TOKEN);
  });
});

describe('fakeVobiz', () => {
  it('records hangups and verifies with a known token', async () => {
    const f = fakeVobiz();
    await f.hangup('CALL-1');
    expect(f.hangups).toEqual(['CALL-1']);
    const form = { a: 'b' };
    expect(f.verifyWebhook({ 'x-vobiz-signature': f.sign(URL_, form) }, form, URL_)).toBe(true);
  });
});
