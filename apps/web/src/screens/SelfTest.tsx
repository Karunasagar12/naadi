import { useState } from 'react';
import { initialState, step, type CoachState, type Intent, type Lang, type Phase } from '@naadi/core';
import { navigate } from '../lib/router';

/**
 * A test bench for the parts a headless browser can't reach by hand. Not linked from the app.
 *
 * Voice: real speech (the server's own text-to-speech) is streamed, at real-time pace, through
 * the same /api/stt socket the microphone uses, so Sarvam hears it, the server matches the
 * intent, and the coach's state machine acts on what came back.
 *
 * Offline: cuts the coach's network for a stretch mid-CPR, in this tab, without a reload.
 */

interface Case {
  lang: Lang;
  text: string;
  want: Intent | null;
  /** Ask the socket to detect the language itself, as a phone does before the family picks one. */
  auto?: boolean;
  /** Mix in room noise and a metronome click at about 10 dB under the voice. */
  noisy?: boolean;
}

const CASES: Case[] = [
  { lang: 'hi', text: 'वो साँस नहीं ले रहे हैं', want: 'NOT_BREATHING' },
  { lang: 'hi', text: 'saans nahi le rahe', want: 'NOT_BREATHING' },
  { lang: 'hi', text: 'हाँ, वो साँस ले रहे हैं', want: 'BREATHING' },
  { lang: 'hi', text: 'हाँ जी, वो बोल रहे हैं', want: 'YES' },
  { lang: 'hi', text: 'नहीं, वो बेहोश हैं', want: 'NO' },
  { lang: 'hi', text: 'पता नहीं', want: 'UNSURE' },
  { lang: 'hi', text: 'मैं थक गया हूँ', want: 'TIRED' },
  { lang: 'hi', text: 'एम्बुलेंस आ गई है', want: 'AMBULANCE' },
  { lang: 'hi', text: 'मैं पड़ोसी को बुला रही हूँ', want: null },
  { lang: 'ta', text: 'அப்பா மூச்சு விடல', want: 'NOT_BREATHING' },
  { lang: 'ta', text: 'ஆமாம், பேசுறாங்க', want: 'YES' },
  { lang: 'ta', text: 'இல்லை, மயக்கமா இருக்காங்க', want: 'NO' },
  { lang: 'ta', text: 'தெரியல', want: 'UNSURE' },
  { lang: 'ta', text: 'கை வலிக்குது, முடியல', want: 'TIRED' },
  { lang: 'ta', text: 'ஆம்புலன்ஸ் வந்துடுச்சு', want: 'AMBULANCE' },
  { lang: 'ta', text: 'பக்கத்து வீட்டுக்காரரை கூப்பிடுங்க', want: null },
  { lang: 'te', text: 'నాన్న ఊపిరి తీసుకోవడం లేదు', want: 'NOT_BREATHING' },
  { lang: 'te', text: 'అవును, మాట్లాడుతున్నారు', want: 'YES' },
  { lang: 'te', text: 'లేదు, స్పృహ లేదు', want: 'NO' },
  { lang: 'te', text: 'నాకు తెలియదు', want: 'UNSURE' },
  { lang: 'te', text: 'నేను అలసిపోయాను, చేతులు నొప్పిగా ఉన్నాయి', want: 'TIRED' },
  { lang: 'te', text: 'అంబులెన్స్ వచ్చింది', want: 'AMBULANCE' },
  { lang: 'te', text: 'పక్కింటి వాళ్ళని పిలుస్తున్నాను', want: null },
  { lang: 'en', text: "He's not breathing", want: 'NOT_BREATHING' },
  { lang: 'en', text: "Yes, she's talking", want: 'YES' },
  { lang: 'en', text: "No, he's not responding", want: 'NO' },
  { lang: 'en', text: "I'm not sure", want: 'UNSURE' },
  { lang: 'en', text: "I'm exhausted, my arms hurt", want: 'TIRED' },
  { lang: 'en', text: 'The ambulance is here', want: 'AMBULANCE' },
  { lang: 'en', text: 'Can you say that again', want: 'REPEAT' },
  { lang: 'en', text: "I'm calling my neighbour now", want: null },
  { lang: 'hi', text: 'वो साँस नहीं ले रहे हैं', want: 'NOT_BREATHING', auto: true },
  { lang: 'ta', text: 'அப்பா மூச்சு விடல', want: 'NOT_BREATHING', auto: true },
  { lang: 'te', text: 'నాన్న ఊపిరి తీసుకోవడం లేదు', want: 'NOT_BREATHING', auto: true },
  { lang: 'en', text: "He's not breathing", want: 'NOT_BREATHING', auto: true },
  { lang: 'hi', text: 'वो साँस नहीं ले रहे हैं', want: 'NOT_BREATHING', noisy: true },
  { lang: 'ta', text: 'அப்பா மூச்சு விடல', want: 'NOT_BREATHING', noisy: true },
  { lang: 'en', text: "He's not breathing", want: 'NOT_BREATHING', noisy: true },
];

