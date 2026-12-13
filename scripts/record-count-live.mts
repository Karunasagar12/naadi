// node --env-file=<private env file> --import tsx scripts/record-count-live.mts
// Re-records the eight count clips (English and Hindi, one to four) in the Live voice (marin, gpt-4o-mini-tts), once, into
// apps/web/public/coach2/count/<lang>-<n>.mp3. The key is read from the environment and never printed.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { openaiSpeak } from '../apps/server/src/voices.js';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY missing: run with node --env-file=<private env file>');
const WORDS = { en: ['one', 'two', 'three', 'four'], hi: ['एक', 'दो', 'तीन', 'चार'] } as const;
const out = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../apps/web/public/coach2/count');
for (const lang of ['en', 'hi'] as const) {
  for (let i = 0; i < 4; i++) {
    const bytes = await openaiSpeak(key, lang, WORDS[lang][i]!);
    writeFileSync(path.join(out, `${lang}-${i + 1}.mp3`), bytes);
    console.log('wrote', `${lang}-${i + 1}.mp3`, bytes.length);
  }
}
