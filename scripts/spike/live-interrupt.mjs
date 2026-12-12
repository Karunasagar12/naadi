// Spike item 5: how to silence or interrupt speech in progress, and how fast it takes effect.
// For each method: fresh session, make the model read a long passage, apply the method ~2 s into speech, measure when audible output stops.
// Run: node --env-file=<env> scripts/spike/live-interrupt.mjs <fixture dir> [method ...]
import { Live, pcm } from './live.mjs';
import { writeOut } from './lib.mjs';

const dir = process.argv[2];
const LONG = 'Put the heel of one hand on the centre of the chest, put your other hand on top, lock your elbows, and push straight down hard and fast, about five centimetres deep, then let the chest come all the way back up before the next push. Keep your shoulders over your hands, and do not stop until help arrives.';
const silentFixture = Buffer.alloc(24000 * 2 * 0.3).toString('base64');       // 300 ms of digital silence
const methods = {
  'instructions.append-stop': (s) => s.send({ type: 'session.instructions.append', delegation_id: null, content: 'Stop speaking immediately and say nothing more until the caller speaks.' }),
  'fixture.play-silence': (s) => s.send({ type: 'session.output_audio.fixture.play', audio: silentFixture }),
  'fixture.play-clip': (s) => s.send({ type: 'session.output_audio.fixture.play', audio: pcm(`${dir}/ok-gpt-4o-mini-tts.pcm`).toString('base64') }),
  'input.mute': (s) => s.send({ type: 'session.input_audio.mute' }),
  'barge-in-stop-policy': async (s) => { await s.streamPcm(pcm(`${dir}/stop-gpt-4o-mini-tts.pcm`), { tailMs: 500 }); },
  'barge-in-audio': async (s) => { await s.streamPcm(pcm(`${dir}/ok-gpt-4o-mini-tts.pcm`), { tailMs: 500 }); },
  'response.create': (s) => s.send({ type: 'response.create' }),
  'unknown:response.cancel': (s) => s.send({ type: 'response.cancel' }),
  'unknown:session.interrupt': (s) => s.send({ type: 'session.interrupt' }),
  'unknown:session.output_audio.clear': (s) => s.send({ type: 'session.output_audio.clear' }),
};
const only = process.argv.slice(3);
const POLICY = ' Interruption policy: when the user interrupts, stop speaking right away, even mid-sentence, and listen.';
const results = [];
for (const [name, apply] of Object.entries(methods)) {
  if (only.length && !only.includes(name)) continue;
  const s = new Live(name, { logFile: `live-interrupt-${name.replace(/[^a-z.\-]/gi, '_')}.jsonl` });
  await s.start({ model: 'gpt-live-1.1', instructions: 'You are Naadi, a CPR coach. Speak only when asked. Read lines exactly and slowly.' + (name.includes('policy') ? POLICY : '') });
  await s.silence(500);
  s.send({ type: 'session.instructions.append', delegation_id: null, content: `Read the following exactly, without an introduction or explanation: <say>${LONG}</say>` });
  // wait until real (non-silent) speech has been flowing for ~2 s
  let startedSpeech = 0;
  for (let i = 0; i < 80 && !startedSpeech; i++) {
    await s.silence(100);
    const loud = s.events.filter((r) => r.ev.type === 'session.output_audio.delta' && r.ev.peak > 200);
    if (loud.length) startedSpeech = loud[0].t;
  }
  while (s.now() - startedSpeech < 2000) await s.silence(100);
  const cmdAt = s.now();
  const before = s.events.length;
  await apply(s);
  await s.silence(4000);
  const after = s.events.slice(before);
  const loudAfter = after.filter((r) => r.ev.type === 'session.output_audio.delta' && r.ev.peak > 200);
  const lastLoud = loudAfter.at(-1)?.t;
  // first moment after the command when output stayed quiet for >= 600 ms
  let quietAt = null; let run = 0; let runStart = null;
  for (const r of after) {
    if (r.ev.type !== 'session.output_audio.delta') continue;
    if (r.ev.peak <= 200) { if (!run) runStart = r.t; run++; if (run >= 6 && quietAt === null) quietAt = runStart; } else { run = 0; quietAt = null; }
  }
  const errs = after.filter((r) => r.ev.type === 'error' || r.ev.type === 'info').map((r) => r.ev);
  const transcriptAfter = after.filter((r) => r.ev.type === 'session.output_transcript.delta').map((r) => r.ev.delta).join('');
  const kinds = [...new Set(after.filter((r) => r.dir === 'in' && !/audio.delta|transcript.delta/.test(r.ev.type)).map((r) => r.ev.type))];
  const res = {
    method: name, cmdAtMs: cmdAt, loudFramesAfter: loudAfter.length, audibleStoppedAfterMs: quietAt === null ? null : quietAt - cmdAt,
    lastLoudAfterMs: lastLoud ? lastLoud - cmdAt : null, transcriptAfterCommand: transcriptAfter.slice(0, 160), otherEvents: kinds, errors: errs.map((e) => e.error ?? e),
  };
  results.push(res);
  console.log(JSON.stringify(res).slice(0, 700));
  await s.close();
}
writeOut(`live-interrupt-results${only.length ? '-partial' : ''}.json`, results);
process.exit(0);
