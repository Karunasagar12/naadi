// Spike item 7: native Decisions delegation (session.delegation.type "decisions") and a transcript trigger (session.triggers) in a Live session.
// Run: node --env-file=<env> scripts/spike/live-decisions.mjs <fixture dir> [delegation|triggers|both]
import { Live, pcm } from './live.mjs';
import { writeOut } from './lib.mjs';

const [dir, which = 'both'] = process.argv.slice(2);
const callQ = {
  type: 'choice', name: 'call_type',
  instructions: 'What is the call about? collapse = a person collapsed, is unresponsive, or is not breathing.',
  choices: [{ value: 'collapse' }, { value: 'other_emergency' }, { value: 'not_emergency' }, { value: 'unclear' }],
};
const langQ = {
  type: 'choice', name: 'language', instructions: 'Which language is the caller speaking?',
  choices: ['en', 'hi', 'ta', 'te', 'kn', 'ml', 'bn', 'mr', 'other'].map((value) => ({ value })),
};
const session = {
  model: 'gpt-live-1.1',
  instructions: 'You are Naadi, an emergency line operator. One short sentence per reply. Delegate every description of what happened to the app, then wait and speak what it tells you.',
};
if (which !== 'triggers') session.delegation = { type: 'decisions', decisions: { model: 'gpt-6-luna', questions: [callQ, langQ] } };
if (which !== 'delegation') session.triggers = [{ type: 'decisions', event_type: 'session.input_transcript.delta', decisions: { questions: [callQ] } }];

const s = new Live(`decisions-${which}`, { logFile: `live-decisions-${which}.jsonl` });
let started;
try { started = await s.start(session); } catch (e) { console.log('START FAILED:', e.message.slice(0, 900)); writeOut(`live-decisions-${which}-error.json`, { error: e.message }); process.exit(0); }
console.log('started; resolved delegation:', JSON.stringify(started.delegation).slice(0, 300), 'triggers:', JSON.stringify(started.triggers ?? null).slice(0, 300));
await s.silence(500);
const sayAt = s.now();
await s.streamPcm(pcm(`${dir}/notbreathing-gpt-4o-mini-tts.pcm`), { tailMs: 600 });
await s.silence(7000);
const closed = await s.close();
const interesting = s.events.filter((r) => r.dir === 'in' && /^(decision\.|session\.delegation|error|info)/.test(r.ev.type));
for (const r of interesting) console.log(`+${r.t - sayAt}ms`, JSON.stringify(r.ev).slice(0, 700));
writeOut(`live-decisions-${which}-summary.json`, { resolved: { delegation: started.delegation, triggers: started.triggers }, inputTranscript: s.text('input'), outputTranscript: s.text('output'), decisionEvents: interesting.map((r) => ({ tMs: r.t - sayAt, ev: r.ev })), usage: closed.usage });
console.log('in :', s.text('input'));
console.log('out:', s.text('output'));
process.exit(0);
