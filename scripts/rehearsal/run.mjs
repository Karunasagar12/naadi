// node scripts/rehearsal/run.mjs <scenario> <lang> --port <n> --audio <dir> --out <dir> [--secs <n>]
// Needs playwright-core (not a repo dependency): set PLAYWRIGHT_CORE to its install path if it is not resolvable.
// Drives real Chromium on /coach2 with a recorded caller as the microphone, and records: the agent stream, the leash
// stream, console errors, clip/speech behaviour and time marks. The server log (AGENT_TRACE=1) is collected by the
// caller of this script. No key is read here: the tokens that appear in output are redacted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { addSecret, redact } from './lib.mjs';
import { SCENARIOS } from './scenarios.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const [scName, lang] = argv;
const sc = SCENARIOS[scName];
if (!sc || !sc.langs.includes(lang)) { console.error('unknown scenario/lang'); process.exit(1); }
const port = flag('port', '8099');
const audioDir = flag('audio');
const outDir = flag('out');
const secs = Math.min(90, Number(flag('secs', sc.secs)));
const base = `http://localhost:${port}`;
const wavPath = path.join(audioDir, `${scName}.${lang}.wav`);
fs.mkdirSync(outDir, { recursive: true });

const rec = { scenario: scName, lang, secs, marks: {}, agentEvents: [], leashEvents: [], console: [], pageErrors: [], requestFailures: [], pageLog: [], actions: [] };
let t0 = 0;
const rel = () => +((Date.now() - t0) / 1000).toFixed(2);

async function sse(url, headers, sink, signal) {
  try {
    const res = await fetch(url, { headers, signal });
    if (!res.ok || !res.body) { sink.push({ t: rel(), event: 'http_error', data: { status: res.status } }); return; }
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
        if (ev && data) { let d; try { d = JSON.parse(data); } catch { d = data; } sink.push({ t: rel(), event: ev, data: d }); }
      }
    }
  } catch (e) { if (!signal.aborted) sink.push({ t: rel(), event: 'stream_error', data: String(e.message).slice(0, 100) }); }
}

