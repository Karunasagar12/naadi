import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { AgentSession, type AgentStreamEvent } from '../src/agent/session.js';
import { CallBridge, type LiveFormat } from '../src/call/bridge.js';
import { ulawEncode, ulawDecode, bufferToPcm, pcmToBuffer, upsample8to24 } from '../src/call/g711.js';
import { fakeVobiz, type FakeVobiz } from '../src/call/vobiz.js';
import { Operator } from '../src/call/operator.js';
import { fakeSms, type FakeSms } from '../src/call/twilio.js';
import { Store } from '../src/store.js';
import { flush, makeClock } from './clock-util.js';

const LOUD = ulawEncode(new Int16Array(160).fill(12000));
const QUIET = Buffer.alloc(160, 0xff);
const START = JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1' } });
const media = (b: Buffer) => JSON.stringify({ event: 'media', streamId: 'S1', media: { payload: b.toString('base64') } });

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let vobiz: FakeVobiz;
let agent: AgentSession;
let events: AgentStreamEvent[];
let toVobiz: string[];
let vobizClosed: number;
let ended: string[];
let bridge: CallBridge;
let incidentId: string;
let sms: FakeSms;
let lines: string[];

function rig(o: { maxMs?: number; reconnectMs?: number; noVoice?: boolean } = {}) {
  sms = fakeSms();
  lines = [];
  clock = makeClock();
  fake = fakeOpenAI();
  vobiz = fakeVobiz();
  events = [];
  toVobiz = [];
  vobizClosed = 0;
  ended = [];
  incidentId = store.create('practice', 'en').id;
  agent = new AgentSession({ incidentId, lang: 'en', openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers, fixedLines: 'clip' });
  bridge = new CallBridge({
    vobiz,
    openai: fake,
    agent,
    operator: new Operator({ publicUrl: 'https://naadi.example', sms, phone: () => '+919876501234', incidentId, incidentToken: 'tk', linkTimeoutMs: 40_000 }),
    callId: 'C1',
    liveConfig: (format: LiveFormat) => ({ model: 'gpt-live-1.1', audio: { format: format === 'pcmu' ? { type: 'audio/pcmu', rate: 8000 } : { type: 'audio/pcm', rate: 24000 } } }),
    opening: "Naadi emergency coach. Tell me what's happened.",
    sendToVobiz: (t) => void toVobiz.push(t),
    endVobiz: () => void vobizClosed++,
    now: clock.now,
    timers: clock.timers,
    maxMs: o.maxMs ?? 20 * 60_000,
    // most tests are about something else and let long stretches of time pass with no voice: the check is off
    ...(o.noVoice ? {} : { noVoiceMs: 1e12 }),
    reconnectMs: o.reconnectMs ?? 20_000,
    onEnded: (r) => void ended.push(r),
    log: (l) => void lines.push(l),
    tag: 'abc12345',
  });
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-bridge-'));
  store = new Store(dir, 1e12);
  rig();
});
afterEach(() => {
  agent.close();
  rmSync(dir, { recursive: true, force: true });
});
const live = () => fake.liveSockets.at(-1)!;
const plays = () => toVobiz.map((t) => JSON.parse(t)).filter((m) => m.event === 'playAudio');
const clears = () => toVobiz.map((t) => JSON.parse(t)).filter((m) => m.event === 'clearAudio');
async function up(_voice = true) {
  expect(await bridge.start()).toBe(true);
  bridge.onVobizMessage(START);
}
/** Live speaks for `ms` (20 ms frames), then silence frames for `quiet` ms. */
function speak(ms: number) {
  for (let t = 0; t < ms; t += 20) {
    live().emitAudio(LOUD);
    clock.advance(20);
  }
}
function silence(ms: number) {
  for (let t = 0; t < ms; t += 20) {
    live().emitAudio(QUIET);
    clock.advance(20);
  }
}