interface Row {
  c: Case;
  status: 'wait' | 'run' | 'pass' | 'fail' | 'error';
  heard?: string;
  lang?: string | null;
  intent?: Intent | null;
  flow?: string;
  note?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where the coach would be when this answer matters, and where it goes after hearing it. */
function flowFor(lang: Lang, intent: Intent | null): { from: Phase; to: Phase } {
  const t = Date.now();
  let s: CoachState = step(initialState(lang), { type: 'START', mode: 'practice', lang, now: t }).state;
  const go = (to: Phase) => {
    if (to === 'ASK_BREATHING') s = step(s, { type: 'INTENT', intent: 'NO', source: 'button', now: t }).state;
    if (to === 'CPR') {
      s = step(s, { type: 'INTENT', intent: 'NOT_BREATHING', source: 'button', now: t }).state;
      s = step(s, { type: 'READY', now: t }).state;
    }
  };
  // The question each answer belongs to; anything else is heard during CPR.
  if (intent === 'BREATHING') go('ASK_BREATHING');
  else if (!['NOT_BREATHING', 'YES', 'NO', 'UNSURE', 'REPEAT'].includes(String(intent))) go('CPR');
  const from = s.phase;
  // The coach only acts on a matched intent; unmatched words are shown, never acted on.
  if (intent) s = step(s, { type: 'INTENT', intent, source: 'voice', now: t + 1000 }).state;
  return { from, to: s.phase };
}

const EXPECT_FLOW: Record<string, Phase> = {
  NOT_BREATHING: 'POSITION',
  BREATHING: 'RECOVERY',
  YES: 'CONSCIOUS',
  NO: 'ASK_BREATHING',
  UNSURE: 'ASK_BREATHING',
  REPEAT: 'ASK_RESPONSIVE',
  TIRED: 'CPR',
  AMBULANCE: 'CONFIRM_AMBULANCE',
  null: 'CPR',
};

async function decode16k(bytes: ArrayBuffer): Promise<Float32Array> {
  // decodeAudioData resamples to the context's rate, which gives the 16 kHz the socket expects.
  const ctx = new OfflineAudioContext(1, 1, 16000);
  const buf = await ctx.decodeAudioData(bytes);
  return buf.getChannelData(0).slice();
}

function addNoise(x: Float32Array): Float32Array {
  let p = 0;
  for (const v of x) p += v * v;
  const rms = Math.sqrt(p / x.length) || 0.05;
  const noise = rms / Math.sqrt(10); // about 10 dB under the voice
  const out = new Float32Array(x.length);
  const beat = Math.round(16000 * (60 / 110));
  for (let i = 0; i < x.length; i++) {
    const click = i % beat < 160 ? Math.sin(i * 0.9) * rms * 0.8 : 0;
    out[i] = x[i]! + (Math.random() * 2 - 1) * noise * 1.7 + click;
  }
  return out;
}

function toPcm16(x: Float32Array): Int16Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i]!));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

