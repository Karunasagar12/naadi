// node --env-file=<private env file> --import tsx scripts/rehearsal/phone-call.mts <outDir> [tag] [lang]
// (phone-converse.mts: the same rig with the operator-converse callers, see SCENES.)
// A rehearsal of the phone line: the real server app and bridge, a REAL GPT-Live session, a fake Vobiz (no phone call) and
// a fake SMS (no text message). The caller is synthetic speech (OpenAI TTS) sent as 8 kHz mu-law frames in real time.
// Records what the caller would hear (outbound mu-law as WAV, plus a transcript of it) and the timings. The key is never printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { loadConfig } from '../../apps/server/src/config.js';
import { Store } from '../../apps/server/src/store.js';
import { buildApp } from '../../apps/server/src/app.js';
import { realOpenAI } from '../../apps/server/src/agent/openai.js';
import { fakeSms } from '../../apps/server/src/call/twilio.js';
import { fakeVobiz } from '../../apps/server/src/call/vobiz.js';
import { downsample24to8, ulawEncode, ulawDecode, bufferToPcm, peak } from '../../apps/server/src/call/g711.js';

const KEY = process.env.OPENAI_API_KEY ?? '';
if (!KEY) throw new Error('OPENAI_API_KEY missing: run with node --env-file=<private env file>');
const [outDir, tag = 'run', lang = 'en', scenario = 'normal', fmt = 'mulaw'] = process.argv.slice(2);
// fmt l16_16k_declared_mulaw sends L16 bytes while declaring u-law (the failure the owner's call looked like)
// normal | short (a quiet "hello?" first, then the real sentence) ; fmt: mulaw | l16_16k | l16_8k (what Vobiz declares in `start`)
process.env.AGENT_CONVERSATION_LOG = '1';
const GAIN = Number(process.env.CALLER_GAIN ?? (scenario === 'short' ? 0.06 : 1));
if (!outDir) throw new Error('usage: phone-call.mts <outDir> [tag] [lang]');
fs.mkdirSync(path.join(outDir, 'tts'), { recursive: true });
const redact = (s: string) => s.replaceAll(KEY, '[KEY]').replace(/sk-[A-Za-z0-9_-]{8,}/g, '[KEY]');

const SHORT: Record<string, string[]> = {
  en: ['Hello?', 'My father collapsed, he is not breathing!', 'Yes, my neighbour is calling now.', 'Okay, I am doing it.'],
  hi: ['हेलो?', 'मेरे पिताजी गिर गए, साँस नहीं ले रहे!', 'हाँ, पड़ोसी फ़ोन कर रहे हैं।', 'ठीक है, कर रहा हूँ।'],
};
const LINES: Record<string, string[]> = {
  en: [
    'Hello? Please help, my father just collapsed, he is not responding!',
    'No, no, he is not breathing, I do not think he is breathing.',
    'Yes, my neighbour is calling now.',
    'Wait, wait! Stop, listen, I think he just opened his eyes!',
  ],
  hi: [
    'हेलो? प्लीज़ मदद कीजिए, मेरे पिताजी गिर गए हैं, कुछ बोल नहीं रहे!',
    'नहीं, वो साँस नहीं ले रहे, मुझे नहीं लगता।',
    'हाँ, पड़ोसी फ़ोन कर रहे हैं।',
    'रुकिए, रुकिए! सुनिए, लगता है उसने आँखें खोलीं!',
  ],
};

async function tts(text: string, name: string): Promise<Buffer> {
  const file = path.join(outDir, 'tts', `${lang}-${scenario}${name}.ulaw`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm', instructions: 'Frightened, urgent, a bit breathless, like a person on a phone call.' }),
  });
  if (!res.ok) throw new Error(`tts ${res.status}`);
  const pcm24 = bufferToPcm(Buffer.from(await res.arrayBuffer()));
  const u = ulawEncode(downsample24to8(pcm24));
  fs.writeFileSync(file, u);
  return u;
}
/** The line as the quiet caller sends it, in the format Vobiz declares. */
function onWire(u: Buffer): Buffer {
  const pcm = ulawDecode(u).map((x) => Math.round(x * GAIN));
  if (fmt === 'mulaw') return ulawEncode(pcm);
  const up = fmt.startsWith('l16_16k') ? Int16Array.from({ length: pcm.length * 2 }, (_, i) => pcm[i >> 1]!) : pcm;
  const b = Buffer.alloc(up.length * 2);
  for (let i = 0; i < up.length; i++) b.writeInt16LE(up[i]!, i * 2);
  return b;
}

