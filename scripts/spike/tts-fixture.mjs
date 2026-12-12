// Make synthetic "caller" audio (24 kHz mono PCM16) with OpenAI TTS so a Live session gets real speech to hear.
// Output goes to the scratch dir given as argv[2] (audio is not committed).
import fs from 'node:fs';
import { KEY, redact } from './lib.mjs';

export async function tts(text, file, { model = 'gpt-4o-mini-tts', voice = 'alloy' } = {}) {
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, voice, input: text, response_format: 'pcm' }),
  });
  if (!res.ok) throw new Error(`tts ${model} ${res.status} ${redact(await res.text()).slice(0, 300)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(file, buf);
  return buf.length;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  const lines = { collapsed: 'Help! My father collapsed and he is not breathing!', ok: 'Okay.', notbreathing: 'He collapsed and he is not breathing.', stop: 'Stop! Wait, stop talking!' };
  for (const [name, text] of Object.entries(lines)) {
    for (const m of ['gpt-4o-mini-tts', 'tts-1']) {
      try { console.log(m, name, await tts(text, `${dir}/${name}-${m}.pcm`, { model: m })); } catch (e) { console.log(String(e.message)); }
    }
  }
}
