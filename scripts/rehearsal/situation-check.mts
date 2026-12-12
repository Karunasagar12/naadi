// node --env-file=<private env file> --import tsx scripts/rehearsal/situation-check.mts "<caller text>" ...
// One Decisions call per text with the server's own "situation" question, to see what it answers. The key is never printed.
import { realOpenAI } from '../../apps/server/src/agent/openai.js';
import { situationQuestion } from '../../apps/server/src/agent/prompts.js';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY missing: run with node --env-file=<private env file>');
const ai = realOpenAI(key);
for (const text of process.argv.slice(2)) {
  const res = await ai.decide([{ role: 'user', content: text }], [situationQuestion()]);
  console.log(JSON.stringify({ text, answers: res }));
}