describe('the call bridge: audio both ways', () => {
  it('opens a Live session for the call in mu-law 8 kHz and starts the agent on it', async () => {
    await up();
    expect(live().session.audio.format).toEqual({ type: 'audio/pcmu', rate: 8000 });
    expect(agent.floor).toBe('call');
    expect(agent.live).toBe(true);
  });

  it('the opening is a hint for the voice\'s own greeting once both the call and Live are up, and the written line only if the voice is silent for 2.5 s', async () => {
    await bridge.start();
    expect(live().sent.some((m) => String(m.content).includes('Naadi emergency coach'))).toBe(false);
    bridge.onVobizMessage(START);
    const hints = live().sent.filter((m) => m.type === 'session.thinking.append' && String(m.content).includes("Naadi emergency coach. Tell me what's happened."));
    expect(hints).toHaveLength(1);
    bridge.onVobizMessage(START);
    expect(live().sent.filter((m) => String(m.content ?? '').includes('Naadi emergency coach'))).toHaveLength(1);
    expect(live().sent.some((m) => m.type === 'session.instructions.append' && String(m.content).includes('Naadi emergency coach'))).toBe(false);
    clock.advance(2600);
    expect(live().sent.some((m) => m.type === 'session.instructions.append' && String(m.content).includes("Read the following exactly") && String(m.content).includes('Naadi emergency coach'))).toBe(true);
  });

  it('forwards each caller frame to Live as input audio, unchanged', async () => {
    await up();
    bridge.onVobizMessage(media(LOUD));
    expect(live().audioIn).toHaveLength(1);
    expect(live().audioIn[0]!.equals(LOUD)).toBe(true);
  });

  it('forwards each Live audio frame to the caller as playAudio on the stream', async () => {
    await up();
    live().emitAudio(LOUD);
    expect(plays()).toHaveLength(1);
    expect(plays()[0]).toMatchObject({ streamId: 'S1', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: LOUD.toString('base64') } });
  });

  it('audio from Live before the stream id is known is dropped, not sent', async () => {
    await bridge.start();
    live().emitAudio(LOUD);
    expect(toVobiz).toHaveLength(0);
  });

  it('malformed frames from the call never throw and are ignored', async () => {
    await up();
    for (const g of ['', 'x', '{}', '{"event":"media"}', '{"event":"media","media":{"payload":5}}', '[1]', 'null']) expect(() => bridge.onVobizMessage(g)).not.toThrow();
    expect(live().audioIn).toHaveLength(0);
    expect(() => live().emitAudio(Buffer.alloc(0))).not.toThrow();
  });

  it('with the PCM fallback: caller audio is upsampled to 24 kHz and Live audio is brought back to mu-law', async () => {
    fake.rejectFormat = 'audio/pcmu';
    await up();
    expect(fake.liveSockets).toHaveLength(2);
    expect(live().session.audio.format).toEqual({ type: 'audio/pcm', rate: 24000 });
    bridge.onVobizMessage(media(LOUD));
    expect(live().audioIn[0]!.length).toBe(960);
    const pcm24 = pcmToBuffer(upsample8to24(ulawDecode(LOUD)));
    live().emitAudio(pcm24);
    const out = Buffer.from(plays()[0].media.payload, 'base64');
    expect(out.length).toBe(160);
    expect(Math.abs(ulawDecode(out)[80]! - 12000)).toBeLessThan(600);
    void bufferToPcm;
  });

  it('when Live refuses both formats the call is ended (no Live session, hang up)', async () => {
    fake.failLive = 2;
    expect(await bridge.start()).toBe(false);
    expect(ended).toEqual(['live_unavailable']);
    expect(vobiz.hangups).toEqual(['C1']);
    expect(agent.floor).toBeNull();
  });
});

describe('mute', () => {
  it('drops Live frames for the time asked and sends one clear at the start', async () => {
    await up();
    const base = clears().length; // the opening line's own request clears the queue once
    bridge.mute(2500);
    expect(clears()).toHaveLength(base + 1);
    expect(clears()[0].streamId).toBe('S1');
    live().emitAudio(LOUD);
    clock.advance(1000);
    bridge.mute(2500); // already muted: no second clear
    live().emitAudio(LOUD);
    expect(plays()).toHaveLength(0);
    expect(clears()).toHaveLength(base + 1);
    clock.advance(3600);
    live().emitAudio(LOUD);
    expect(plays()).toHaveLength(1);
  });

  it('a muted line that was being spoken is not heard to the end', async () => {
    await up();
    const out = bridge.sayFixed('CONFIRM_BREATHING', 'en', Q).then(() => 'ok', (e: Error) => e.message);
    speak(300);
    bridge.mute(2500);
    await flush();
    expect(await out).toBe('muted');
  });
});

