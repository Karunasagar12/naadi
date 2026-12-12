// Spike item 6: prove the server half of the browser WebRTC join from Node, with no browser.
//   1. POST /v1/live/sessions with { session, transport: { type: "webrtc", sdp: <offer> } } -> { session, transport: { sdp: <answer> } }
//   2. Attach a sideband WebSocket to wss://.../v1/live/sessions/{id}/attach and read the events.
// The SDP offer here is hand-written (audio + data channel m-lines, dummy ICE/DTLS values): enough for OpenAI to answer, not enough to carry media.
// Run: node --env-file=<env> scripts/spike/webrtc-server-half.mjs
import { api, KEY, writeOut, redact } from './lib.mjs';
import { Live } from './live.mjs';

const fp = Array.from({ length: 32 }, (_, i) => ((i * 37 + 11) & 255).toString(16).padStart(2, '0').toUpperCase()).join(':');
const offer = [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1', 'a=msid-semantic: WMS',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', 'a=rtcp:9 IN IP4 0.0.0.0', 'a=ice-ufrag:abcd', 'a=ice-pwd:abcdefghijklmnopqrstuvwx',
  `a=fingerprint:sha-256 ${fp}`, 'a=setup:actpass', 'a=mid:0', 'a=sendrecv', 'a=rtcp-mux', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:abcd', 'a=ice-pwd:abcdefghijklmnopqrstuvwx',
  `a=fingerprint:sha-256 ${fp}`, 'a=setup:actpass', 'a=mid:1', 'a=sctp-port:5000', 'a=max-message-size:262144', '',
].join('\r\n');

const body = {
  session: {
    model: 'gpt-live-1.1',
    instructions: 'You are Naadi, a CPR coach. One short sentence per reply.',
    delegation: { type: 'responses', responses: { model: 'gpt-6-luna', instructions: 'Backend prompt.' } },
  },
  transport: { type: 'webrtc', sdp: offer },
};
const r = await api('POST', 'https://api.openai.com/v1/live/sessions', body);
const answerSdp = r.json?.transport?.sdp;
const shape = r.json ? { ...r.json, transport: { ...r.json.transport, sdp: answerSdp ? `<${answerSdp.split('\n').length} lines; first: ${answerSdp.split('\n')[0].trim()}>` : undefined } } : r.text;
console.log('POST /v1/live/sessions ->', r.status, r.ms + 'ms');
console.log(JSON.stringify(shape).slice(0, 900));
writeOut('webrtc-server-half.json', { requestShape: { session: body.session, transport: { type: 'webrtc', sdp: '<browser SDP offer>' } }, status: r.status, ms: r.ms, response: shape, responseHeaders: r.rl, answerSdpHead: answerSdp?.split('\n').slice(0, 12).join('\n') });

const id = r.json?.session?.id;
if (id) {
  const s = new Live('sideband', { logFile: 'webrtc-sideband.jsonl' });
  try {
    await s.connect(`wss://api.openai.com/v1/live/sessions/${id}/attach`);
    console.log('sideband attached');
    await new Promise((res) => setTimeout(res, 4000));
    s.send({ type: 'session.instructions.append', delegation_id: null, content: 'Say hello in five words.' });
    await new Promise((res) => setTimeout(res, 3000));
    s.send({ type: 'session.close' });
    const closed = await s.waitFor((e) => e.type === 'session.closed', 10000, 'session.closed').catch((e) => ({ ev: { error: e.message } }));
    console.log('closed:', JSON.stringify(closed.ev).slice(0, 300));
    for (const [k, v] of s.types()) console.log(k, v.n, JSON.stringify(v.first.ev).slice(0, 200));
  } catch (e) { console.log('sideband error', redact(e.message)); }
}
process.exit(0);
