// node --env-file=<private env file> scripts/rehearsal/make-audio.mjs <scratchDir>
// Makes one 16-bit mono 48 kHz WAV per scenario and language: the caller's lines (OpenAI text-to-speech, cached
// in <scratchDir>/tts) placed at their times, then 60 s of silence. Audio is never committed.
import fs from 'node:fs';
import path from 'node:path';
import { KEY, redact, wav } from './lib.mjs';
import { LINES, SCENARIOS } from './scenarios.mjs';

if (!KEY) { console.error('OPENAI_API_KEY missing: run with node --env-file=<private env file>'); process.exit(1); }
const dir = process.argv[2];
if (!dir) { console.error('usage: make-audio.mjs <scratchDir>'); process.exit(1); }
fs.mkdirSync(path.join(dir, 'tts'), { recursive: true });

async function tts(text, file) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm' }),
  });
  if (!res.ok) throw new Error(`tts ${res.status} ${redact(await res.text()).slice(0, 200)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(file, buf);
  return buf;
}
/** 24 kHz PCM16 -> 48 kHz by linear interpolation. */
function up2(buf) {
  const a = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
  const o = new Int16Array(a.length * 2);
  for (let i = 0; i < a.length; i++) { const n = i + 1 < a.length ? a[i + 1] : a[i]; o[2 * i] = a[i]; o[2 * i + 1] = (a[i] + n) >> 1; }
  return o;
}
const meta = {};
for (const [name, sc] of Object.entries(SCENARIOS)) {
  for (const lang of sc.langs) {
    const clips = [];
    for (const [key, at] of sc.lines) {
      const buf = await tts(LINES[lang][key], path.join(dir, 'tts', `${lang}-${key}.pcm`));
      clips.push({ key, at, pcm: up2(buf) });
    }
    const end = Math.max(...clips.map((c) => c.at + c.pcm.length / 48000)) + 60;
    const out = new Int16Array(Math.ceil(end * 48000));
    let prevEnd = 0; const info = [];
    for (const c of clips) {
      if (c.at < prevEnd) console.warn(`WARN ${name}/${lang}: "${c.key}" at ${c.at}s overlaps the previous line (ends ${prevEnd.toFixed(1)}s)`);
      out.set(c.pcm, Math.round(c.at * 48000));
      prevEnd = c.at + c.pcm.length / 48000;
      info.push({ key: c.key, startS: c.at, endS: +prevEnd.toFixed(2) });
    }
    fs.writeFileSync(path.join(dir, `${name}.${lang}.wav`), wav(out, 48000));
    meta[`${name}.${lang}`] = info;
  }
}
fs.writeFileSync(path.join(dir, 'audio-meta.json'), JSON.stringify(meta, null, 2));
console.log(JSON.stringify(meta, null, 1));