const Q = 'Say breathing normally, if they are breathing normally now.';
/** The Live voice's own transcript of what it says: one delta per word. */
function transcript(text: string) {
  for (const w of text.split(' ')) live().emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${Math.random()}` });
}
const outcome = (p: Promise<void>) => p.then(() => 'heard', () => 'not heard');

describe('sayFixed: heard to the end, and it was that line', () => {
  it('resolves 600 ms after the audio goes quiet when the transcript is the line, in full', async () => {
    await up();
    let done = false;
    void bridge.sayFixed('CONFIRM_BREATHING', 'en', Q).then(() => (done = true));
    speak(2400);
    transcript(Q);
    silence(500);
    await flush();
    expect(done).toBe(false);
    silence(200);
    await flush();
    expect(done).toBe(true);
  });

  it('case, punctuation and a few extra or missing words do not matter (80% of the words, in order)', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(2400);
    transcript('okay SAY breathing normally if they are breathing normally');
    silence(700);
    expect(await out).toBe('heard');
  });

  it('other speech instead of the question is not the question: rejected, not played', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(1500);
    transcript('Keep pushing hard and fast, you are doing well.');
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('the question cut off halfway is rejected', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(500);
    transcript('Say breathing normally, if they');
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('loud audio with no transcript at all is not the line', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(1000);
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('words the voice said before the line was requested do not count', async () => {
    await up();
    transcript(Q);
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(1000);
    transcript('Keep pushing.');
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('the words in the right order, not the same words scrambled', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(2400);
    transcript('now they are breathing normally if say normally breathing');
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('works in Hindi too', async () => {
    await up();
    const line = 'क्या वे सामान्य रूप से सांस ले रहे हैं? बोलिए, सामान्य सांस।';
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'hi', line));
    speak(3000);
    transcript('क्या वे सामान्य रूप से सांस ले रहे हैं बोलिए सामान्य सांस');
    silence(700);
    expect(await out).toBe('heard');
  });

  it('rejects if no audio starts within 4 seconds', async () => {
    await up();
    const out = outcome(bridge.sayFixed('START', 'en', 'x'));
    silence(3900);
    await flush();
    let settled = false;
    void out.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    silence(200);
    expect(await out).toBe('not heard');
  });

  it('digital silence from Live does not count as the line starting', async () => {
    await up();
    const out = outcome(bridge.sayFixed('START', 'en', 'x'));
    silence(4100);
    expect(await out).toBe('not heard');
  });

  it('asking for a line clears what the caller was about to hear, so earlier speech is not credited to it', async () => {
    await up();
    speak(500);
    const before = clears().length;
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    expect(clears()).toHaveLength(before + 1);
    speak(500); // the earlier sentence goes on a moment
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('a short loud burst with the whole line only in the transcript is not the line being heard (frames for 70% of its length are needed)', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(500);
    transcript(Q);
    silence(700);
    expect(await out).toBe('not heard');
  });

  it('70% of the expected length (words times 300 ms) is the line: 1.8 s of a 9-word line is not enough, 2.0 s is', async () => {
    await up();
    const short = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(1800);
    transcript(Q);
    silence(700);
    expect(await short).toBe('not heard');
    const enough = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(2000);
    transcript(Q);
    silence(700);
    expect(await enough).toBe('heard');
  });

  it('the words were spoken but a mute dropped the frames: not heard', async () => {
    await up();
    bridge.mute(5000);
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(3000); // dropped, not forwarded
    transcript(Q);
    silence(1200);
    expect(await out).toBe('not heard');
    expect(plays()).toHaveLength(0);
  });

  it('a newer fixed line supersedes the one before it (the queue was cleared for it)', async () => {
    await up();
    const first = bridge.sayFixed('START', 'en', 'Push hard and fast in the centre of the chest.').then(() => 'heard', (e: Error) => e.message);
    void bridge.sayFixed('CONFIRM_BREATHING', 'en', Q).catch(() => {});
    expect(await first).toBe('superseded');
  });
});

describe('the playout clock: heard when the caller hears it, not when the audio arrives (B)', () => {
  const burst = (ms: number) => {
    for (let t = 0; t < ms; t += 20) live().emitAudio(LOUD); // arrives at once, plays over `ms`
  };
  it('3 s of audio arriving in one burst is not "heard" 650 ms later', async () => {
    await up();
    clock.advance(1000);
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    burst(3000);
    transcript(Q);
    let done = false;
    void out.then(() => (done = true));
    clock.advance(700);
    await flush();
    expect(done).toBe(false);
    clock.advance(2000);
    await flush();
    expect(done).toBe(false); // 2.7 s in: still playing
    clock.advance(1000); // 3.7 s: played out at 3.0 s plus 600 ms
    await flush();
    expect(await out).toBe('heard');
  });
  it('a second burst queues behind the first: the clock keeps adding', async () => {
    await up();
    clock.advance(1000);
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    burst(2000);
    burst(2000);
    transcript(Q);
    let done = false;
    void out.then(() => (done = true));
    clock.advance(4500);
    await flush();
    expect(done).toBe(false);
    clock.advance(300);
    await flush();
    expect(await out).toBe('heard');
  });
  it('a mute resets the clock: what was queued is cleared and is not heard', async () => {
    await up();
    clock.advance(1000);
    const out = bridge.sayFixed('CONFIRM_BREATHING', 'en', Q).then(() => 'heard', (e: Error) => e.message);
    burst(3000);
    bridge.mute(2500);
    await flush();
    expect(await out).toBe('muted');
    clock.advance(3000);
    const next = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(2200);
    transcript(Q);
    silence(700);
    expect(await next).toBe('heard'); // new line, clean clock
  });
  it('a stall mid-line, with half the words said, is not the line', async () => {
    await up();
    const out = outcome(bridge.sayFixed('CONFIRM_BREATHING', 'en', Q));
    speak(600);
    transcript('Say breathing normally, if they');
    silence(1500); // the voice stalls
    speak(600);
    expect(await out).toBe('not heard');
  });
});

describe('a stream with no valid start (4)', () => {
  const media2 = (n = 1) => {
    for (let i = 0; i < n; i++) bridge.onVobizMessage(media(LOUD));
  };
  it('media before the start event: the first frame begins the stream (no waiting for a start), and a later start changes nothing', async () => {
    await bridge.start();
    media2(5);
    expect(live().audioIn).toHaveLength(5);
    bridge.onVobizMessage(START);
    media2(1);
    expect(live().audioIn).toHaveLength(6);
    expect(lines.filter((l) => /stream_started/.test(l))).toHaveLength(1);
  });
  it('a start for another call does not count, and nothing is forwarded', async () => {
    await bridge.start();
    bridge.onVobizMessage(JSON.stringify({ event: 'start', start: { callId: 'OTHER', streamId: 'X' } }));
    media2(3);
    expect(live().audioIn).toHaveLength(0);
    expect(ended).toEqual(['call_mismatch']);
  });
  it('media with no start at all is bridged anyway (default format, the call id we issued); only 10 s with neither a start nor a frame ends the call', async () => {
    await bridge.start();
    clock.advance(9000);
    expect(ended).toEqual([]);
    media2(3);
    expect(live().audioIn.length).toBeGreaterThan(0);
    expect(lines.some((l) => l.includes('stream_started_without_start format=unknown'))).toBe(true);
    clock.advance(5000);
    expect(ended).toEqual([]);
  });
  it('no start and no frame in 30 s: the socket state is logged, then the socket is closed and the slot freed', async () => {
    await bridge.start();
    clock.advance(29_900);
    expect(ended).toEqual([]);
    clock.advance(200);
    expect(ended).toEqual(['no_start']);
    expect(vobizClosed).toBe(1);
    expect(live().closed).toBe(true);
    expect(agent.live).toBe(false);
  });
  it('a start in time cancels it', async () => {
    await bridge.start();
    clock.advance(1500);
    bridge.onVobizMessage(START);
    clock.advance(60_000);
    expect(ended).toEqual([]);
  });
});

describe('a call with no voice (C)', () => {
  beforeEach(() => rig({ noVoice: true }));
  it('the opening is asked through sayFixed, and a voice must be heard within 6 s of the stream starting', async () => {
    await up(false);
    clock.advance(5900);
    expect(ended).toEqual([]);
    clock.advance(200);
    expect(ended).toEqual(['no_voice']);
    expect(vobiz.hangups).toEqual(['C1']);
    expect(agent.ledgerLog.some((e) => e.summary.includes('no_voice'))).toBe(true);
  });
  it('the caller saying hello does not keep it alive', async () => {
    await up(false);
    for (let i = 0; i < 5; i++) {
      live().emit({ type: 'session.input_transcript.delta', delta: ' hello', event_id: `h${i}` });
      clock.advance(1000);
    }
    clock.advance(1100);
    expect(ended).toEqual(['no_voice']);
  });
  it('a voice heard in time cancels it', async () => {
    await up(false);
    clock.advance(2000);
    live().emitAudio(LOUD);
    clock.advance(30_000);
    expect(ended).toEqual([]);
  });
  it('digital silence is not a voice', async () => {
    await up(false);
    for (let i = 0; i < 400; i++) {
      live().emitAudio(QUIET);
      clock.advance(20);
    }
    expect(ended).toEqual(['no_voice']);
  });
  it('after a reconnect a voice must be heard within 6 s too', async () => {
    await up();
    live().emitAudio(LOUD);
    clock.advance(20);
    live().drop();
    await flush();
    expect(agent.live).toBe(true);
    clock.advance(5900);
    expect(ended).toEqual([]);
    clock.advance(200);
    expect(ended).toEqual(['no_voice']);
  });
  it('before a call-cap hangup during compressions, one closing line is spoken first', async () => {
    rig({ maxMs: 60_000, noVoice: false });
    await up();
    fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.92 }); // the situation check says emergency
    live().emit({ type: 'session.input_transcript.delta', delta: ' he collapsed', event_id: 'a' });
    clock.advance(800);
    live().emit({ type: 'session.delegation.created', delegation: { id: 'd1', type: 'delegation', target: 'responses' } });
    live().emit({ type: 'response.event', delegation_id: 'd1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'start_compressions', arguments: '{}' } } });
    await flush();
    expect(agent.agentState.coach.beatOn).toBe(true);
    clock.advance(51_500);
    expect(live().sent.some((m) => String(m.content ?? '').includes('Keep pushing. Call back if you need me.'))).toBe(true);
    expect(ended).toEqual([]);
    speak(1500);
    silence(700);
    await flush();
    expect(ended).toEqual(['time_limit']);
    expect(vobiz.hangups).toEqual(['C1']);
  });
  it('without compressions there is no closing line, just the hangup at the limit', async () => {
    rig({ maxMs: 60_000, noVoice: false });
    await up();
    clock.advance(55_000);
    expect(live().sent.some((m) => String(m.content ?? '').includes('Call back'))).toBe(false);
    clock.advance(6000);
    expect(ended).toEqual(['time_limit']);
  });
});

describe('the call dropping with compressions running and no screen', () => {
  async function pushing() {
    await up();
    fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.92 }); // the situation check says emergency
    live().emit({ type: 'session.input_transcript.delta', delta: ' he collapsed', event_id: 'a' });
    clock.advance(800);
    live().emit({ type: 'session.delegation.created', delegation: { id: 'd1', type: 'delegation', target: 'responses' } });
    live().emit({ type: 'response.event', delegation_id: 'd1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'start_compressions', arguments: '{}' } } });
    await flush();
    expect(agent.agentState.coach.beatOn).toBe(true);
  }
  it('the caller hanging up: the link is texted at once with a call-dropped line, the count runs on', async () => {
    await pushing();
    bridge.onVobizClosed();
    await flush();
    expect(sms.sent).toHaveLength(2); // the link texted when the emergency was established, then the dropped-call text
    expect(sms.sent.at(-1)!.body).toMatch(/^Call dropped\. Open: https:\/\/naadi\.example\/coach2#i=/);
    expect(agent.agentState.coach.beatOn).toBe(true);
    expect(agent.ledgerLog.some((e) => e.summary.startsWith('call_dropped'))).toBe(true);
  });
  it('Live lost and not coming back: the same', async () => {
    await pushing();
    fake.failLive = 5;
    live().drop();
    await flush();
    expect(ended).toEqual(['agent_lost_on_call']);
    expect(sms.sent.filter((m) => m.body.startsWith('Call dropped.'))).toHaveLength(1);
  });
  it('the call cap: the same', async () => {
    await pushing();
    clock.advance(25 * 60_000);
    expect(sms.sent.filter((m) => m.body.startsWith('Call dropped.'))).toHaveLength(1);
  });
  it('a handover is not a drop', async () => {
    await pushing();
    await agent.prepareWeb('OFFER');
    await agent.takeFloorForWeb();
    const p = bridge.closeWithLine('bye', 1000);
    clock.advance(1100);
    await p;
    await flush();
    expect(sms.sent).toHaveLength(1); // only the early link: a handover sends no dropped-call text
    expect(sms.sent[0]!.body).not.toMatch(/^Call dropped/);
  });
});

describe('the call ending and Live failing', () => {
  it('the caller hanging up ends the Live session and keeps the incident state for a web join', async () => {
    await up();
    bridge.onVobizMessage(START);
    // compressions running
    fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.92 }); // the situation check says emergency
    live().emit({ type: 'session.input_transcript.delta', delta: ' he collapsed', event_id: 'a' });
    clock.advance(800);
    live().emit({ type: 'session.delegation.created', delegation: { id: 'd1', type: 'delegation', target: 'responses' } });
    live().emit({ type: 'response.event', delegation_id: 'd1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'start_compressions', arguments: '{}' } } });
    await flush();
    expect(agent.agentState.coach.beatOn).toBe(true);
    bridge.onVobizClosed();
    expect(live().sent.some((m) => m.type === 'session.close')).toBe(true);
    expect(live().closed).toBe(true);
    expect(agent.live).toBe(false);
    expect(agent.isClosed).toBe(false);
    expect(agent.agentState.coach.beatOn).toBe(true);
    expect(ended).toEqual(['call_closed']);
    expect(vobiz.hangups).toEqual([]); // the call is already over: nothing to hang up
  });

  it('Live dropping: the call stays up, Live is reopened once, and the agent carries on', async () => {
    await up();
    live().drop();
    expect(vobiz.hangups).toEqual([]);
    await flush();
    expect(fake.liveSockets).toHaveLength(2);
    expect(agent.live).toBe(true);
    expect(agent.floor).toBe('call');
    expect(ended).toEqual([]);
    // audio flows again on the new socket
    bridge.onVobizMessage(media(LOUD));
    expect(live().audioIn).toHaveLength(1);
    live().emitAudio(LOUD);
    expect(plays()).toHaveLength(1);
  });

  it('Live dropping and not coming back within 20 s: the incident records agent_lost_on_call and the call is hung up', async () => {
    await up();
    fake.failLive = 5;
    live().drop();
    await flush();
    expect(vobiz.hangups).toEqual(['C1']);
    expect(ended).toEqual(['agent_lost_on_call']);
    expect(agent.ledgerLog.some((e) => e.summary.includes('agent_lost_on_call'))).toBe(true);
  });

  it('a reconnect that never answers is cut at the 20 second deadline', async () => {
    await up();
    fake.connectLive = () => ({ ready: new Promise(() => {}), send() {}, sendAudio() {}, close() {}, onEvent() {}, onAudio() {}, onClose() {} });
    live().drop();
    clock.advance(19_000);
    await flush();
    expect(vobiz.hangups).toEqual([]);
    clock.advance(1500);
    await flush();
    expect(vobiz.hangups).toEqual(['C1']);
    expect(ended).toEqual(['agent_lost_on_call']);
  });

  it('the call cap ends the call: Live closed, Vobiz hung up', async () => {
    rig({ maxMs: 60_000 });
    await up();
    clock.advance(61_000);
    expect(vobiz.hangups).toEqual(['C1']);
    expect(ended).toEqual(['time_limit']);
    expect(vobizClosed).toBe(1);
  });

  it('ending is idempotent and a failed hangup call does not throw', async () => {
    vobiz.failHangup = true;
    await up();
    bridge.end('done');
    bridge.end('done');
    bridge.onVobizClosed();
    await flush();
    expect(vobiz.hangups).toEqual(['C1']);
    expect(ended).toEqual(['done']);
  });

  it('the closing line is spoken through Live, then the call is hung up once it was heard', async () => {
    await up();
    const done = bridge.closeWithLine('The screen is taking over now. Keep pushing.', 8000);
    expect(live().sent.some((m) => String(m.content).includes('The screen is taking over now. Keep pushing.'))).toBe(true);
    speak(1500);
    silence(700);
    await done;
    expect(vobiz.hangups).toEqual(['C1']);
    expect(ended).toEqual(['handover']);
  });

  it('the closing line is cut off at its time limit if it is never heard', async () => {
    await up();
    const done = bridge.closeWithLine('bye', 3000);
    silence(3100);
    await done;
    expect(vobiz.hangups).toEqual(['C1']);
  });
});


describe('call events in the log: one INFO line each, with the call\'s short id, and nothing the caller said', () => {
  const caller = (ms: number, buf = LOUD) => {
    for (let t = 0; t < ms; t += 20) {
      bridge.onVobizMessage(media(buf));
      clock.advance(20);
    }
  };
  const callerQuiet = (ms: number) => caller(ms, QUIET);

  it('stream_started, live_ready, first_operator_audio, then ended with the reason and the seconds', async () => {
    expect(await bridge.start()).toBe(true);
    clock.advance(300);
    bridge.onVobizMessage(START);
    clock.advance(1000);
    live().emitAudio(LOUD);
    clock.advance(4000);
    bridge.end('operator_ended');
    expect(lines).toEqual([
      'call abc12345 socket_message n=1 event=start top=[event,start] start=[callId,streamId] mediaFormat=undefined',
      'call abc12345 stream_started format=unknown encoding=none rate=0 decoded_as=mulaw ids=vobiz',
      'call abc12345 first_operator_audio ms=1000',
      'call abc12345 inbound_audio_total frames=0 bytes=0 first_frame_bytes=0 max_peak_pct=0 decoded_as=mulaw rate=8000',
      'call abc12345 ended reason=operator_ended total_s=5',
    ]);
  });

  it('a caller turn: its length, the time until the operator began to reply, and whether it was live or a fallback line', async () => {
    await up();
    live().emitAudio(LOUD); // the opening
    clock.advance(40);
    silence(1500);
    caller(1000);
    callerQuiet(900); // the turn ends 700 ms after the last loud frame
    clock.advance(300);
    live().emitAudio(LOUD);
    const t1 = lines.find((l) => l.includes('caller_turn'))!;
    expect(t1).toMatch(/^call abc12345 caller_turn dur_ms=9\d\d reply_ms=\d+ reply=live$/);
    caller(500);
    callerQuiet(900);
    bridge.noteFallback();
    clock.advance(100);
    live().emitAudio(LOUD);
    expect(lines.filter((l) => l.includes('caller_turn'))[1]).toContain('reply=fallback');
    caller(500);
    callerQuiet(800);
    clock.advance(100);
    live().emitAudio(LOUD);
    expect(lines.filter((l) => l.includes('caller_turn'))[2]).toContain('reply=live');
  });

  it('a turn that began before the operator replied to the last one has no reply', async () => {
    await up();
    caller(600);
    callerQuiet(900);
    caller(400);
    expect(lines.some((l) => /caller_turn dur_ms=\d+ reply_ms=none reply=none/.test(l))).toBe(true);
  });

  it('log lines carry no caller words, no phone number and no call id', async () => {
    await up();
    live().emitAudio(LOUD);
    live().emit({ type: 'session.output_transcript.delta', delta: ' he is not breathing 9198765' });
    clock.advance(5000);
    bridge.end('call_closed');
    for (const l of lines) expect(l).not.toMatch(/breathing|9198|C1\b/);
  });

  it('barge-in: sustained caller speech over operator audio still queued clears it at Vobiz', async () => {
    await up();
    for (let i = 0; i < 100; i++) live().emitAudio(LOUD); // 2 s of audio streamed ahead of real time
    const before = clears().length;
    caller(400);
    expect(clears().length).toBe(before + 1);
    expect(lines).toContain('call abc12345 barge_in');
    // frames of the old reply still in flight are dropped for a moment, newer ones are heard again
    const n = plays().length;
    live().emitAudio(LOUD);
    expect(plays().length).toBe(n);
    clock.advance(400);
    live().emitAudio(LOUD);
    expect(plays().length).toBe(n + 1);
  });

  it('a quiet caller (line noise below the speech level) never barges in', async () => {
    await up();
    for (let i = 0; i < 100; i++) live().emitAudio(LOUD);
    caller(1000, ulawEncode(new Int16Array(160).fill(300)));
    expect(lines).not.toContain('call abc12345 barge_in');
  });
});

describe('what Vobiz really sends: the start event\'s mediaFormat decides how the caller\'s frames are read', () => {
  const startWith = (mf: object) => JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: mf } });
  const l16 = (rate: number, ms: number, amp = 12000) => {
    const n = (rate * ms) / 1000;
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
    return b;
  };
  const mediaOf = (b: Buffer) => media(b);

  it('L16 at 16 kHz is converted to 8 kHz mu-law before it reaches Live (decoded as u-law it would be noise)', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(startWith({ encoding: 'audio/x-l16', sampleRate: 16000 }));
    bridge.onVobizMessage(mediaOf(l16(16000, 20)));
    const sent = live().audioIn.at(-1)!;
    expect(sent.length).toBe(160); // 20 ms of 8 kHz mu-law
    const back = ulawDecode(sent);
    expect(Math.max(...back.map(Math.abs))).toBeGreaterThan(9000); // the tone, not noise or silence
    expect(lines.some((l) => l === 'call abc12345 stream_started format=declared encoding=audio_x-l16 rate=16000 decoded_as=l16 ids=vobiz')).toBe(true);
  });

  it('L16 at 8 kHz works the same, and mu-law is passed through untouched', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(startWith({ encoding: 'audio/x-l16', sampleRate: 8000 }));
    bridge.onVobizMessage(mediaOf(l16(8000, 20)));
    expect(live().audioIn.at(-1)!.length).toBe(160);
    bridge.onVobizMessage(mediaOf(LOUD));
    // (still decoded as L16 on this stream: 160 bytes are 80 samples)
    expect(live().audioIn.at(-1)!.length).toBe(80);
  });

  it('declared mu-law is passed through byte for byte', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(startWith({ encoding: 'audio/x-mulaw', sampleRate: 8000 }));
    bridge.onVobizMessage(mediaOf(LOUD));
    expect(live().audioIn.at(-1)!.equals(LOUD)).toBe(true);
  });

  it('no declared format: a 320-byte frame is taken as 8 kHz L16, a 160-byte frame as mu-law', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(START);
    bridge.onVobizMessage(mediaOf(l16(8000, 20)));
    expect(live().audioIn.at(-1)!.length).toBe(160);
    expect(lines.some((l) => l.includes('decoded_as=l16'))).toBe(true);
  });

  it('logs how many inbound frames and bytes arrived, the first frame size and the peak, at 3 s and at the end', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(startWith({ encoding: 'audio/x-mulaw', sampleRate: 8000 }));
    for (let i = 0; i < 200; i++) {
      bridge.onVobizMessage(media(LOUD));
      clock.advance(20);
    }
    expect(lines.some((l) => /inbound_audio_3s frames=1\d\d bytes=\d+ first_frame_bytes=160 max_peak_pct=\d+ decoded_as=mulaw rate=8000/.test(l))).toBe(true);
    bridge.end('call_closed');
    expect(lines.some((l) => /inbound_audio_total frames=200 bytes=32000/.test(l))).toBe(true);
  });
});

describe('the caller never hears long silence before compressions start', () => {
  const caller = (ms: number, buf = LOUD) => {
    for (let t = 0; t < ms; t += 20) {
      bridge.onVobizMessage(media(buf));
      clock.advance(20);
    }
  };
  const readsOf = () => live().sent.filter((m) => m.type === 'session.instructions.append' && String(m.content).includes('Read the following exactly')).map((m) => String(m.content));

  it('after the greeting, 6 s with nothing heard: the operator asks the first question itself, then "still here" while it goes on', async () => {
    await up();
    live().emitAudio(LOUD); // the greeting
    clock.advance(40);
    for (let t = 0; t < 5500; t += 20) clock.advance(20);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(0);
    for (let t = 0; t < 1500; t += 20) clock.advance(20);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(1);
    expect(lines.some((l) => l.includes('silence_prompt n=1 after=no_turn'))).toBe(true);
    for (let t = 0; t < 12_000; t += 20) clock.advance(20);
    expect(readsOf().some((c) => c.includes("I'm still here"))).toBe(true);
    expect(readsOf().length).toBeLessThanOrEqual(5); // bounded
  });

  it('a caller turn the voice did not answer within 2.5 s: the written line is read', async () => {
    await up();
    live().emitAudio(LOUD);
    clock.advance(40);
    silence(300);
    caller(600);
    for (let t = 0; t < 1400; t += 20) bridge.onVobizMessage(media(QUIET)), clock.advance(20);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(0);
    for (let t = 0; t < 2400; t += 20) clock.advance(20);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(1);
    expect(lines.some((l) => l.includes('after=caller_turn'))).toBe(true);
  });

  it('when the voice does reply in time, nothing is read', async () => {
    await up();
    live().emitAudio(LOUD);
    clock.advance(40);
    caller(600);
    for (let t = 0; t < 900; t += 20) bridge.onVobizMessage(media(QUIET)), clock.advance(20);
    live().emitAudio(LOUD);
    speak(1500);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(0);
  });

  it('never once compressions are running', async () => {
    await up();
    live().emitAudio(LOUD);
    (agent as any).agent = { ...(agent as any).agent, coach: { ...(agent as any).agent.coach, beatOn: true } };
    for (let t = 0; t < 20_000; t += 20) clock.advance(20);
    expect(readsOf().filter((c) => c.includes('Is someone hurt'))).toHaveLength(0);
  });

  it('a caller "turn" that never ends (steady line noise) does not keep the operator from speaking up', async () => {
    await up();
    live().emitAudio(LOUD);
    clock.advance(40);
    caller(14_000); // loud noise, never a pause
    caller(8000);
    expect(readsOf().some((c) => c.includes('Is someone hurt') || c.includes("I'm still here"))).toBe(true);
  });

  it('the caller being heard does not start the machine, with or without a transcript; a turn with no words logs transcript_missing', async () => {
    await up();
    live().emitAudio(LOUD);
    expect(agent.agentState.coach.phase).toBe('IDLE');
    caller(600);
    for (let t = 0; t < 900; t += 20) bridge.onVobizMessage(media(QUIET)), clock.advance(20);
    expect(agent.agentState.coach.phase).toBe('IDLE'); // a sound is not an emergency
    for (let t = 0; t < 40_000; t += 100) clock.advance(100); // nor is silence from the transcriber: the operator asks, then says it cannot hear
    expect(agent.agentState.coach.phase).toBe('IDLE');
    expect(lines.some((l) => l.includes('transcript_missing'))).toBe(true);
  });
});


describe('a start event is a start, whatever else it carries (PR #56 regression: the call was hung up as no_start)', () => {
  const OLD_START = JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1' } }); // the pre-#56 fake start, from the old tests
  const REAL_DOC_START = JSON.stringify({ sequenceNumber: 0, event: 'start', start: { callId: 'C1', streamId: 'S1', accountId: 'A', tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-l16', sampleRate: 16000 } }, extra_headers: '{}' });
  const up2 = async (start: string) => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(start);
  };

  it('the old fake start event still starts the call, and the first greeting goes out', async () => {
    await up2(OLD_START);
    expect(lines.some((l) => l.includes('stream_started format=unknown'))).toBe(true);
    expect(live().sent.some((m) => m.type === 'session.thinking.append')).toBe(true);
  });

  const shapes: Array<[string, object]> = [
    ['no ids at all', { event: 'start', start: {} }],
    ['no start object', { event: 'start' }],
    ['mediaFormat null', { event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: null } }],
    ['mediaFormat a string', { event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: 'mulaw' } }],
    ['mediaFormat empty', { event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: {} } }],
    ['sampleRate a string', { event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: '8000' } } }],
    ['PascalCase ids', { event: 'start', start: { CallUUID: 'C1', StreamId: 'S1' } }],
    ['snake_case ids', { event: 'start', start: { call_id: 'C1', stream_id: 'S1', media_format: { Encoding: 'MULAW', sample_rate: 8000 } } }],
    ['upper-case event name', { event: 'START', start: { callId: 'C1', streamId: 'S1' } }],
    ['ids at the top level', { event: 'start', callId: 'C1', streamId: 'S1' }],
    ['numeric ids', { event: 'start', start: { callId: 1, streamId: 2 } }],
  ];
  for (const [name, ev] of shapes) {
    it(`accepts: ${name}`, async () => {
      await up2(JSON.stringify(ev));
      expect(lines.some((l) => /stream_started/.test(l))).toBe(true);
      expect(ended).toEqual([]);
      bridge.onVobizMessage(media(LOUD));
      expect(live().audioIn.length).toBe(1);
    });
  }

  it('a start for another call is still refused', async () => {
    await up2(JSON.stringify({ event: 'start', start: { callId: 'OTHER', streamId: 'S9' } }));
    expect(ended).toEqual(['call_mismatch']);
  });

  it('with no streamId from Vobiz, the audio we send back carries the call id we issued', async () => {
    await up2(JSON.stringify({ event: 'start', start: {} }));
    live().emitAudio(LOUD);
    expect(plays().length).toBeGreaterThan(0);
    expect(plays()[0].streamId).toBe('C1');
  });

  it('logs the shape of the first three messages only, with no values', async () => {
    await up2(REAL_DOC_START);
    for (let i = 0; i < 5; i++) bridge.onVobizMessage(media(LOUD));
    const shapes = lines.filter((l) => l.includes('socket_message'));
    expect(shapes).toHaveLength(3);
    expect(shapes[0]).toBe('call abc12345 socket_message n=1 event=start top=[event,extra_headers,sequenceNumber,start] start=[accountId,callId,mediaFormat,streamId,tracks] mediaFormat=[encoding:string(11),sampleRate:number]');
    expect(shapes[1]).toContain('event=media top=[event,media,streamId] media=[payload:string(');
    for (const l of shapes) expect(l).not.toMatch(/C1|S1|audio_x|inbound|16000/);
  });
});

describe('the format backstop: a wrong declaration is caught from the audio itself', () => {
  const l16tone = (rate: number, ms: number) => {
    const n = (rate * ms) / 1000;
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 300 * i) / rate)), i * 2);
    return b;
  };
  it('declared mu-law but 640-byte frames of 16 kHz L16: after about a second it switches and logs it', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
    for (let i = 0; i < 60; i++) {
      bridge.onVobizMessage(media(l16tone(16000, 20)));
      clock.advance(20);
    }
    expect(lines.some((l) => /inbound_format_switched from=mulaw to=l16 rate=16000/.test(l))).toBe(true);
    expect(live().audioIn.at(-1)!.length).toBe(160); // now 8 kHz mu-law again
    expect(Math.max(...ulawDecode(live().audioIn.at(-1)!).map(Math.abs))).toBeGreaterThan(6000);
  });
  it('correctly declared mu-law is never switched', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1', mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
    for (let i = 0; i < 80; i++) {
      bridge.onVobizMessage(media(LOUD));
      clock.advance(20);
    }
    expect(lines.some((l) => l.includes('inbound_format_switched'))).toBe(false);
  });
  it('no declared format and 640-byte frames: taken as 16 kHz L16 at once', async () => {
    expect(await bridge.start()).toBe(true);
    bridge.onVobizMessage(JSON.stringify({ event: 'start', start: { callId: 'C1', streamId: 'S1' } }));
    bridge.onVobizMessage(media(l16tone(16000, 20)));
    expect(live().audioIn.at(-1)!.length).toBe(160);
    expect(lines.some((l) => /inbound_format_inferred decoded_as=l16 rate=16000/.test(l))).toBe(true);
  });
});
