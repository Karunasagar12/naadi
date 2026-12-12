// Spike item 3b: client delegation. GPT-Live raises session.delegation.created (no task text); our server runs the brain and answers
// with session.thinking.append / session.commentary.append carrying the delegation id.
// Run: node --env-file=<env> scripts/spike/live-client.mjs <fixture dir>
import { Live, pcm } from './live.mjs';
import { writeOut } from './lib.mjs';

const dir = process.argv[2];
const s = new Live('client', { logFile: 'live-client.jsonl' });
await s.start({
  model: 'gpt-live-1.1',
  instructions: 'You are Naadi, a calm emergency CPR coach on a phone call. One short sentence per reply. Whenever the caller describes a collapse or answers a question about breathing, delegate to the backend and wait for its result; speak only what the backend tells you to.',
  delegation: { type: 'client', acknowledgement_delay_ms: 800 },
});
await s.silence(500);
const sayAt = s.now();
await s.streamPcm(pcm(`${dir}/notbreathing-gpt-4o-mini-tts.pcm`), { tailMs: 300 });
let d;
try {
  d = await s.waitFor((e) => e.type === 'session.delegation.created', 12000, 'delegation.created');
  console.log(`delegation.created at +${d.t - sayAt}ms:`, JSON.stringify(d.ev));
  // quiet context first (cancels the automatic acknowledgment), then the verified result to speak
  s.send({ type: 'session.thinking.append', delegation_id: d.ev.delegation.id, content: 'Compression count started by the app.' });
  await s.silence(1500);
  const cid = s.send({ type: 'session.commentary.append', delegation_id: d.ev.delegation.id, content: 'Tell them to put the heel of one hand on the centre of the chest and push hard and fast. Compressions have started.' });
  console.log('commentary sent at', s.now() - sayAt, 'event_id', cid);
} catch (e) { console.log('no delegation:', e.message); }
await s.silence(7000);
const closed = await s.close();
const summary = [...s.types()].map(([k, v]) => ({ type: k, count: v.n, firstAtMs: v.first.t, example: JSON.stringify(v.first.ev).slice(0, 400) }));
writeOut('live-client-summary.json', { delegation: d?.ev, inputTranscript: s.text('input'), outputTranscript: s.text('output'), closed: { reason: closed.reason, usage: closed.usage }, summary });
console.log('in :', s.text('input'));
console.log('out:', s.text('output'));
console.table(summary.map((x) => ({ type: x.type, n: x.count, firstMs: x.firstAtMs })));
process.exit(0);