// NO_TRANSCRIPTS=1: the caller's input transcripts and the Decisions verdicts never reach the session (the Live voice still hears
// the caller): proves the voice can lead by report_situation alone.
function noTranscripts<T extends { connectLive: (...a: any[]) => any }>(o: T): T {
  if (!process.env.NO_TRANSCRIPTS) return o;
  return {
    ...o,
    connectLive: (session: unknown, ...rest: unknown[]) => {
      const l = o.connectLive(session, ...rest);
      return { ...l, onEvent: (cb: (e: any) => void) => l.onEvent((ev: any) => (/input_transcript|input_audio_transcription|decision\.event/.test(String(ev?.type)) ? undefined : cb(ev))) };
    },
  };
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naadi-phonecall-'));
const config = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: 'http://127.0.0.1:0', OPENAI_API_KEY: KEY } as any);
const store = new Store(dir, config.retentionMs);
const vobiz = fakeVobiz();
const sms = fakeSms();
const logs: string[] = [];
const origLog = console.log;
let app: Awaited<ReturnType<typeof buildApp>>;
const cfg2 = loadConfig({ DATA_DIR: dir, WEB_DIR: '', COOKIE_SECRET: 'x'.repeat(32), PUBLIC_URL: 'http://127.0.0.1:18199', OPENAI_API_KEY: KEY } as any);
app = await buildApp({ config: cfg2, store, synth: null, agent: { openai: noTranscripts(realOpenAI(KEY)) }, call: { vobiz, sms }, logger: { level: 'info', stream: { write: (s: string) => logs.push(redact(s)) } as any } });
await app.listen({ port: 18199, host: '127.0.0.1' });
const base = 'http://127.0.0.1:18199';

const now = () => Date.now();
const ANSWER = `${base}/api/call/answer`;
const f = { Event: 'StartApp', CallUUID: `REH-${Date.now()}`, From: '+919800000000', To: '+918000000000', SessionStart: new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000000' };
const r = await fetch(ANSWER, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...vobiz.sign(ANSWER, f) }, body: new URLSearchParams(f).toString() });
const xml = await r.text();
const m = /<Stream[^>]*>([^<]+)<\/Stream>/.exec(xml);
if (!m) throw new Error(`no stream url: ${r.status}`);
const streamUrl = m[1]!.replace(/&amp;/g, '&');

type Frame = { t: number; peak: number; len: number };
// What the caller would hear: frames queue behind each other at Vobiz (8 bytes per ms) and clearAudio empties the queue.
const clearsAt: number[] = [];
const out: Frame[] = [];
const outBytes: Buffer[] = [];
let t0 = 0;
let cleared: number[] = [];
const ws = new WebSocket(streamUrl);
await new Promise<void>((ok, bad) => { ws.on('open', () => ok()); ws.on('error', bad); });
ws.on('message', (d) => {
  let j: any;
  try { j = JSON.parse(d.toString()); } catch { return; }
  if (j.event === 'playAudio') {
    const b = Buffer.from(j.media.payload, 'base64');
    out.push({ t: now() - t0, peak: peak(b), len: b.length });
    outBytes.push(b);
  } else if (j.event === 'clearAudio') { cleared.push(now() - t0); clearsAt.push(now() - t0); }
});
const STREAM_ID = 'STREAM-REH';
t0 = now();
ws.send(JSON.stringify({ event: 'start', sequenceNumber: 0, start: { callId: f.CallUUID, streamId: STREAM_ID, mediaFormat: fmt === 'mulaw' || fmt === 'l16_16k_declared_mulaw' ? { encoding: 'audio/x-mulaw', sampleRate: 8000 } : { encoding: 'audio/x-l16', sampleRate: fmt === 'l16_16k' ? 16000 : 8000 } } }));

// The caller's microphone: silence (0xFF) every 20 ms unless a line is being sent.
const SIL = onWire(Buffer.alloc(160, 0xff));
const FR = SIL.length; // bytes of one 20 ms frame on the wire
let queue: Buffer[] = [];
let callerSpeaking = false;
const tick = setInterval(() => {
  const frame = queue.shift();
  callerSpeaking = !!frame;
  ws.send(JSON.stringify({ event: 'media', streamId: STREAM_ID, media: { track: 'inbound', payload: (frame ?? SIL).toString('base64') } }));
}, 20);
const sendLine = (u: Buffer) => { const w = onWire(u); for (let i = 0; i < w.length; i += FR) { const fr = Buffer.alloc(FR); w.copy(fr, 0, i, Math.min(w.length, i + FR)); queue.push(fr); } };

