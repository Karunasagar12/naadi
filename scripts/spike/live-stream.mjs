// Spike item 2: full event stream of one short Live session over WebSocket (client delegation, synthetic caller audio).
// Run: node --env-file=<env> scripts/spike/live-stream.mjs <fixture dir>
import { Live, pcm } from './live.mjs';
import { writeOut } from './lib.mjs';

const dir = process.argv[2];
const s = new Live('stream', { logFile: 'live-stream.jsonl' });
const session = await s.start({
  model: 'gpt-live-1.1',
  instructions: 'You are an emergency line operator. Be brief: at most two short sentences per reply.',
});
console.log('started', session.id.slice(0, 12) + '...', JSON.stringify({ speech_eagerness: session.speech_eagerness, delegation: session.delegation, status: session.status }));
await s.silence(1000);
await s.streamPcm(pcm(`${dir}/collapsed-gpt-4o-mini-tts.pcm`), { tailMs: 6000 });
await s.silence(2000);
const closed = await s.close();
const summary = [...s.types()].map(([k, v]) => ({ type: k, count: v.n, firstAtMs: v.first.t, example: JSON.stringify(v.first.ev).slice(0, 260) }));
writeOut('live-stream-types.json', { inputTranscript: s.text('input'), outputTranscript: s.text('output'), audioBytesOut: s.audioBytes, closed, summary });
console.log('in :', s.text('input'));
console.log('out:', s.text('output'));
console.log('closed:', JSON.stringify(closed));
console.table(summary.map((x) => ({ type: x.type, n: x.count, firstMs: x.firstAtMs })));
