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
  publicUrl: string | null;
  retentionMs: number;
  secureCookies: boolean;
}

export const DEMO_PIN = '108108';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
  const publicUrl = blank(env.PUBLIC_URL);
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    webDir: env.WEB_DIR === '' ? null : path.resolve(env.WEB_DIR ?? './apps/web/dist'),
    consolePin: blank(env.CONSOLE_PIN) ?? DEMO_PIN,
    cookieSecret: blank(env.COOKIE_SECRET) ?? randomBytes(32).toString('hex'),
    sarvamKey: blank(env.SARVAM_API_KEY),
    sttUrl: blank(env.SARVAM_STT_URL) ?? 'wss://api.sarvam.ai/speech-to-text-realtime/ws',
    elevenKey: blank(env.ELEVENLABS_API_KEY),
    publicUrl,
    retentionMs: Number(env.RETENTION_HOURS ?? 24) * 3600_000,
    secureCookies: publicUrl?.startsWith('https://') ?? false,
  };
}