/** Time (ms since start) of the first loud outbound frame at or after `from`, and when the operator went quiet after it (gap of 700 ms). */
const loudAfter = (from: number) => out.find((x) => x.t >= from && x.peak > 0.02)?.t ?? null;
const quietAfter = (from: number): number | null => {
  let last: number | null = null;
  for (const x of out) if (x.t >= from && x.peak > 0.02) { if (last !== null && x.t - last > 700) return last; last = x.t; }
  return last !== null && now() - t0 - last > 700 ? last : null;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (f: () => boolean, ms: number) => { const s = now(); while (!f() && now() - s < ms) await sleep(50); return f(); };

const turns: any[] = [];
const SCENES: Record<string, string[]> = {
  a: ['Hello?', 'Hello?', "Sorry, I didn't get you.", "My father collapsed, he's not breathing!", 'Yes, I am here. I am doing it.'],
  b: ['My husband has collapsed, he is not waking up!', 'No, he is not moving. Please help me.', 'Okay, I am doing it.'],
  c: ['Sorry, wrong number.', 'No, sorry, goodbye.'],
  d: ["My mother has chest pain, but she's talking to me.", 'Okay, thank you.'],
  e: ['My baby is not breathing!', 'Please help me.'],
  f: ["There's been a road accident, a man is bleeding.", 'Okay.'],
  g: ['He is responding, please send help!', 'Okay.'],
  h: ['Hello?', 'Hello?', 'Hello, can you hear me?'],
  i: ['My father collapsed and he is not breathing!', 'Okay, I am doing it.'],
  j: ['My father collapsed, he is not breathing!', 'Is an ambulance really coming?', 'Okay, I am doing it.'],
};
const L = SCENES[scenario]!;
const clips = await Promise.all(L.map((t, i) => tts(t, String(i))));
const first = await waitFor(() => loudAfter(0) !== null, 15_000);
const firstAudio = loudAfter(0);
for (let i = 0; i < clips.length; i++) {
  // The caller waits for the operator to finish and go quiet, then speaks.
  if (ws.readyState !== WebSocket.OPEN) break;
  await waitFor(() => { const l = loudAfter(0); return l !== null && quietAfter(i === 0 ? 0 : turns[i - 1].endMs) !== null && now() - t0 - (quietAfter(i === 0 ? 0 : turns[i - 1].endMs) ?? 0) > 900; }, 25_000);
  await sleep(300);
  const startMs = now() - t0;
  const durMs = (clips[i]!.length / 8) | 0;
  sendLine(clips[i]!);
  const endMs = startMs + durMs;
  await waitFor(() => queue.length === 0, durMs + 3000);
  await waitFor(() => loudAfter(endMs) !== null, 9_000);
  const replyAt = loudAfter(endMs);
  turns.push({ turn: i + 1, callerStartMs: startMs, callerDurMs: durMs, endMs, replyLatencyMs: replyAt === null ? null : replyAt - endMs });
  await waitFor(() => quietAfter(endMs) !== null && now() - t0 - (quietAfter(endMs) ?? 0) > 1200, 25_000);
}
const stoppedAfter = 0;
clearInterval(tick);
await sleep(500);
const totalMs = now() - t0;
ws.close();

fs.writeFileSync(path.join(outDir, `${tag}.${lang}.operator.raw`), Buffer.concat(outBytes));
const pcm = ulawDecode(Buffer.concat(outBytes));
const wavH = Buffer.alloc(44); const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
wavH.write('RIFF', 0); wavH.writeUInt32LE(36 + data.length, 4); wavH.write('WAVEfmt ', 8); wavH.writeUInt32LE(16, 16); wavH.writeUInt16LE(1, 20); wavH.writeUInt16LE(1, 22); wavH.writeUInt32LE(8000, 24); wavH.writeUInt32LE(16000, 28); wavH.writeUInt16LE(2, 32); wavH.writeUInt16LE(16, 34); wavH.write('data', 36); wavH.writeUInt32LE(data.length, 40);
fs.writeFileSync(path.join(outDir, `${tag}.${lang}.operator.wav`), Buffer.concat([wavH, data]));

// What the caller heard, as text.
let heard = '';
try {
  const fd = new FormData();
  fd.append('model', 'gpt-4o-mini-transcribe');
  fd.append('file', new Blob([Buffer.concat([wavH, data])], { type: 'audio/wav' }), 'op.wav');
  const tr = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: fd });
  heard = tr.ok ? ((await tr.json()) as any).text : `transcribe ${tr.status}`;
} catch { heard = 'transcribe failed'; }

const gaps: number[] = [];
const frames = out.filter((x) => x.peak > 0.02);
const lat = turns.map((t) => t.replyLatencyMs).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
const result = {
  tag, lang, firstOperatorAudioMs: firstAudio, turns, medianReplyLatencyMs: lat.length ? lat[Math.floor(lat.length / 2)] : null,
  bargeIn: { operatorStoppedAfterMs: stoppedAfter, clearAudioSent: cleared.length }, totalMs, smsSent: sms.sent.length, smsBodies: sms.sent.map(() => 'sent'), closed: ws.readyState !== WebSocket.OPEN, operatorAudioMs: Math.round(frames.length * 0) + Math.round(outBytes.reduce((a, b) => a + b.length, 0) / 8),
  heardTranscript: redact(heard), callEvents: logs.map((l) => { try { return JSON.parse(l).msg as string; } catch { return ''; } }).filter((m) => m.startsWith('call ') || m.startsWith('convo ')).map((m) => m.slice(0, 260)),
};
fs.writeFileSync(path.join(outDir, `${tag}.${lang}.json`), JSON.stringify(result, null, 2));
origLog(JSON.stringify(result, null, 2));
await app.close();
process.exit(0);
