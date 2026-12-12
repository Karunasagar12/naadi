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
  /** Requests allowed per minute from one address, per route group. */
  rate: RateConfig;
  /** OpenAI key for the live coach (OPENAI_API_KEY). Server only: never in a response, log or error. */
  openaiKey: string | null;
  /** Reasoning model behind GPT-Live (AGENT_BRAIN_MODEL). */
  agentBrainModel: string;
  /** Fixed lines as browser clips (default) or read by the Live voice (AGENT_FIXED_LINES=live). */
  agentFixedLines: 'clip' | 'live';
  /** Live coach sessions at once across the server (AGENT_MAX_SESSIONS). */
  agentMaxSessions: number;
  /** Live coach sessions one incident may start over its lifetime (AGENT_MAX_SESSIONS_PER_INCIDENT). */
  agentMaxPerIncident: number;
  /** Hard length of one live coach session, in minutes (AGENT_SESSION_MAX_MINUTES). */
  agentMaxMinutes: number;
  /** How long the agent has to answer a caller utterance before the keyword coach takes the turn (AGENT_TIMEOUT_MS). */
  agentTimeoutMs: number;
  /** The phone line. Names only in the repo; values come from the environment and never reach a response or a log. */
  vobizAuthId: string | null;
  vobizAuthToken: string | null;
  twilioAccountSid: string | null;
  twilioApiKeySid: string | null;
  twilioApiKeySecret: string | null;
  twilioFrom: string | null;
  /** After a text message is sent, how long with no screen join before the operator mentions it again (CALL_LINK_TIMEOUT_MS). */
  callLinkTimeoutMs: number;
  /** The longest one call may last, in minutes (CALL_MAX_MINUTES). */
  callMaxMinutes: number;
  /** Calls accepted an hour across all callers (CALL_MAX_PER_HOUR). */
  callMaxPerHour: number;
  /** Text messages sent an hour across all calls (SMS_MAX_PER_HOUR). */
  smsMaxPerHour: number;
}

export interface RateConfig {
  sessions: number;
  events: number;
  tts: number;
  report: number;
  voice: number;
  /** Each socket opens a paid speech-to-text stream. */
  stt: number;
}

/** Today's values. Many people behind one venue address can raise them with the RATE_*_PER_MIN variables. */
export const DEFAULT_RATE: RateConfig = { sessions: 10, events: 240, tts: 10, report: 120, voice: 240, stt: 30 };

/** A whole number of at least 1, else the default: an empty, zero, negative or garbled value never turns a limit off or shuts a route. */
function perMin(raw: string | undefined, fallback: number): number {
  const s = raw?.trim();
  if (!s || !/^\d+$/.test(s)) return fallback;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 1 ? n : fallback;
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
    openaiKey: blank(env.OPENAI_API_KEY),
    agentBrainModel: blank(env.AGENT_BRAIN_MODEL) ?? 'gpt-6.3-astra',
    agentFixedLines: env.AGENT_FIXED_LINES?.trim() === 'live' ? 'live' : 'clip',
    agentMaxSessions: perMin(env.AGENT_MAX_SESSIONS, 20),
    agentMaxPerIncident: perMin(env.AGENT_MAX_SESSIONS_PER_INCIDENT, 3),
    agentMaxMinutes: perMin(env.AGENT_SESSION_MAX_MINUTES, 30),
    agentTimeoutMs: perMin(env.AGENT_TIMEOUT_MS, 5000),
    vobizAuthId: blank(env.VOBIZ_AUTH_ID),
    vobizAuthToken: blank(env.VOBIZ_AUTH_TOKEN),
    twilioAccountSid: blank(env.TWILIO_ACCOUNT_SID),
    twilioApiKeySid: blank(env.TWILIO_API_KEY_SID),
    twilioApiKeySecret: blank(env.TWILIO_API_KEY_SECRET),
    twilioFrom: blank(env.TWILIO_FROM),
    callLinkTimeoutMs: perMin(env.CALL_LINK_TIMEOUT_MS, 40_000),
    callMaxMinutes: perMin(env.CALL_MAX_MINUTES, 20),
    callMaxPerHour: perMin(env.CALL_MAX_PER_HOUR, 30),
    smsMaxPerHour: perMin(env.SMS_MAX_PER_HOUR, 30),
    rate: {
      sessions: perMin(env.RATE_SESSIONS_PER_MIN, DEFAULT_RATE.sessions),
      events: perMin(env.RATE_EVENTS_PER_MIN, DEFAULT_RATE.events),
      tts: perMin(env.RATE_TTS_PER_MIN, DEFAULT_RATE.tts),
      report: perMin(env.RATE_REPORT_PER_MIN, DEFAULT_RATE.report),
      voice: perMin(env.RATE_VOICE_PER_MIN, DEFAULT_RATE.voice),
      stt: perMin(env.RATE_STT_PER_MIN, DEFAULT_RATE.stt),
    },
  };
}
