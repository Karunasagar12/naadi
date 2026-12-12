// node --env-file=<private env file> scripts/rehearsal/tts-lines.mjs <ttsParentDir> <lang> <key> ...
// Makes (or reuses) tts/<lang>-<key>.pcm for lines in scenarios.mjs LINES, for run2.mjs. Audio is never committed.
import fs from 'node:fs';
import path from 'node:path';
import { KEY, redact } from './lib.mjs';
import { LINES } from './scenarios.mjs';

const [dir, lang, ...keys] = process.argv.slice(2);
if (!KEY || !dir || !lang) { console.error('usage: tts-lines.mjs <dir> <lang> <key>... (run with --env-file)'); process.exit(1); }
fs.mkdirSync(path.join(dir, 'tts'), { recursive: true });
for (const k of keys) {
  const file = path.join(dir, 'tts', `${lang}-${k}.pcm`);
  if (fs.existsSync(file)) continue;
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: LINES[lang][k], response_format: 'pcm' }),
  });
  if (!res.ok) throw new Error(`tts ${res.status} ${redact(await res.text()).slice(0, 200)}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  console.log('made', file.split('/').pop());
}
