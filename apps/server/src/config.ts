import { randomBytes } from 'node:crypto';
import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  webDir: string | null;
  consolePin: string;
  /** Signs console cookies. Random per start unless set, so a restart logs the console out. */
  cookieSecret: string;
  sarvamKey: string | null;
  /** Override for tests; defaults to Sarvam's streaming endpoint. */
  sttUrl: string;
  elevenKey: string | null;
  /** Override for tests; defaults to ElevenLabs Scribe realtime. */
  elevenSttUrl: string;
  /** Who listens: ElevenLabs when its key is set (unless STT_PROVIDER=sarvam), else Sarvam, else nobody. */
  sttProvider: 'elevenlabs' | 'sarvam' | null;
  publicUrl: string | null;
  retentionMs: number;
  secureCookies: boolean;
  /** How long one simulated minute of the rescue network lasts, in ms. */
  netMinuteMs: number;
}

export const DEMO_PIN = '108108';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
  const publicUrl = blank(env.PUBLIC_URL);
  const sarvamKey = blank(env.SARVAM_API_KEY);
  const elevenKey = blank(env.ELEVENLABS_API_KEY);
  const wantSarvam = env.STT_PROVIDER?.trim() === 'sarvam';
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    webDir: env.WEB_DIR === '' ? null : path.resolve(env.WEB_DIR ?? './apps/web/dist'),
    consolePin: blank(env.CONSOLE_PIN) ?? DEMO_PIN,
    cookieSecret: blank(env.COOKIE_SECRET) ?? randomBytes(32).toString('hex'),
    sarvamKey,
    sttUrl: blank(env.SARVAM_STT_URL) ?? 'wss://api.sarvam.ai/speech-to-text-realtime/ws',
    elevenKey,
    elevenSttUrl: blank(env.ELEVENLABS_STT_URL) ?? 'wss://api.elevenlabs.io/v1/speech-to-text/realtime',
    sttProvider: elevenKey && !(wantSarvam && sarvamKey) ? 'elevenlabs' : sarvamKey ? 'sarvam' : null,
    publicUrl,
    retentionMs: Number(env.RETENTION_HOURS ?? 24) * 3600_000,
    secureCookies: publicUrl?.startsWith('https://') ?? false,
    netMinuteMs: Math.max(100, Number(env.NET_MINUTE_MS ?? 10_000)),
  };
}
