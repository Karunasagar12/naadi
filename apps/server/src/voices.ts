import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LANGS, LINE_IDS, line, type Lang, type LineId } from '@naadi/core';
import { speak } from './sarvam.js';

export interface VoiceAudio {
  bytes: Buffer;
  type: 'audio/wav' | 'audio/mpeg';
  /** Spoken by a stand-in engine (Sarvam for English): served, but not kept, so the real voice is tried again. */
  standIn?: boolean;
}

export type Synth = (lang: Lang, text: string) => Promise<VoiceAudio>;

let elevenVoice: string | null = null;

/** ElevenLabs voice: ELEVENLABS_VOICE_ID if set, else a voice the account offers (by name, else the first premade). */
export async function elevenVoiceId(key: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (elevenVoice) return elevenVoice;
  if (env.ELEVENLABS_VOICE_ID) return (elevenVoice = env.ELEVENLABS_VOICE_ID);
  const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`elevenlabs voices: ${res.status}`);
  const { voices } = (await res.json()) as { voices: { voice_id: string; name: string; category?: string }[] };
  const wanted = env.ELEVENLABS_VOICE_NAME?.toLowerCase();
  const pick = (wanted && voices.find((v) => v.name.toLowerCase().includes(wanted))) || voices.find((v) => v.category === 'premade') || voices[0];
  if (!pick) throw new Error('elevenlabs: no voices on this account');
  return (elevenVoice = pick.voice_id);
}

export async function elevenSpeak(key: string, text: string): Promise<Buffer> {
  const voice = await elevenVoiceId(key);
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.6, similarity_boost: 0.8 } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`elevenlabs tts: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** English through ElevenLabs when its key is set, everything else (and English as a fallback) through Sarvam. */
export function defaultSynth(sarvamKey: string | null, elevenKey: string | null): Synth | null {
  if (!sarvamKey && !elevenKey) return null;
  return async (lang, text) => {
    if (lang === 'en' && elevenKey) {
      try {
        return { bytes: await elevenSpeak(elevenKey, text), type: 'audio/mpeg' };
      } catch (err) {
        if (!sarvamKey) throw err;
        return { bytes: await speak(sarvamKey, text, lang), type: 'audio/wav', standIn: true };
      }
    }
    if (!sarvamKey) throw new Error('no voice for this language');
    return { bytes: await speak(sarvamKey, text, lang), type: 'audio/wav' };
  };
}

/**
 * The coach's fixed lines, spoken once by the server's voices and kept on disk,
 * so every phone after the first hears them instantly and no key ever leaves the server.
 */
export class VoiceCache {
  private mem = new Map<string, { audio: VoiceAudio; until: number }>();
  private inflight = new Map<string, Promise<VoiceAudio>>();
  private failedUntil = new Map<string, number>();
  private running = 0;
  private waiting: (() => void)[] = [];
  private readonly dir: string;

  constructor(
    dataDir: string,
    private readonly synth: Synth,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = path.join(dataDir, 'voice');
  }

  /** The file name carries a hash of the words and the English voice, so editing a line never serves old audio. */
  private file(lang: Lang, id: LineId, type: VoiceAudio['type']) {
    const tag = createHash('sha1')
      .update(`${line(lang, id)}|${lang === 'en' ? (process.env.ELEVENLABS_VOICE_ID ?? '') : ''}`)
      .digest('hex')
      .slice(0, 8);
    return path.join(this.dir, lang, `${id}.${tag}.${type === 'audio/mpeg' ? 'mp3' : 'wav'}`);
  }

  private fromDisk(lang: Lang, id: LineId): VoiceAudio | null {
    for (const type of ['audio/mpeg', 'audio/wav'] as const) {
      const f = this.file(lang, id, type);
      if (existsSync(f)) return { bytes: readFileSync(f), type };
    }
    return null;
  }

  /** At most two calls to the voice services at a time, warm-up and phones together, so a new language can't trip their rate limits. */
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.running >= 2) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  get(lang: Lang, id: LineId): Promise<VoiceAudio> {
    const key = `${lang}/${id}`;
    const t = this.now();
    const held = this.mem.get(key);
    if (held && held.until > t) return Promise.resolve(held.audio);
    const disk = this.fromDisk(lang, id);
    if (disk) {
      this.mem.set(key, { audio: disk, until: Infinity });
      return Promise.resolve(disk);
    }
    // A line that just failed fails fast for a minute, instead of calling the service on every request.
    if ((this.failedUntil.get(key) ?? 0) > t) return Promise.reject(new Error('voice recently failed'));
    let p = this.inflight.get(key);
    if (!p) {
      p = this.slot(() => this.synth(lang, line(lang, id)))
        .then((audio) => {
          if (audio.standIn) {
            this.mem.set(key, { audio, until: this.now() + 10 * 60_000 });
            return audio;
          }
          this.mem.set(key, { audio, until: Infinity });
          try {
            mkdirSync(path.join(this.dir, lang), { recursive: true });
            writeFileSync(this.file(lang, id, audio.type), audio.bytes);
          } catch {
            /* memory copy still serves */
          }
          return audio;
        })
        .catch((err: unknown) => {
          this.failedUntil.set(key, this.now() + 60_000);
          throw err;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  /** Lines held per language and engine, for the health check: "en": { mp3: 20 } means ElevenLabs spoke English. */
  stats(): Record<string, { mp3: number; wav: number }> {
    const out: Record<string, { mp3: number; wav: number }> = {};
    for (const [key, { audio }] of this.mem) {
      const lang = key.split('/')[0]!;
      const row = (out[lang] ??= { mp3: 0, wav: 0 });
      row[audio.type === 'audio/mpeg' ? 'mp3' : 'wav']++;
    }
    return out;
  }

  /** Speak every line ahead of time, a couple at a time, starting with the hero languages. */
  async warm(langs: readonly Lang[] = ['hi', 'en', 'ta', 'te', ...LANGS.filter((l) => !['hi', 'en', 'ta', 'te'].includes(l))], signal?: AbortSignal) {
    const jobs = langs.flatMap((lang) => LINE_IDS.map((id) => [lang, id] as const));
    let failed = 0;
    for (let i = 0; i < jobs.length; i += 2) {
      if (signal?.aborted) return failed;
      const res = await Promise.allSettled(jobs.slice(i, i + 2).map(([l, id]) => this.get(l, id)));
      failed += res.filter((r) => r.status === 'rejected').length;
    }
    return failed;
  }
}
