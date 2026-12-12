// Minimal GPT-Live WebSocket client for the spike (Node 22+ built-in WebSocket, no dependencies).
// Logs every event to JSON lines with a local timestamp (ms since connect). Audio payloads are replaced by their byte length.
import fs from 'node:fs';
import { KEY, OUT, redact } from './lib.mjs';

export const WS_URL = 'wss://api.openai.com/v1/live/sessions';

export class Live {
  constructor(name, { logFile } = {}) {
    this.name = name;
    this.t0 = performance.now();
    this.events = [];          // {t, ev} with audio stripped
    this.waiters = [];
    this.logPath = logFile ? `${OUT}/${logFile}` : null;
    if (this.logPath) fs.writeFileSync(this.logPath, '');
    this.audioBytes = 0;
    this.sent = [];
  }
  now() { return Math.round(performance.now() - this.t0); }
  connect(url = WS_URL) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url, { headers: { Authorization: `Bearer ${KEY}` } });
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error(redact(e.message ?? 'ws error'))));
      this.ws.addEventListener('close', (e) => { this.closed = { code: e.code, reason: e.reason }; this.log({ type: '_ws_close', code: e.code, reason: e.reason }); });
      this.ws.addEventListener('message', (m) => this.onMessage(String(m.data)));
    });
  }
  onMessage(text) {
    let ev; try { ev = JSON.parse(text); } catch { ev = { type: '_unparsed', text: redact(text).slice(0, 300) }; }
    if (ev.type === 'session.output_audio.delta') {
      const raw = Buffer.from(ev.delta, 'base64');
      const bytes = raw.length;
      this.audioBytes += bytes;
      let peak = 0; // loudest sample in the frame: 0 means digital silence (the socket streams silent frames while idle)
      for (let i = 0; i + 1 < raw.length; i += 2) peak = Math.max(peak, Math.abs(raw.readInt16LE(i)));
      ev = { ...ev, delta: undefined, bytes, peak };
    }
    this.log(ev);
  }
  log(ev, dir = 'in') {
    const rec = { t: this.now(), dir, ev };
    this.events.push(rec);
    if (this.logPath) fs.appendFileSync(this.logPath, redact(JSON.stringify(rec)) + '\n');
    for (const w of [...this.waiters]) {
      if (dir === 'in' && w.pred(ev)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(rec); }
    }
  }
  send(ev) {
    const o = { ...ev };
    if (!o.event_id) o.event_id = `e${this.sent.length + 1}`;
    this.sent.push(o);
    // audio appends are logged as byte counts only
    this.log(o.type === 'session.input_audio.append' ? { type: o.type, bytes: Buffer.from(o.audio, 'base64').length } : o, 'out');
    this.ws.send(JSON.stringify(o));
    return o.event_id;
  }
  waitFor(pred, ms = 15000, label = 'event') {
    const hit = this.events.find((r) => r.dir === 'in' && pred(r.ev));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error(`timeout waiting for ${label}`)); }, ms);
      this.waiters.push(w);
    });
  }
  async start(session) {
    await this.connect();
    this.send({ type: 'session.start', session });
    const started = await this.waitFor((e) => e.type === 'session.started' || e.type === 'error', 15000, 'session.started');
    if (started.ev.type === 'error') throw new Error('start failed: ' + redact(JSON.stringify(started.ev)));
    return started.ev.session;
  }
  /** Stream PCM16 mono 24 kHz in 100 ms chunks at real-time pace, then optionally `tailMs` of silence. */
  async streamPcm(buf, { tailMs = 1500, chunkMs = 100, realtime = true } = {}) {
    const bytesPer = (24000 * 2 * chunkMs) / 1000;
    const full = Buffer.concat([buf, Buffer.alloc((24000 * 2 * tailMs) / 1000)]);
    for (let i = 0; i < full.length; i += bytesPer) {
      this.send({ type: 'session.input_audio.append', audio: full.subarray(i, i + bytesPer).toString('base64') });
      if (realtime) await sleep(chunkMs);
    }
  }
  /** Keep silence flowing (a real mic always sends frames) for `ms`. */
  async silence(ms) { await this.streamPcm(Buffer.alloc(0), { tailMs: ms }); }
  async close() {
    try {
      this.send({ type: 'session.close' });
      const r = await this.waitFor((e) => e.type === 'session.closed', 15000, 'session.closed');
      return r.ev;
    } catch (e) { return { error: e.message }; }
    finally { try { this.ws.close(); } catch {} }
  }
  /** Concatenate transcript deltas. */
  text(kind) {
    return this.events.filter((r) => r.dir === 'in' && r.ev.type === `session.${kind}_transcript.delta`).map((r) => r.ev.delta).join('');
  }
  types() {
    const m = new Map();
    for (const r of this.events) { const k = `${r.dir}:${r.ev.type}`; if (!m.has(k)) m.set(k, { n: 0, first: r }); m.get(k).n++; }
    return m;
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pcm = (file) => fs.readFileSync(file);
