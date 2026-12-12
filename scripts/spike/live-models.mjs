// Spike item 3a: which backend models does Responses delegation accept? Start a session per model, record started/error, close.
// Run: node --env-file=<env> scripts/spike/live-models.mjs
import { Live } from './live.mjs';
import { writeOut, redact } from './lib.mjs';

const tool = {
  type: 'function', name: 'start_compressions', description: 'Start chest compressions.',
  parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'], additionalProperties: false },
};
const results = [];
for (const model of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.3-astra', 'gpt-5.6-luna', 'gpt-6.1-terra', 'not-a-model']) {
  const s = new Live(model);
  try {
    const sess = await s.start({
      model: 'gpt-live-1.1', instructions: 'Be brief.',
      delegation: { type: 'responses', responses: { model, instructions: 'Backend prompt.', tools: [tool], tool_choice: 'auto' } },
    });
    results.push({ model, accepted: true, resolvedDelegation: sess.delegation });
    await s.close();
  } catch (e) {
    results.push({ model, accepted: false, error: redact(e.message).slice(0, 400) });
    try { s.ws.close(); } catch {}
  }
  console.log(JSON.stringify(results.at(-1)));
}
writeOut('live-models.json', results);
process.exit(0);
