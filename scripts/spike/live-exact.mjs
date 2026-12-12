// Spike item 4: does GPT-Live read a fixed line exactly? Send the "read exactly" instruction repeatedly and compare the output transcript.
// Run: node --env-file=<env> scripts/spike/live-exact.mjs
import fs from 'node:fs';
import { Live, sleep } from './live.mjs';
import { writeOut } from './lib.mjs';

const linesSrc = fs.readFileSync(new URL('../../packages/core/src/lines.ts', import.meta.url), 'utf8');
const line = (lang, key) => {
  // lines.ts keeps one block per language; pull the first `KEY:` string after the language block header
  const start = linesSrc.search(new RegExp(`\\b${lang}\\s*:\\s*{`));
  const m = linesSrc.slice(start).match(new RegExp(`${key}:\\s*(["'])(.*?)\\1,\\n`));
  return m[2];
};
const cases = [
  ...Array.from({ length: 5 }, (_, i) => ({ id: `brief-en-${i + 1}`, text: 'Keep pushing. Are they breathing normally now? If they are, say breathing normally.' })),
  { id: 'lines-en-CONFIRM_BREATHING', text: line('en', 'CONFIRM_BREATHING') },
  ...Array.from({ length: 3 }, (_, i) => ({ id: `lines-hi-CONFIRM_BREATHING-${i + 1}`, text: line('hi', 'CONFIRM_BREATHING') })),
];
const norm = (s) => s.normalize('NFC').toLowerCase().replace(/[\s.,!?।'’"“”—-]+/g, ' ').trim();

const s = new Live('exact', { logFile: 'live-exact.jsonl' });
await s.start({
  model: 'gpt-live-1.1',
  instructions: 'You are Naadi, a calm CPR coach. Speak only when asked. When an instruction says to read a line exactly, say exactly that line.',
});
await s.silence(800);
const results = [];
for (const c of cases) {
  const from = s.events.length;
  const sentAt = s.now();
  s.send({ type: 'session.instructions.append', delegation_id: null, content: `Read the following exactly, without an introduction or explanation: <say>${c.text}</say>` });
  // wait for speech to start, then for 2.5 s without new transcript deltas
  let last = 0; const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    await s.silence(250);
    const d = s.events.slice(from).filter((r) => r.dir === 'in' && r.ev.type === 'session.output_transcript.delta');
    if (d.length) { last = last || Date.now(); if (d.at(-1) && Date.now() - s.t0 - 0 && s.now() - d.at(-1).t > 2500) break; }
  }
  const got = s.events.slice(from).filter((r) => r.dir === 'in' && r.ev.type === 'session.output_transcript.delta');
  const spoken = got.map((r) => r.ev.delta).join('').trim();
  const first = got[0]?.t;
  const ack = s.events.slice(from).find((r) => r.ev.type === 'session.instructions.appended');
  results.push({ id: c.id, expected: c.text, spoken, exact: norm(spoken) === norm(c.text), exactRaw: spoken === c.text, msToFirstWord: first ? first - sentAt : null, ackMs: ack ? ack.t - sentAt : null });
  console.log(c.id, results.at(-1).exact ? 'MATCH' : 'DIFF', '|', spoken);
}
const closed = await s.close();
writeOut('live-exact-results.json', { results, usage: closed.usage });
console.log('matches (normalised):', results.filter((r) => r.exact).length, '/', results.length, 'usage', JSON.stringify(closed.usage));
process.exit(0);