async function listen(h: { id: string; token: string }, c: Case, samples: Float32Array) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const q = new URLSearchParams({ id: h.id, token: h.token, lang: c.auto ? 'auto' : c.lang });
  const ws = new WebSocket(`${proto}//${location.host}/api/stt?${q}`);
  ws.binaryType = 'arraybuffer';
  const finals: { text: string; lang: string | null; intent: Intent | null }[] = [];
  let closed = '';
  let opened = false;
  ws.addEventListener('open', () => (opened = true));
  const ready = new Promise<void>((resolve, reject) => {
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; text?: string; lang?: string | null; intent?: Intent | null; error?: string };
      if (m.type === 'ready') resolve();
      if (m.type === 'final' && m.text) finals.push({ text: m.text, lang: m.lang ?? null, intent: m.intent ?? null });
      if (m.type === 'error') closed = `error ${m.error}`;
    };
    ws.onclose = (e) => {
      closed ||= `closed ${e.code}${e.reason ? ` ${e.reason}` : ''}${opened ? '' : ' (never opened)'}`;
      reject(new Error(closed));
    };
  });
  await Promise.race([ready, sleep(8000).then(() => Promise.reject(new Error('no ready in 8 s')))]);
  const pcm = toPcm16(c.noisy ? addNoise(samples) : samples);
  const frame = 1600; // 100 ms, the same frames the microphone worklet sends
  const silence = new Int16Array(frame);
  for (let i = 0; i < 5; i++) {
    ws.send(silence.buffer.slice(0));
    await sleep(100);
  }
  for (let i = 0; i < pcm.length; i += frame) {
    const chunk = new Int16Array(frame);
    chunk.set(pcm.subarray(i, i + frame));
    if (ws.readyState !== WebSocket.OPEN) break;
    ws.send(chunk.buffer);
    await sleep(100);
  }
  // Keep the quiet going so voice-activity detection closes the utterance, as a real room would.
  const until = Date.now() + 6000;
  while (Date.now() < until && ws.readyState === WebSocket.OPEN) {
    ws.send(silence.buffer.slice(0));
    await sleep(100);
    if (finals.length && Date.now() > until - 3500) break;
  }
  ws.close(1000);
  return { finals, closed };
}

