// node scripts/rehearsal/run2.mjs <scenario> <lang> --port <n> --tts <dir with tts/*.pcm> --out <dir> [--tag t]
// Rehearsal 2 driver: the caller is an event-driven microphone (not a looping file), so a reply can follow the confirming
// question by a human 1.5 to 3 s. Steps are in scenarios2.mjs.
// Needs playwright-core (not a repo dependency): set PLAYWRIGHT_CORE to its install path if it is not resolvable.
// Drives real Chromium on /coach2 with a recorded caller as the microphone, and records: the agent stream, the leash
// stream, console errors, clip/speech behaviour and time marks. The server log (AGENT_TRACE=1) is collected by the
// caller of this script. No key is read here: the tokens that appear in output are redacted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { addSecret, redact } from './lib.mjs';
import { LINES } from './scenarios.mjs';
import { SCENARIOS } from './scenarios2.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const [scName, lang] = argv;
const sc = SCENARIOS[scName];
if (!sc || !sc.langs.includes(lang)) { console.error('unknown scenario/lang'); process.exit(1); }
const port = flag('port', '8099');
const ttsDir = flag('tts');
const outDir = flag('out');
const secs = Math.min(150, Number(flag('secs', sc.secs)));
const base = `http://localhost:${port}`;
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
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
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
  // the caller: an AudioContext destination used as the microphone; window.__say(name) plays a recorded line into it
  const ac2 = new AudioContext({ sampleRate: 24000 });
  const dest = ac2.createMediaStreamDestination();
  window.__bufs = {};
  window.__say = (name) => { const b = window.__bufs[name]; const s = ac2.createBufferSource(); s.buffer = b; s.connect(dest); s.start(); return b.duration; };
  navigator.mediaDevices.getUserMedia = async () => { await ac2.resume().catch(() => {}); return dest.stream.clone(); }; // a new stream per call, as a real browser gives (the page stops the one it no longer needs)
  window.__loadLine = (name, b64) => {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const i16 = new Int16Array(u8.buffer); const buf = ac2.createBuffer(1, i16.length, 24000); const ch = buf.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768; window.__bufs[name] = buf;
  };
  // the speech proxy socket (text transport): what the page heard back, by type
  const WSK = window.WebSocket;
  window.WebSocket = function (u, p) {
    const w = p === undefined ? new WSK(u) : new WSK(u, p);
    if (/\/api\/stt/.test(String(u))) {
      log('stt_open', {});
      w.addEventListener('message', (e) => { try { const m = JSON.parse(e.data); if (m.type !== 'partial') log('stt_msg', { type: m.type, text: String(m.text ?? '').slice(0, 80) }); } catch { /* binary */ } });
      w.addEventListener('close', (e) => log('stt_close', { code: e.code }));
      // how much audio went up, and how much of it was not silence (one line per second at most)
      const send = w.send.bind(w); let frames = 0, loud = 0, last = 0;
      w.send = (d) => {
        if (d instanceof ArrayBuffer) { frames++; const a = new Int16Array(d); let pk = 0; for (let i = 0; i < a.length; i += 8) pk = Math.max(pk, Math.abs(a[i])); if (pk > 500) loud++; if (Date.now() - last > 1000) { last = Date.now(); log('stt_audio', { frames, loud }); } }
        return send(d);
      };
    }
    return w;
  };
  window.WebSocket.prototype = WSK.prototype;
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = WSK[k];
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
      // transitions of "the Live voice is audible" (peak over the page's own threshold, held 500 ms like the page's ducking)
      const loud = pk > 6 && !el.muted; if (loud) window.__liveHold = Date.now() + 500;
      const on = Date.now() < (window.__liveHold || 0);
      if (on !== !!window.__liveOn) { window.__liveOn = on; log(on ? 'live_on' : 'live_off', {}); }
    } catch { /* ignore */ }
  }, 50);
});
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) rec.console.push({ t: rel(), type: m.type(), text: redact(m.text()).slice(0, 300) }); });
page.on('pageerror', (e) => rec.pageErrors.push({ t: rel(), text: redact(String(e.message)).slice(0, 300) }));
page.on('requestfailed', (r) => rec.requestFailures.push({ t: rel(), url: redact(r.url()).slice(0, 120), why: r.failure()?.errorText }));
page.on('response', (r) => { const u = r.url(); if (/\/api\/voice\//.test(u)) rec.requestFailures.push({ t: rel(), url: u.replace(base, ''), status: r.status(), kind: 'voice-clip' }); });

rec.playedAt = []; rec.said = []; rec.utterances = [];
page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/agent\/[^/]+\/utterance$/.test(r.url())) rec.utterances.push({ t: rel(), body: redact(r.postData() ?? '') }); });
page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/agent\/[^/]+\/(played|voice-ended)$/.test(r.url())) rec.playedAt.push(rel()); });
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

