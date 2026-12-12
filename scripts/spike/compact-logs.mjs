// Shrinks the saved JSON-lines logs: runs of audio frames (split where speech starts or stops) become one summary line (the frames carry no payload anyway, only byte counts and peaks).
// Run: node scripts/spike/compact-logs.mjs   (no key needed)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
  const out = [];
  let run = null;
  const flush = () => { if (run) { out.push(JSON.stringify({ t: run.t0, dir: run.dir, ev: { type: `_${run.type}_run`, frames: run.n, bytes: run.bytes, t_end: run.t1, loud_frames: run.loud, max_peak: run.peak } })); run = null; }};
  for (const line of fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')) {
    const r = JSON.parse(line);
    const audio = r.ev.type === 'session.output_audio.delta' || r.ev.type === 'session.input_audio.append';
    if (audio) {
      const isLoud = (r.ev.peak ?? 0) > 200;
      if (!run || run.type !== r.ev.type || (r.ev.type === 'session.output_audio.delta' && isLoud !== run.isLoud)) { flush(); run = { isLoud, type: r.ev.type, dir: r.dir, t0: r.t, t1: r.t, n: 0, bytes: 0, loud: 0, peak: 0 }; }
      run.n++; run.t1 = r.t; run.bytes += r.ev.bytes ?? 0; run.peak = Math.max(run.peak, r.ev.peak ?? 0); if ((r.ev.peak ?? 0) > 200) run.loud++;
    } else { flush(); out.push(line); }
  }
  flush();
  fs.writeFileSync(path.join(dir, f), out.join('\n') + '\n');
}
console.log('compacted');
