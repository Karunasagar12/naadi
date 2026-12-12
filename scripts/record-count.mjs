#!/usr/bin/env node
/**
 * Records the eight count clips (en and hi, "one".."four") once, with the same ElevenLabs voice and model the
 * server uses for each language, into apps/web/public/coach2/count/<lang>-<n>.mp3.
 *
 * Run:  node --env-file=/path/to/.env scripts/record-count.mjs
 * Skips every file that already exists, so it never spends credit twice. The key is read from
 * ELEVENLABS_API_KEY and is never printed. Spends about 25 characters per run in total.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'apps/web/public/coach2/count');

const WORDS = {
  en: ['one', 'two', 'three', 'four'],
  hi: ['एक', 'दो', 'तीन', 'चार'],
};

// Same voice ids and model as apps/server/src/voices.ts (read from the file, never retyped here).
const src = readFileSync(path.join(root, 'apps/server/src/voices.ts'), 'utf8');
const voiceOf = (lang) => {
  const m = src.match(new RegExp(`^\\s+${lang}: '([A-Za-z0-9]+)'`, 'm'));
  if (!m) throw new Error(`no voice id for ${lang} in voices.ts`);
  return m[1];
};
const model = process.env.ELEVENLABS_TTS_MODEL?.trim() || src.match(/\|\| '(eleven_[a-z0-9_]+)'/)?.[1];
if (!model) throw new Error('no model found in voices.ts');

const key = process.env.ELEVENLABS_API_KEY?.trim();
mkdirSync(out, { recursive: true });
let spent = 0;
for (const lang of Object.keys(WORDS)) {
  for (const [i, text] of WORDS[lang].entries()) {
    const file = path.join(out, `${lang}-${i + 1}.mp3`);
    if (existsSync(file)) {
      console.log(`skip ${lang}-${i + 1} (exists)`);
      continue;
    }
    if (!key) throw new Error('ELEVENLABS_API_KEY is not set (run with node --env-file=...)');
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceOf(lang)}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.6, similarity_boost: 0.8 } }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`elevenlabs ${lang}-${i + 1}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(file, bytes);
    spent += [...text].length;
    console.log(`wrote ${lang}-${i + 1}.mp3 (${bytes.length} bytes, ${[...text].length} characters)`);
  }
}
console.log(`characters spent this run: ${spent}`);
