// node --env-file=<private env file> --import tsx scripts/rehearsal/reply-check.mts <lang> <breathing|crew|q:question text> "<caller reply>" ...
// One Decisions call per reply with the server's own reply question and the agent coach's short stop question as the
// assistant turn, to see what it answers (verdict and confidence). The key is never printed.
import { line } from '@naadi/core';
import { realOpenAI } from '../../apps/server/src/agent/openai.js';
import { replyQuestion } from '../../apps/server/src/agent/prompts.js';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY missing: run with node --env-file=<private env file>');
const [lang, kind, ...texts] = process.argv.slice(2);
const ai = realOpenAI(key);
const asked = kind!.startsWith('q:') ? kind!.slice(2) : line(lang as 'en' | 'hi', kind === 'crew' ? 'ASK_STOP_CREW' : 'ASK_STOP_BREATHING');
for (const text of texts) {
  const res = await ai.decide([{ role: 'assistant', content: asked }, { role: 'user', content: text }], [replyQuestion()]);
  console.log(JSON.stringify({ asked, text, answers: res }));
}