const browser = await chromium.launch({
  executablePath: path.join(os.homedir(), '.cache/ms-playwright/chromium-1254/chrome-linux64/chrome'),
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wavPath}%noloop`, '--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
});
const ctx = await browser.newContext({ permissions: ['microphone'] });
const page = await ctx.newPage();
await page.addInitScript(() => {
  const L = (window.__rlog = []);
  const log = (kind, d) => L.push({ ms: Date.now(), kind, ...d });
  // speech synthesis: what the app tried to say, and what the browser did with it
  try {
    const sp = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => {
      log('speak', { text: u.text.slice(0, 80), voices: speechSynthesis.getVoices().length });
      u.addEventListener('end', () => log('speak_end', { text: u.text.slice(0, 40) }));
      u.addEventListener('error', (e) => log('speak_error', { text: u.text.slice(0, 40), error: e.error }));
      return sp(u);
    };
  } catch { /* none */ }
  // clips: Audio elements the app creates
  const A = window.Audio;
  window.Audio = function (...a) { const el = new A(...a); log('audio_new', { src: String(a[0] ?? '').slice(0, 60) }); el.addEventListener('play', () => log('audio_play', {})); el.addEventListener('ended', () => log('audio_ended', {})); return el; };
  window.Audio.prototype = A.prototype;
  // the peer connection, so a scenario can kill the Live side
  const P = window.RTCPeerConnection;
  window.RTCPeerConnection = function (...a) { const pc = new P(...a); (window.__pcs ||= []).push(pc); return pc; };
  window.RTCPeerConnection.prototype = P.prototype;
  // first Live audio: poll the voice element
  let ctx2, an; const buf = new Uint8Array(256);
  setInterval(() => {
    try {
      const el = document.querySelector('audio');
      if (!el || !el.srcObject) return;
      if (!an) { ctx2 = new AudioContext(); an = ctx2.createAnalyser(); an.fftSize = 256; ctx2.createMediaStreamSource(el.srcObject).connect(an); }
      an.getByteTimeDomainData(buf);
      let pk = 0; for (const b of buf) pk = Math.max(pk, Math.abs(b - 128));
      if (pk > 6 && !window.__firstAudio) { window.__firstAudio = Date.now(); log('first_live_audio', { peak: pk }); }
    } catch { /* ignore */ }
  }, 50);
});
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) rec.console.push({ t: rel(), type: m.type(), text: redact(m.text()).slice(0, 300) }); });
page.on('pageerror', (e) => rec.pageErrors.push({ t: rel(), text: redact(String(e.message)).slice(0, 300) }));
page.on('requestfailed', (r) => rec.requestFailures.push({ t: rel(), url: redact(r.url()).slice(0, 120), why: r.failure()?.errorText }));
page.on('response', (r) => { const u = r.url(); if (/\/api\/voice\//.test(u)) rec.requestFailures.push({ t: rel(), url: u.replace(base, ''), status: r.status(), kind: 'voice-clip' }); });

const ac = new AbortController();
let incident = null;
page.on('response', async (r) => {
  if (r.url() === `${base}/api/incidents` && r.request().method() === 'POST' && !incident) {
    try {
      const h = await r.json();
      incident = { id: h.id, token: h.token, leash: String(h.reportUrl).split('/').pop() };
      addSecret(h.token); addSecret(incident.leash);
      void sse(`${base}/api/agent/${h.id}/stream`, { 'x-incident-token': h.token }, rec.agentEvents, ac.signal);
      void sse(`${base}/api/leash/${incident.leash}`, {}, rec.leashEvents, ac.signal);
    } catch { /* recorded by the missing streams */ }
  }
});

await page.goto(`${base}/coach2?lang=${lang}`, { waitUntil: 'load' });
await page.waitForSelector('.c2-start-btn', { timeout: 15000 });
t0 = Date.now(); rec.marks.startTapAtMs = t0;
await page.click('.c2-start-btn');

for (const a of sc.actions ?? []) {
  setTimeout(async () => {
    try {
      if (a.press === 'breathing') { await page.click('.c2-stop-a', { timeout: 3000 }); rec.actions.push({ t: rel(), did: "pressed They're breathing" }); }
      if (a.killLive) { await page.evaluate(() => (window.__pcs || []).forEach((p) => p.close())); rec.actions.push({ t: rel(), did: 'closed the browser peer connection (Live media dropped)' }); }
    } catch (e) { rec.actions.push({ t: rel(), did: 'FAILED ' + (a.press ?? 'killLive'), why: String(e.message).slice(0, 100) }); }
  }, a.at * 1000);
}

const snap = async () => page.evaluate(() => ({
  step: document.querySelector('.c2')?.getAttribute('data-step'),
  digits: [...document.querySelectorAll('.c2-digit.on')].map((e) => e.textContent),
  status: document.querySelector('.c2-status')?.textContent ?? null,
  sound: !!document.querySelector('.c2-sound'),
}));
rec.samples = [];
const end = Date.now() + secs * 1000;
while (Date.now() < end) {
  await new Promise((r) => setTimeout(r, 1000));
  try { rec.samples.push({ t: rel(), ...(await snap()) }); } catch { /* page gone */ }
}
rec.pageLog = await page.evaluate(() => window.__rlog).catch(() => []);
rec.pageLog = rec.pageLog.map((x) => ({ ...x, t: +((x.ms - t0) / 1000).toFixed(2), ms: undefined }));
rec.marks.firstLiveAudioS = rec.pageLog.find((x) => x.kind === 'first_live_audio')?.t ?? null;
rec.marks.firstCountingTrueS = rec.agentEvents.find((e) => e.event === 'state' && e.data?.counting)?.t ?? null;
rec.marks.firstPushStepS = rec.agentEvents.find((e) => e.event === 'state' && e.data?.step === 'push')?.t ?? null;
rec.marks.firstPlayS = rec.agentEvents.find((e) => e.event === 'play')?.t ?? null;
rec.marks.countDisplayDigitsSeen = [...new Set(rec.samples.flatMap((s) => s.digits ?? []))];
ac.abort();
await browser.close();
const tag = flag('tag', ''); const file = path.join(outDir, `${scName}.${lang}${tag ? '.' + tag : ''}.json`);
fs.writeFileSync(file, redact(JSON.stringify(rec, null, 1)));
console.log(redact(JSON.stringify({ file, marks: rec.marks, nAgent: rec.agentEvents.length, errors: rec.console.length + rec.pageErrors.length })));
