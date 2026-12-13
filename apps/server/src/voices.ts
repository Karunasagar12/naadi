import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

/**
 * A native ElevenLabs voice per language (library voices, picked 28 Nov), each overridable
 * with ELEVENLABS_VOICE_<LANG>, e.g. ELEVENLABS_VOICE_TA. ELEVENLABS_VOICE_ID still sets English.
 */
export const ELEVEN_VOICES: Record<Lang, string> = {
  hi: 'diwmCoikrXSjiTKbIHz9', // Devi: patient, measured Hindi
  en: 'ftDdhfYtmfGP0tFlBYA1', // Alisha: calm Indian English
  ta: 'GP07Alo8m1gL0xTZ6r1u', // Nila: native Tamil, tested 28 Nov
  te: 'ZkL966HM29VOwbN1zdOB', // Madhavi: native Telugu, tested 28 Nov
  kn: '2SDH0owxS12R2YMgMNoG', // Asiri: clear Kannada
  ml: 'OPggdAvz9vtogYnK5Ge4', // Samitha: soft, clear Malayalam
  bn: 'nUarI71Lei0IFt1ybDm1', // Swati S: warm Bengali
  mr: 'aZaMD7e0iu6aJpSocGIY', // Kalyani: warm Marathi
};

export function elevenVoiceFor(lang: Lang, env: NodeJS.ProcessEnv = process.env): string {
  const own = env[`ELEVENLABS_VOICE_${lang.toUpperCase()}`]?.trim();
  if (own) return own;
  if (lang === 'en' && env.ELEVENLABS_VOICE_ID?.trim()) return env.ELEVENLABS_VOICE_ID.trim();
  return ELEVEN_VOICES[lang];
}

export function elevenModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.ELEVENLABS_TTS_MODEL?.trim() || 'eleven_v4';
}

/** The last refusal from ElevenLabs per call (status code and time only), for the health check. */
export const elevenErrors: Record<string, { status: number; at: string }> = {};

export async function elevenSpeak(key: string, lang: Lang, text: string): Promise<Buffer> {
  const voice = elevenVoiceFor(lang);
  const where = `tts/${lang}`;
  let res: Response;
  try {
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: elevenModel(), voice_settings: { stability: 0.6, similarity_boost: 0.8 } }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    elevenErrors[where] = { status: 0, at: new Date().toISOString() };
    throw err;
  }
  if (!res.ok) {
    elevenErrors[where] = { status: res.status, at: new Date().toISOString() };
    throw new Error(`elevenlabs tts ${lang}: ${res.status}`);
  }
  delete elevenErrors[where];
  return Buffer.from(await res.arrayBuffer());
}

/**
 * The Live voice's name. GPT-Live speaks in `marin` by default, and OpenAI's speech API accepts the same name (checked against the
 * API: its error for an unknown voice lists marin among the supported ones). The web coach's recorded lines are spoken with this voice
 * too, so clips and live speech are one person. It is set explicitly on the Live session so the two cannot drift apart.
 */
export const LIVE_VOICE = 'marin';
export const OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';
const OPENAI_STYLE: Record<'en' | 'hi', string> = {
  en: 'Calm, steady, warm and unhurried: a person at an emergency desk helping a frightened caller. Short sentences, natural pace.',
  hi: 'Speak natural Hindi. Calm, steady, warm and unhurried: a person helping a frightened caller. Short sentences, natural pace.',
};

export async function openaiSpeak(key: string, lang: 'en' | 'hi', text: string): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: OPENAI_TTS_MODEL, voice: LIVE_VOICE, input: text, instructions: OPENAI_STYLE[lang], response_format: 'mp3' }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error(`openai tts ${lang} failed`);
  }
  if (!res.ok) throw new Error(`openai tts ${lang}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** English and Hindi only (the web coach's two Live languages); never the key in an error. */
export function openaiSynth(key: string): Synth {
  return async (lang, text) => {
    if (lang !== 'en' && lang !== 'hi') throw new Error('openai voice is English and Hindi only');
    return { bytes: await openaiSpeak(key, lang, text), type: 'audio/mpeg' };
  };
}

/** Every language through ElevenLabs when its key is set; Sarvam only as a stand-in, or when it is the only key. */
export function defaultSynth(sarvamKey: string | null, elevenKey: string | null): Synth | null {
  if (!sarvamKey && !elevenKey) return null;
  return async (lang, text) => {
    if (elevenKey) {
      try {
        return { bytes: await elevenSpeak(elevenKey, lang, text), type: 'audio/mpeg' };
      } catch (err) {
        if (!sarvamKey) throw err;
        return { bytes: await speak(sarvamKey, text, lang), type: 'audio/wav', standIn: true };
      }
    }
    return { bytes: await speak(sarvamKey!, text, lang), type: 'audio/wav' };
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
    /** A second cache beside the first: another folder, and a tag that keeps its files apart from the ElevenLabs ones. */
    private readonly engine: { subdir: string; tag: string } = { subdir: 'voice', tag: '' },
  ) {
    this.dir = path.join(dataDir, engine.subdir);
  }

  /** The file name carries a hash of the words, voice and model, so editing a line or changing a voice never serves old audio. */
  private file(lang: Lang, id: LineId, type: VoiceAudio['type']) {
    const tag = createHash('sha1')
      .update(`${line(lang, id)}|${this.engine.tag ? this.engine.tag : type === 'audio/mpeg' ? `${elevenVoiceFor(lang)}|${elevenModel()}` : 'sarvam'}`)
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

  /** Lines saved on disk per language, which is what survives a restart when the data folder is a volume. */
  diskStats(): Record<string, number> {
    const out: Record<string, number> = {};
    try {
      for (const lang of readdirSync(this.dir)) out[lang] = readdirSync(path.join(this.dir, lang)).filter((f) => f.endsWith('.mp3') || f.endsWith('.wav')).length;
    } catch {
      /* no voice folder yet */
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
