// Spike item 3: Live + function tools through Responses delegation (the backend model calls our tools; we execute and return).
// Run: node --env-file=<env> scripts/spike/live-tools.mjs <fixture dir> [backend model] [mode: accept|refuse]
//   delay (optional, ms): wait this long after the first tool call before returning results.
//   accept: return {"ok":true} for start_compressions; refuse: return an error result ("refused: ...").
import { Live, pcm, sleep } from './live.mjs';
import { writeOut } from './lib.mjs';

const [dir, model = 'gpt-6-luna', mode = 'accept', delayArg = '0'] = process.argv.slice(2);
const delayMs = Number(delayArg); // hold the tool result back to see whether the voice keeps talking while a tool is pending
const fn = (name, description, properties = {}, required = []) => ({
  type: 'function', name, description,
  parameters: { type: 'object', properties, required, additionalProperties: false },
});
const tools = [
  fn('start_compressions', 'Start the chest-compression count. Call as soon as the person is unresponsive and not breathing normally.', { reason: { type: 'string' } }, ['reason']),
  fn('ask_stop_confirmation', 'Ask the caller to confirm breathing or that the crew has arrived. Compressions continue.', { kind: { type: 'string', enum: ['breathing', 'crew'] } }, ['kind']),
  fn('stop_cpr', 'Stop compressions. Only after a confirmation was asked and clearly answered.', { reason: { type: 'string' } }, ['reason']),
  fn('record', 'Write a fact the caller stated to the case file.', { fact: { type: 'string' } }, ['fact']),
  fn('show_step', 'Show a coaching step on screen.', { step: { type: 'string', enum: ['check', 'hands', 'push', 'recovery'] } }, ['step']),
];
const s = new Live(`tools-${model}-${mode}`, { logFile: `live-tools-${model}-${mode}${delayMs ? '-delay' + delayMs : ''}.jsonl` });
const session = await s.start({
  model: 'gpt-live-1.1',
  instructions: 'You are Naadi, a calm emergency CPR coach on a phone call. Keep every reply to one short sentence. When the caller describes a collapse, ask the backend to act right away, then keep talking to them.',
  delegation: {
    type: 'responses',
    responses: {
      model,
      instructions: 'You are the backend brain of a CPR coach. If the caller says someone collapsed and is not breathing, call start_compressions immediately, then record what the caller said. Never call stop_cpr unless a confirmation was asked and clearly answered.',
      tools, tool_choice: 'auto', parallel_tool_calls: true,
    },
  },
});
console.log('started; delegation model =', session.delegation?.responses?.model);
await s.silence(500);
const sayAt = s.now();
await s.streamPcm(pcm(`${dir}/notbreathing-gpt-4o-mini-tts.pcm`), { tailMs: 400 });

const calls = new Map(); // call_id -> item
let resultsSent = false;
let firstCallWall = 0;
const t = Date.now();
while (Date.now() - t < 25000 + delayMs) {
  // collect function calls from nested response.output_item.done envelopes
  for (const r of s.events) {
    const e = r.ev;
    if (r.dir === 'in' && e.type === 'response.event' && e.event?.type === 'response.output_item.done' && e.event.item?.type === 'function_call' && !calls.has(e.event.item.call_id)) {
      calls.set(e.event.item.call_id, { item: e.event.item, delegation_id: e.delegation_id, seenAt: r.t });
      console.log(`tool call at +${r.t - sayAt}ms:`, e.event.item.name, e.event.item.arguments);
    }
  }
  const done = s.events.some((r) => r.dir === 'in' && r.ev.type === 'response.event' && r.ev.event?.type === 'response.completed');
  if (calls.size && !firstCallWall) firstCallWall = Date.now();
  if (done && calls.size && !resultsSent && Date.now() - firstCallWall >= delayMs) {
    resultsSent = true;
    for (const [call_id, c] of calls) {
      const output = mode === 'refuse' && c.item.name === 'start_compressions' ? JSON.stringify({ ok: false, error: 'refused: demo refusal from the app gate' }) : JSON.stringify({ ok: true });
      s.send({ type: 'response.item.create', item: { type: 'function_call_output', call_id, output } });
    }
    s.send({ type: 'response.create' });
    console.log('results sent, response.create sent at', s.now() - sayAt);
  }
  if (resultsSent && Date.now() - t > 18000 + delayMs) break;
  await s.silence(300);
}
await s.silence(3000);
const closed = await s.close();
const summary = [...s.types()].map(([k, v]) => ({ type: k, count: v.n, firstAtMs: v.first.t, example: JSON.stringify(v.first.ev).slice(0, 400) }));
writeOut(`live-tools-${model}-${mode}${delayMs ? '-delay' + delayMs : ''}-summary.json`, { model, mode, calls: [...calls.values()], inputTranscript: s.text('input'), outputTranscript: s.text('output'), closed: { reason: closed.reason, usage: closed.usage }, summary });
console.log('in :', s.text('input'));
console.log('out:', s.text('output'));
console.log('usage:', JSON.stringify(closed.usage), closed.error ?? '');
console.table(summary.map((x) => ({ type: x.type, n: x.count, firstMs: x.firstAtMs })));
process.exit(0);