const snap = async () => page.evaluate(() => ({
  step: document.querySelector('.c2')?.getAttribute('data-step'),
  digits: [...document.querySelectorAll('.c2-digit.on')].map((e) => e.textContent),
  status: document.querySelector('.c2-status')?.textContent ?? null,
  sound: !!document.querySelector('.c2-sound'),
}));
if (sc.blockLive) await page.route('**/api/agent/*/session', () => { /* Live never answers: the page's own 4 s limit must take over */ });
await page.goto(`${base}/coach2?lang=${lang}`, { waitUntil: 'load' });
await page.waitForSelector('.c2-start-btn', { timeout: 15000 });
const want = new Set(sc.steps.filter((s) => s.say).map((s) => s.say));
for (const k of want) await page.evaluate(([n, b]) => window.__loadLine(n, b), [k, fs.readFileSync(path.join(ttsDir, 'tts', `${lang}-${k}.pcm`)).toString('base64')]);
t0 = Date.now(); rec.marks.startTapAtMs = t0;
await page.click('.c2-start-btn');

const countingAt = () => rec.agentEvents.find((e) => e.event === 'state' && e.data?.counting)?.t ?? null;
const jitter = (lo, hi) => +(lo + Math.random() * (hi - lo)).toFixed(2);
const pending = sc.steps.map((s) => ({ ...s, due: null, done: false }));
const playedBefore = { n: 0 };
const end = Date.now() + secs * 1000;
rec.samples = [];
let lastSample = 0;
while (Date.now() < end) {
  const now = rel();
  for (const st of pending) {
    if (st.done) continue;
    if (st.due === null) {
      if (st.at !== undefined) st.due = st.at;
      else if (st.afterCounting !== undefined) { const c = countingAt(); if (c !== null) st.due = c + st.afterCounting; }
      else if (st.afterQuestionStart !== undefined) { const qs = rec.agentEvents.filter((e) => (e.event === 'play' || e.event === 'voice_ask') && e.data?.confirmationId !== undefined); const nth = st.nth ?? 1; if (qs.length >= nth) st.due = qs[nth - 1].t + jitter(...st.afterQuestionStart); }
      else if (st.afterPlayed !== undefined) { const nth = st.nth ?? 1; if (rec.playedAt.length >= nth) st.due = rec.playedAt[nth - 1] + jitter(...st.afterPlayed); }
    }
    if (st.due !== null && now >= st.due) {
      st.done = true;
      try {
        if (st.say) { const d = await page.evaluate((n) => window.__say(n), st.say); rec.said.push({ t: now, say: st.say, durS: +d.toFixed(2), questionEndedAt: rec.playedAt.at(-1) ?? null }); }
        if (st.press) { await page.click('.c2-stop-a', { timeout: 3000 }); rec.actions.push({ t: now, did: "pressed They're breathing" }); }
        if (st.killLive) { await page.evaluate(() => (window.__pcs || []).forEach((p) => p.close())); rec.actions.push({ t: now, did: 'closed the browser peer connection (Live media dropped)' }); }
      } catch (e) { rec.actions.push({ t: now, did: 'FAILED ' + JSON.stringify(st), why: String(e.message).slice(0, 100) }); }
    }
  }
  if (now - lastSample >= 1) { lastSample = now; try { rec.samples.push({ t: now, ...(await snap()) }); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 100));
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
