import { LANG_META, type Lang } from '@naadi/core';

const BASE = 'https://api.sarvam.ai';

export class SarvamError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/** The last refusal from Sarvam per endpoint (status code and time only), for the health check. */
export const sarvamErrors: Record<string, { status: number; at: string }> = {};

async function post<T>(key: string, path: string, body: unknown, timeoutMs = 8000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    sarvamErrors[path] = { status: 0, at: new Date().toISOString() };
    throw err;
  }
  if (!res.ok) {
    sarvamErrors[path] = { status: res.status, at: new Date().toISOString() };
    throw new SarvamError(`sarvam ${path} ${res.status}`, res.status);
  }
  delete sarvamErrors[path];
  return (await res.json()) as T;
}

/** Translate a family member's words to English for the 108 console. */
export async function translateToEnglish(key: string, text: string, from: Lang | null): Promise<string> {
  const out = await post<{ translated_text?: string }>(key, '/translate', {
    input: text.slice(0, 900),
    source_language_code: from ? LANG_META[from].bcp47 : 'auto',
    target_language_code: 'en-IN',
    model: 'mayura:v1',
    mode: 'formal',
  });
  return (out.translated_text ?? '').trim();
}

export interface TtsOptions {
  speaker?: string;
  pace?: number;
  model?: string;
}

/** Text to speech (bulbul). Returns WAV bytes. */
export async function speak(key: string, text: string, lang: Lang, opts: TtsOptions = {}): Promise<Buffer> {
  const out = await post<{ audios?: string[] }>(
    key,
    '/text-to-speech',
    {
      text: text.slice(0, 2400),
      target_language_code: LANG_META[lang].bcp47,
      model: opts.model ?? 'bulbul:v3',
      speaker: opts.speaker ?? 'priya',
      pace: opts.pace ?? 1.0,
    },
    15000,
  );
  const b64 = out.audios?.[0];
  if (!b64) throw new SarvamError('sarvam tts returned no audio', 502);
  return Buffer.from(b64, 'base64');
}

/** Query string for the streaming speech-to-text socket. */
export function sttParams(lang: Lang | null, keyterms: string[]): URLSearchParams {
  const p = new URLSearchParams({
    model: 'saaras:v4',
    language_code: lang ? LANG_META[lang].bcp47 : 'auto',
    mode: 'codemix',
    endpointing: 'vad',
    encoding: 'linear16',
    sample_rate: '16000',
  });
  if (keyterms.length) p.set('keyterms', JSON.stringify(keyterms.slice(0, 50)));
  return p;
}

export interface SttMessage {
  kind: 'partial' | 'final' | 'speech_start' | 'speech_end' | 'error' | 'other';
  text?: string;
  bcp47?: string | null;
  confidence?: number | null;
  error?: string;
}

/**
 * Sarvam's streaming messages, read tolerantly: field names have moved between versions,
 * so we accept the documented shape and the older `data`-wrapped one.
 */
export function parseSttMessage(raw: string): SttMessage {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return { kind: 'other' };
  }
  const data = (m.data && typeof m.data === 'object' ? m.data : {}) as Record<string, unknown>;
  const ev = String(m.event ?? m.type ?? '');
  const text = String(m.text ?? m.transcript ?? data.transcript ?? data.text ?? '').trim();
  const lang = (m.language ?? m.language_code ?? data.language_code ?? data.language ?? null) as string | null;
  const conf = (m.language_confidence ?? data.language_probability ?? null) as number | null;
  if (ev === 'transcript.final' || (ev === 'data' && text)) return { kind: 'final', text, bcp47: lang, confidence: conf };
  if (ev === 'transcript.partial') return { kind: 'partial', text, bcp47: lang, confidence: conf };
  if (ev === 'vad.speech_start' || (ev === 'events' && data.signal_type === 'START_SPEECH')) return { kind: 'speech_start' };
  if (ev === 'vad.speech_end' || (ev === 'events' && data.signal_type === 'END_SPEECH')) return { kind: 'speech_end' };
  if (ev === 'error') return { kind: 'error', error: String(m.message ?? data.message ?? m.code ?? 'error') };
  return { kind: 'other' };
}