export default function SelfTest() {
  const [rows, setRows] = useState<Row[]>(CASES.map((c) => ({ c, status: 'wait' })));
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState('');

  const update = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  async function runVoice() {
    setBusy(true);
    setLog('Creating a practice session…');
    const res = await fetch('/api/incidents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'practice', lang: null }),
    });
    if (!res.ok) {
      setLog(`Could not create a session: ${res.status}`);
      setBusy(false);
      return;
    }
    const h = (await res.json()) as { id: string; token: string };
    const clips = new Map<string, Float32Array>();
    let ttsCalls = 0;
    for (let i = 0; i < CASES.length; i++) {
      const c = CASES[i]!;
      update(i, { status: 'run' });
      try {
        const key = `${c.lang}|${c.text}`;
        let clip = clips.get(key);
        if (!clip) {
          // The server allows 10 voices at once, then 10 a minute.
          if (ttsCalls >= 9) await sleep(6200);
          let r: Response | null = null;
          for (let tries = 0; tries < 4; tries++) {
            r = await fetch(`/api/incidents/${h.id}/tts`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-incident-token': h.token },
              body: JSON.stringify({ text: c.text, lang: c.lang }),
            });
            if (r.status !== 429) break;
            await sleep(7000);
          }
          ttsCalls++;
          if (!r || !r.ok) throw new Error(`voice ${r?.status}`);
          clip = await decode16k(await r.arrayBuffer());
          clips.set(key, clip);
        }
        setLog(`${i + 1}/${CASES.length}: streaming ${(clip.length / 16000).toFixed(1)} s of ${c.lang}${c.auto ? ' (auto)' : ''}${c.noisy ? ' (noisy)' : ''}`);
        const { finals, closed } = await listen(h, c, clip);
        const heard = finals.map((f) => f.text).join(' / ');
        const hit = finals.find((f) => f.intent) ?? finals[0];
        const intent = hit?.intent ?? null;
        const { from, to } = flowFor(c.lang, intent);
        const flowOk = to === EXPECT_FLOW[String(c.want)];
        const langOk = !c.auto || hit?.lang === c.lang;
        const pass = finals.length > 0 && intent === c.want && flowOk && langOk;
        update(i, {
          status: finals.length ? (pass ? 'pass' : 'fail') : 'error',
          heard: heard || '(nothing)',
          lang: hit?.lang ?? null,
          intent,
          flow: `${from} → ${to}`,
          note: finals.length ? (langOk ? '' : 'wrong language') : closed || 'no transcript',
        });
      } catch (err) {
        update(i, { status: 'error', note: (err as Error).message });
      }
    }
    setLog('Voice tests done.');
    setBusy(false);
  }

  async function socketCheck() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const probe = (q: string) =>
      new Promise<string>((resolve) => {
        const t0 = performance.now();
        const ws = new WebSocket(`${proto}//${location.host}/api/stt?${q}`);
        let opened = false;
        const msgs: string[] = [];
        ws.onopen = () => (opened = true);
        ws.onmessage = (e) => {
          msgs.push(String(e.data));
          if (String(e.data).includes('"ready"')) ws.close(1000);
        };
        ws.onclose = (e) =>
          resolve(`opened=${opened} close=${e.code} ${e.reason} after ${Math.round(performance.now() - t0)} ms; messages: ${msgs.join(' ') || 'none'}`);
        setTimeout(() => ws.readyState !== WebSocket.CLOSED && ws.close(), 10000);
      });
    const blocked: string[] = [];
    const onViolation = (e: SecurityPolicyViolationEvent) => blocked.push(`${e.effectiveDirective} blocked ${e.blockedURI}`);
    document.addEventListener('securitypolicyviolation', onViolation);
    setLog('Checking sockets…');
    const bad = await probe('id=nope&token=nope&lang=hi');
    const res = await fetch('/api/incidents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang: 'hi' }) });
    const h = (await res.json()) as { id: string; token: string };
    const good = await probe(new URLSearchParams({ id: h.id, token: h.token, lang: 'hi' }).toString());
    document.removeEventListener('securitypolicyviolation', onViolation);
    setLog(`Bad token: ${bad} | Good token: ${good} | CSP: ${blocked.join(', ') || 'no violations'} | ${navigator.userAgent}`);
  }

  function offlineDrill(lang: Lang) {
    // Cut the coach's network from 20 s to 55 s after launch: enough to reach CPR first.
    const t0 = Date.now();
    const cutFrom = t0 + 20_000;
    const cutTo = t0 + 55_000;
    const real = window.fetch.bind(window);
    const w = window as Window & { __naadiCut?: { from: number; to: number } };
    w.__naadiCut = { from: cutFrom, to: cutTo };
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const now = Date.now();
      if (now >= cutFrom && now < cutTo && /\/api\//.test(url)) return Promise.reject(new TypeError('Failed to fetch (offline drill)'));
      return real(input, init);
    };
    navigate(`/coach?mode=practice&lang=${lang}`);
  }

  const passed = rows.filter((r) => r.status === 'pass').length;
  const failed = rows.filter((r) => r.status === 'fail' || r.status === 'error').length;

  return (
    <main className="selftest" style={{ padding: 16, maxWidth: 1100, margin: '0 auto', color: 'var(--ink)' }}>
      <h1 style={{ fontSize: 28, margin: '8px 0' }}>Naadi self-test</h1>
      <p style={{ opacity: 0.7, margin: '0 0 16px' }}>Test bench for the voice path and the offline queue. Not part of the app.</p>
      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 18 }}>Offline drill</h2>
        <p style={{ opacity: 0.7 }}>Opens a practice coach. Its network drops 20 s after launch and comes back at 55 s.</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {(['hi', 'ta', 'te', 'en'] as Lang[]).map((l) => (
            <button key={l} type="button" className="btn quiet" onClick={() => offlineDrill(l)}>
              Offline drill ({l})
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2 style={{ fontSize: 18 }}>Voice path</h2>
        <button type="button" className="btn quiet" disabled={busy} onClick={() => void socketCheck()}>
          Socket check
        </button>{' '}
        <button type="button" className="btn" disabled={busy} onClick={() => void runVoice()}>
          {busy ? 'Running…' : 'Run voice tests'}
        </button>
        <p id="selftest-summary" style={{ fontFamily: 'var(--mono, monospace)' }}>
          {log} Passed {passed} of {CASES.length}, failed {failed}.
        </p>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left' }}>
              <th>#</th>
              <th>Lang</th>
              <th>Said</th>
              <th>Heard</th>
              <th>Lang heard</th>
              <th>Intent (want)</th>
              <th>Coach</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} style={{ borderTop: '1px solid var(--line, #333)', verticalAlign: 'top' }}>
                <td>{i + 1}</td>
                <td>
                  {r.c.lang}
                  {r.c.auto ? ' auto' : ''}
                  {r.c.noisy ? ' noisy' : ''}
                </td>
                <td>{r.c.text}</td>
                <td>{r.heard ?? ''}</td>
                <td>{r.lang ?? ''}</td>
                <td>
                  {r.intent === undefined ? '' : String(r.intent)} ({String(r.c.want)})
                </td>
                <td>{r.flow ?? ''}</td>
                <td>
                  {r.status.toUpperCase()} {r.note ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
