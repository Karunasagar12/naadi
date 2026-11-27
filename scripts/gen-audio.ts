/**
 * Generates Naadi's voice packs: one short audio file per spoken line per language,
 * so the coach speaks in a natural voice even when the server has no keys.
 *
 *   npx tsx scripts/gen-audio.ts            # all languages, skip files that exist
 *   npx tsx scripts/gen-audio.ts ta hi      # only these languages
 *   npx tsx scripts/gen-audio.ts --force    # regenerate everything
 *
 * Reads SARVAM_API_KEY and ELEVENLABS_API_KEY from the environment or .env.
 * Indian languages use Sarvam bulbul:v3. English uses ElevenLabs when its key is set,
 * otherwise Sarvam. Output: apps/web/public/audio/<lang>/<LINE_ID>.mp3 and manifest.json.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { LANGS, LINE_IDS, isLang, line, type Lang, type LineId } from '../packages/core/src/index.ts';
import { speak } from '../apps/server/src/sarvam.ts';

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'apps/web/public/audio');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

async function toMp3(input: Buffer, inExt: string): Promise<Buffer> {
  const dir = path.join(tmpdir(), `naadi-audio-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const src = path.join(dir, `in.${inExt}`);
  const dst = path.join(dir, 'out.mp3');
  writeFileSync(src, input);
  // Mono, 24 kHz, 48 kbps: clear speech at about 6 KB per second. Trim leading silence.
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-af', 'silenceremove=start_periods=1:start_threshold=-50dB', '-ac', '1', '-ar', '24000', '-b:a', '48k', dst]);
  const out = readFileSync(dst);
  rmSync(dir, { recursive: true, force: true });
  return out;
}

let elevenVoice: string | null = null;
async function elevenVoiceId(key: string): Promise<string> {
  if (elevenVoice) return elevenVoice;
  if (process.env.ELEVENLABS_VOICE_ID) return (elevenVoice = process.env.ELEVENLABS_VOICE_ID);
  const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
  if (!res.ok) throw new Error(`elevenlabs voices: ${res.status}`);
  const { voices } = (await res.json()) as { voices: { voice_id: string; name: string; category?: string }[] };
  const wanted = process.env.ELEVENLABS_VOICE_NAME?.toLowerCase();
  const pick = (wanted && voices.find((v) => v.name.toLowerCase().includes(wanted))) || voices.find((v) => v.category === 'premade') || voices[0];
  if (!pick) throw new Error('elevenlabs: no voices on this account');
  console.log(`English voice: ElevenLabs "${pick.name}"`);
  return (elevenVoice = pick.voice_id);
}

async function eleven(key: string, text: string): Promise<Buffer> {
  const voice = await elevenVoiceId(key);
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.6, similarity_boost: 0.8 } }),
  });
  if (!res.ok) throw new Error(`elevenlabs tts: ${res.status} ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

async function render(lang: Lang, id: LineId): Promise<{ audio: Buffer; voice: string }> {
  const text = line(lang, id);
  const eKey = process.env.ELEVENLABS_API_KEY;
  if (lang === 'en' && eKey) return { audio: await toMp3(await eleven(eKey, text), 'mp3'), voice: 'elevenlabs' };
  const sKey = process.env.SARVAM_API_KEY;
  if (!sKey) throw new Error('SARVAM_API_KEY is not set');
  return { audio: await toMp3(await speak(sKey, text, lang), 'wav'), voice: 'sarvam bulbul:v3' };
}

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const picked = args.filter(isLang);
  const langs: Lang[] = picked.length ? picked : [...LANGS];

  const manifestFile = path.join(OUT, 'manifest.json');
  const prev = existsSync(manifestFile) ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as { langs: string[]; voices?: Record<string, string> }) : { langs: [] };
  const done = new Set(prev.langs);
  const voices: Record<string, string> = { ...(prev.voices ?? {}) };

  for (const lang of langs) {
    const dir = path.join(OUT, lang);
    mkdirSync(dir, { recursive: true });
    const todo = LINE_IDS.filter((id) => force || !existsSync(path.join(dir, `${id}.mp3`)));
    let failed = 0;
    // Three at a time keeps both APIs well inside their rate limits.
    for (let i = 0; i < todo.length; i += 3) {
      await Promise.all(
        todo.slice(i, i + 3).map(async (id) => {
          try {
            const { audio, voice } = await withRetry(() => render(lang, id));
            writeFileSync(path.join(dir, `${id}.mp3`), audio);
            voices[lang] = voice;
          } catch (err) {
            failed++;
            console.error(`  ${lang}/${id}: ${(err as Error).message}`);
          }
        }),
      );
    }
    const complete = LINE_IDS.every((id) => existsSync(path.join(dir, `${id}.mp3`)));
    if (complete) done.add(lang);
    else done.delete(lang);
    console.log(`${lang}: ${todo.length - failed} made, ${failed} failed${complete ? ', complete' : ', incomplete (not listed in manifest)'}`);
  }

  // Only complete languages are listed, so the app never mixes a recorded voice with the phone's voice.
  writeFileSync(manifestFile, JSON.stringify({ langs: LANGS.filter((l) => done.has(l)), ext: 'mp3', voices }, null, 2) + '\n');
  console.log(`manifest: ${[...done].join(', ') || 'none'}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
