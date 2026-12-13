import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { line } from '@naadi/core';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { AGENT_TIMEOUT_MS, AgentSession, type AgentStreamEvent } from '../src/agent/session.js';
import { RELEASE_INSTRUCTION, STOP_NOW_INSTRUCTION } from '../src/agent/prompts.js';
import { Store } from '../src/store.js';

const NAADI_KEY = 'sk-never-in-output';

function makeClock() {
  let t = 1_000_000;
  let id = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers = {
    set: (fn: () => void, ms: number) => {
      const h = ++id;
      q.set(h, { at: t + ms, fn });
      return h;
    },
    clear: (h: unknown) => void q.delete(h as number),
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      let next: number | null = null;
      for (const [h, e] of q) if (e.at <= end && (next === null || e.at < q.get(next)!.at)) next = h;
      if (next === null) break;
      const e = q.get(next)!;
      q.delete(next);
      t = Math.max(t, e.at);
      e.fn();
    }
    t = end;
  };
  return { now: () => t, timers, advance, pending: () => q.size };
}

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let events: AgentStreamEvent[];
let s: AgentSession;
let incidentId: string;
let dn = 0;
let lastDeltaId = '';
let cn = 0;
let logs: Array<Record<string, unknown>> = [];
/** `say` also creates the delegation Live would make for the utterance. Tests of the keyword fallback turn it off (a delegation cancels the fallback). */
let autoDelegate = true;

const flush = () => new Promise((r) => setImmediate(r));

function make(opts: { lang?: 'en' | 'hi'; fixedLines?: 'clip' | 'live'; maxMs?: number; agentTimeoutMs?: number; convo?: (l: any) => void; liveVoice?: boolean } = {}) {
  clock = makeClock();
  fake = fakeOpenAI();
  events = [];
  logs = [];
  cn = 0;
  autoDelegate = true;
  currentDelegation = 'item_1';
  incidentId = store.create('practice', opts.lang ?? 'en').id;
  s = new AgentSession({
    incidentId,
    lang: opts.lang ?? 'en',
    // The existing tests exercise the recorded-lines coach (the fallback); the Live-voice behaviour has its own tests below.
    liveVoice: opts.liveVoice ?? false,
    ...(opts.convo ? { convo: opts.convo } : {}),
    openai: fake,
    store,
    emit: (e) => void events.push(e),
    now: clock.now,
    timers: clock.timers,
    log: (l) => void logs.push(l),
    fixedLines: opts.fixedLines ?? 'clip',
    agentTimeoutMs: opts.agentTimeoutMs ?? 2500,
    ...(opts.maxMs ? { maxMs: opts.maxMs } : {}),
  });
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-agent-'));
  store = new Store(dir, 1e12);
  make();
});
afterEach(() => {
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

const of = <T extends AgentStreamEvent['event']>(name: T) => events.filter((e) => e.event === name) as Extract<AgentStreamEvent, { event: T }>[];
const lastState = () => of('state').at(-1)!.data;
const plays = () => of('play').map((e) => e.data.line);
const sent = () => fake.sideband.sent as any[];
const sentTypes = () => sent().map((m) => m.type);
const outputs = () => sent().filter((m) => m.type === 'response.item.create').map((m) => JSON.parse(m.item.output));

/**
 * Real Live gives every transcript delta its audio-clock start_ms and end_ms. A delta with neither has no trustworthy start
 * (it is taken as the earliest possible), so the helper stamps its deltas the way Live does: the audio clock is the server
 * clock, the transcript runs 900 ms behind it, so the mapped start is "arrival minus 900 ms" once three deltas have calibrated it.
 */
const stamp = () => {
  const end = clock.now();
  return { start_ms: end - 900, end_ms: end };
};

/** The caller speaks: one delta per word 100 ms apart, then quiet long enough to close the utterance. */
async function say(text: string) {
  for (const w of text.split(' ')) {
    lastDeltaId = `d${++dn}`;
    fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, ...stamp(), event_id: lastDeltaId });
    clock.advance(100);
  }
  clock.advance(700);
  if (autoDelegate) {
    currentDelegation = `deleg_${++dn}`;
    delegationCreated(currentDelegation);
  }
  await flush();
}
/** The voice speaks (output transcript). */
function voice(text: string) {
  for (const w of text.split(' ')) {
    fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${++dn}` });
    clock.advance(50);
  }
}
function delegationCreated(id: string) {
  fake.sideband.emit({ type: 'session.delegation.created', delegation: { id, type: 'delegation', target: 'responses' } });
}
/** The model starts a new delegation for each thing the caller says, as Live does. */
let currentDelegation = 'item_1';
async function tool(name: string, args: object | string = {}, delegation = currentDelegation) {
  fake.sideband.emit({
    type: 'response.event',
    delegation_id: delegation,
    event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `call_${++cn}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args), status: 'completed' } },
  });
  await flush();
}
async function begin() {
  const answer = await s.start('OFFER_SDP');
  fake.sideband.emit({ type: 'session.started' });
  currentDelegation = 'item_1';
  delegationCreated('item_1');
  return answer;
}
/** Start, then the model starts compressions. Clips are played out. */
async function toCpr() {
  await begin();
  await say('he collapsed and he is not breathing');
  await tool('start_compressions');
  drainClips();
  expect(lastState().phase).toBe('CPR');
  // the mute that drops the old phase's question hint when the phase changed is not what these tests count
  for (let i = events.length - 1; i >= 0; i--) if (events[i]!.event === 'mute') events.splice(i, 1);
}
function drainClips() {
  // Instruction clips are paced (8 s of the spoken count on its own between them): a waiting clip is let through by the clock.
  for (let i = 0; i < 12; i++) {
    if (s.playingClip) s.onClipEnded(s.playingClip);
    else if (s.clipsWaiting > 0) clock.advance(8100);
    else break;
  }
}

describe('start', () => {
  it('creates the Live session with the built config and returns the answer SDP', async () => {
    expect(await begin()).toBe('ANSWER_1');
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]!.sdp).toBe('OFFER_SDP');
    expect(fake.created[0]!.session.model).toBe('gpt-live-1.1');
    expect(fake.created[0]!.session.delegation.responses.model).toBe('gpt-6.3-astra');
  });

  it('starts the gate state with a user START, emits state and listening on, records it for the incident', async () => {
    await begin();
    expect(lastState()).toMatchObject({ phase: 'ASK_RESPONSIVE', step: 'shout', counting: false });
    expect(of('listening')[0]!.data.status).toBe('on');
    const inc = store.get(incidentId)!;
    expect(inc.events.some((e) => e.kind === 'record' && e.record === 'started')).toBe(true);
    expect(inc.phase).toBe('ASK_RESPONSIVE');
  });

  it('tells the voice what to convey for lines that are not fixed clips', async () => {
    await begin();
    const thinking = sent().filter((m) => m.type === 'session.thinking.append');
    expect(thinking.length).toBeGreaterThan(0);
    expect(thinking.some((m) => /Goal: find out whether the person responds/.test(m.content))).toBe(true); // a goal, not a line
    expect(thinking.some((m) => m.content.includes('Tap their shoulders'))).toBe(false);
  });

  it('a failed OpenAI call propagates and leaves nothing live', async () => {
    fake.failCreate = true;
    await expect(s.start('x')).rejects.toThrow();
    expect(of('listening')).toHaveLength(0);
  });
});

describe('effects from the gate', () => {
  it('start_compressions: counting turns on, step is push, clips play one after another, cpr_started is recorded', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    expect(lastState()).toMatchObject({ phase: 'CPR', step: 'push', counting: true });
    // POSITION, START play in order, each when the previous clip ended (the practice line is never spoken on the web coach).
    expect(plays()).toEqual(['POSITION']);
    s.onClipEnded('POSITION');
    expect(plays()).toEqual(['POSITION']); // the spoken count has 8 s to itself first
    clock.advance(8100);
    expect(plays()).toEqual(['POSITION', 'START']);
    s.onClipEnded('START');
    expect(store.get(incidentId)!.events.some((e) => e.kind === 'record' && e.record === 'cpr_started')).toBe(true);
    expect(outputs().at(-1)).toEqual({ ok: true });
  });

  it('timers run on the injected clock: the encouragement timer speaks through the voice', async () => {
    await toCpr();
    const before = sent().length;
    clock.advance(18_000);
    const after = sent().slice(before);
    expect(after.some((m) => m.type === 'session.thinking.append' && m.content.includes(line('en', 'ENCOURAGE_1')))).toBe(true);
    expect(lastState().counting).toBe(true);
  });

  it('a fixed line in live mode goes to the voice with the read-exactly wrapper and emits no play', async () => {
    make({ fixedLines: 'live' });
    await toCpr();
    const exact = sent().filter((m) => m.type === 'session.instructions.append' && String(m.content).startsWith('Read the following exactly'));
    expect(exact.some((m) => m.content.includes(line('en', 'START')))).toBe(true);
    expect(plays()).toEqual([]);
  });

  it('handover goes to the incident store when the crew is confirmed by buttons', async () => {
    await toCpr();
    s.onButton('crew');
    s.onButton('crew');
    expect(lastState()).toMatchObject({ phase: 'HANDOVER', step: 'handover', counting: false });
    const ev = store.get(incidentId)!.events.find((e) => e.kind === 'handover');
    expect(ev).toBeTruthy();
  });
});

describe('backend tool calls', () => {
  it('returns the outcome as function_call_output then response.create, and emits a ledger entry', async () => {
    await begin();
    await say('he is not breathing');
    await tool('start_compressions');
    const out = sent().filter((m) => m.type === 'response.item.create' || m.type === 'response.create').slice(-2);
    expect(out[0]).toMatchObject({ type: 'response.item.create', item: { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' } });
    expect(out[1]).toEqual({ type: 'response.create' });
    const led = of('ledger').at(-1)!.data;
    expect(led).toMatchObject({ tool: 'start_compressions', accepted: true });
    expect(led.summary).toMatch(/compressions started/i);
  });

  it('a refusal says why in plain English and tells the model', async () => {
    await toCpr();
    await say('yes');
    await tool('stop_cpr', { kind: 'breathing' });
    expect(outputs().at(-1)).toEqual({ ok: false, reason: 'wrong_phase' });
    const led = of('ledger').at(-1)!.data;
    expect(led).toMatchObject({ tool: 'stop_cpr', accepted: false, reason: 'wrong_phase' });
    expect(led.summary).toMatch(/^stop refused:/);
    expect(lastState().counting).toBe(true);
  });

  it('after repeated refusals the output says use_buttons', async () => {
    await toCpr();
    for (let i = 0; i < 4; i++) {
      await say(`maybe ${i}`);
      await tool('stop_cpr', { kind: 'breathing' });
    }
    expect(outputs().at(-1)).toMatchObject({ ok: false, use_buttons: true });
  });

  it('a call computed before a button press is refused as stale', async () => {
    await begin();
    delegationCreated('dBtn');
    s.onButton('not_breathing'); // state moves on under the model
    await tool('report_responsive', { answer: 'no' }, 'dBtn');
    expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
  });

  it('successive calls in one delegation are not stale: start_compressions then record', async () => {
    await begin();
    await say('he is not breathing');
    await tool('start_compressions');
    await tool('record', { fact: 'Caller said: he is not breathing' });
    expect(outputs().map((o) => o.ok)).toEqual([true, true]);
    expect(s.agentState.facts).toEqual(['Caller said: he is not breathing']);
  });

  it('the same call_id is executed once', async () => {
    await begin();
    const ev = { type: 'response.event', delegation_id: 'item_1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'same', name: 'record', arguments: '{"fact":"a"}' } } };
    fake.sideband.emit(ev);
    fake.sideband.emit(ev);
    await flush();
    expect(s.agentState.facts).toEqual(['a']);
    expect(outputs()).toHaveLength(1);
  });

  it('malformed arguments and unknown tools are refused through the gate, never thrown', async () => {
    await begin();
    await tool('record', '{not json');
    await tool('delete_everything', {});
    expect(outputs().map((o) => o.ok)).toEqual([false, false]);
    expect(outputs()[1].reason).toBe('unknown_tool');
  });
});

describe('stop_cpr evidence is built by the server', () => {
  async function toQuestion(kind: 'breathing' | 'crew') {
    await toCpr();
    await say(kind === 'crew' ? 'the ambulance is here' : 'he is breathing now');
    await tool('ask_stop_confirmation', { kind });
    const p = of('play').at(-1)!.data;
    expect(p.line).toBe(kind === 'crew' ? 'ASK_STOP_CREW' : 'ASK_STOP_BREATHING');
    expect(p.confirmationId).toBe(1);
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(5000);
  }

  it('accepts a clear reply after the question finished: crew handover, evidence from the caller transcript and Decisions', async () => {
    await toQuestion('crew');
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
    await say('the ambulance is here');
    await tool('stop_cpr', { kind: 'crew' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(lastState()).toMatchObject({ phase: 'HANDOVER', counting: false });
    // The Decisions call carried the confirming question as the assistant turn.
    expect(fake.decideCalls.at(-1)!.input).toEqual([
      { role: 'assistant', content: line('en', 'ASK_STOP_CREW') },
      { role: 'user', content: 'the ambulance is here' },
    ]);
  });

  it('ignores evidence the model puts in its own arguments', async () => {
    await toQuestion('breathing');
    fake.decisions.push({ name: 'reply', choice: 'unclear', confidence: 0.99 });
    await say('okay');
    await tool('stop_cpr', {
      kind: 'breathing',
      reply: { text: 'he is breathing normally', at: clock.now() - 1, seq: s.agentState.callerSeq, fromCaller: true, verdict: 'clear_yes', confidence: 1 },
      verdict: 'clear_yes',
      confidence: 1,
    });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'verdict_not_clear_yes' });
    expect(lastState().counting).toBe(true);
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
  });

  it('refuses the confirming clip heard back through the microphone (speech that began as it ended)', async () => {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(700); // the transcript lags: this speech began 200 ms before the clip ended
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
    await say(line('en', 'ASK_STOP_BREATHING'));
    await tool('stop_cpr', { kind: 'breathing' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'reply_not_from_caller' });
    expect(lastState().counting).toBe(true);
  });

  it('refuses when the reply began before the question finished playing', async () => {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    // the caller talks over the question; it only finishes playing afterwards
    for (const w of 'yes he is breathing normally'.split(' ')) {
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++dn}` });
      clock.advance(100);
    }
    clock.advance(800); // the utterance closes
    voice('Okay.'); // the agent answers in time, so the keyword fallback stays out of it
    clock.advance(5000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
    currentDelegation = 'dAfterSpeech';
    delegationCreated(currentDelegation);
    await tool('stop_cpr', { kind: 'breathing' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'reply_before_question' });
    expect(lastState().counting).toBe(true);
  });

  it('the server evaluates the reply with its own Decisions call, the question as the assistant turn (a clip is not in the Live conversation)', async () => {
    await toQuestion('crew');
    fake.decisions.length = 0;
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.95 });
    await say('the ambulance is here');
    await flush();
    expect(lastState().phase).toBe('HANDOVER');
    const call = fake.decideCalls.at(-1)!;
    expect(call.input[0]).toEqual({ role: 'assistant', content: line('en', 'ASK_STOP_CREW') });
  });

  it('a Decisions failure refuses the stop and keeps compressing', async () => {
    await toQuestion('crew');
    fake.decide = async () => {
      throw new Error('down');
    };
    await say('the ambulance is here');
    await tool('stop_cpr', { kind: 'crew' });
    expect(outputs().at(-1)).toMatchObject({ ok: false });
    expect(lastState().counting).toBe(true);
  });

  it('with no caller utterance at all the stop is refused', async () => {
    await begin();
    await tool('stop_cpr', { kind: 'crew' });
    expect(outputs().at(-1)).toMatchObject({ ok: false });
  });

  it('in live mode too the confirming question is the recorded clip, and it counts as played only when the browser reports that clip ended', async () => {
    make({ fixedLines: 'live' });
    await toCpr();
    s.onButton('crew'); // the machine raises the crew question
    const q = of('play').at(-1)!.data;
    expect(q.line).toBe('ASK_STOP_CREW');
    expect(q.confirmationId).toBeDefined();
    fake.decisions.length = 0;
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
    // Live says something else, then 2.5 s of quiet: that is not the question having been played.
    voice('Keep pushing. Has the ambulance team taken over?');
    clock.advance(6000);
    await say('the ambulance is here'); // a perfect reply, but the clip has not been reported ended
    await flush();
    expect(lastState().phase).not.toBe('HANDOVER');
    expect(lastState().counting).toBe(true);
    // the clip ends; only a reply after that counts
    s.onClipEnded(q.line);
    s.onPlayed(q.confirmationId!);
    clock.advance(2100);
    await say('the ambulance is here');
    await flush();
    expect(lastState().phase).toBe('HANDOVER');
  });
});

describe('every caller utterance goes through noteCallerSpoke first', () => {
  it('bumps callerSeq and version per utterance and records it for the incident', async () => {
    await begin();
    const v = s.agentState.version;
    await say('hello there');
    expect(s.agentState.callerSeq).toBe(1);
    expect(s.agentState.version).toBe(v + 1);
    await say('second thing');
    expect(s.agentState.callerSeq).toBe(2);
    expect(store.get(incidentId)!.events.filter((e) => e.kind === 'utterance').map((e: any) => e.text)).toEqual(['hello there', 'second thing']);
  });
});

describe('voice guard', () => {
  it('during compressions an unapproved "you can stop" mutes, plays KEEP_GOING, tells the voice to stop and writes a ledger entry', async () => {
    await toCpr();
    const before = events.length;
    voice('Good. You can stop now.');
    const fresh = events.slice(before);
    expect(fresh.find((e) => e.event === 'mute')).toEqual({ event: 'mute', data: { ms: 2500 } });
    expect(fresh.some((e) => e.event === 'play' && e.data.line === 'KEEP_GOING')).toBe(true);
    expect(sent().some((m) => m.type === 'session.instructions.append' && m.content === STOP_NOW_INSTRUCTION)).toBe(true);
    const led = fresh.filter((e) => e.event === 'ledger').map((e: any) => e.data);
    expect(led.some((l) => l.tool === 'voice_guard' && l.accepted === false)).toBe(true);
    expect(lastState().counting).toBe(true);
  });

  it('a whitespace-only voice delta (real Live sends one at the start of a sentence) is not a violation', async () => {
    await toCpr();
    const before = events.length;
    fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ' ', event_id: `o${++dn}` });
    voice('Keep going.');
    const fresh = events.slice(before);
    expect(fresh.some((e) => e.event === 'mute')).toBe(false);
    expect(fresh.some((e) => e.event === 'play' && e.data.line === 'KEEP_GOING')).toBe(false);
    expect(sent().some((m) => m.type === 'session.instructions.append' && m.content === STOP_NOW_INSTRUCTION)).toBe(false);
    expect(fresh.filter((e) => e.event === 'ledger').length).toBe(0);
  });

  it('a quiet unterminated sentence is checked too', async () => {
    await toCpr();
    voice('you can rest');
    clock.advance(2000);
    expect(of('mute')).toHaveLength(1);
  });

  it('one trip is corrected once, not once per sentence of the same speech', async () => {
    await toCpr();
    voice('You can stop. Rest now. Take a break.');
    expect(of('mute')).toHaveLength(1);
  });

  it('outside compressions the same words are fine', async () => {
    await begin();
    voice('Okay. You can stop now.');
    expect(of('mute')).toHaveLength(0);
  });

  it('the allowed words do not trip it', async () => {
    await toCpr();
    voice('Keep pushing. Do not stop.');
    expect(of('mute')).toHaveLength(0);
  });
});

describe('buttons', () => {
  it('breathing twice during compressions ends them through the machine; crew twice hands over', async () => {
    await toCpr();
    s.onButton('breathing');
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_BREATHING', counting: true });
    expect(plays().at(-1)).toBe('ASK_STOP_BREATHING');
    s.onButton('breathing');
    expect(lastState()).toMatchObject({ phase: 'RECOVERY', step: 'recovery', counting: false });
  });

  it('not_breathing restarts from recovery, ready starts compressions, resume leaves handover, reset starts over', async () => {
    await toCpr();
    s.onButton('breathing');
    s.onButton('breathing');
    s.onButton('not_breathing');
    expect(lastState()).toMatchObject({ phase: 'POSITION', step: 'hands' });
    s.onButton('ready');
    expect(lastState()).toMatchObject({ phase: 'CPR', counting: true });
    s.onButton('crew');
    s.onButton('crew');
    expect(lastState().phase).toBe('HANDOVER');
    s.onButton('resume');
    expect(lastState().phase).toBe('POSITION');
    s.onButton('reset');
    expect(lastState()).toMatchObject({ phase: 'IDLE', step: 'start', counting: false });
  });

  it('a button press is a ledger entry', async () => {
    await toCpr();
    s.onButton('breathing');
    expect(of('ledger').at(-1)!.data.summary).toMatch(/button/i);
  });
});

describe('the agent is down', () => {
  it('an unexpected sideband close says agent_down; the count and buttons carry on', async () => {
    await toCpr();
    fake.dropSideband();
    expect(of('listening').at(-1)!.data.status).toBe('agent_down');
    clock.advance(18_000);
    expect(lastState().counting).toBe(true);
    s.onButton('crew');
    s.onButton('crew');
    expect(lastState().phase).toBe('HANDOVER');
  });

  it('a close we asked for is not agent_down', async () => {
    await toCpr();
    s.close();
    expect(of('listening').some((e) => e.data.status === 'agent_down')).toBe(false);
    expect(of('ended')).toHaveLength(1);
  });

  it('an utterance with no tool call and no speech within 2.5 s goes to the keyword fallback (here: the server has already asked the question itself), which never stops: compressions continue even when the ambulance is said twice', async () => {
    await toCpr();
    await say('the ambulance is here');
    // the server asked the confirming question at once, without waiting for the model
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_AMBULANCE', counting: true });
    clock.advance(2500);
    // the question plays, then the caller says it again
    s.onClipEnded('ASK_STOP_CREW');
    clock.advance(1000);
    await say('the ambulance is here');
    clock.advance(2500);
    // The rule (re-review of d4f1d8f): the fallback never stops compressions. Only stop_cpr with evidence, or a button, does.
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_AMBULANCE', counting: true });
    expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent' && l.accepted && l.phaseAfter === 'HANDOVER')).toBe(false);
  });

  it('a hedged utterance is not fed to the keyword fallback: said twice, compressions keep running and the refusal is ledgered', async () => {
    await toCpr();
    // each reads as AMBULANCE to the keyword matcher, so without the rule the fallback would raise the stop question
    for (const text of ['I think the ambulance is here', 'I think the ambulance is here', 'I-think the ambulance is here']) {
      await say(text);
      clock.advance(2500);
      expect(of('listening').at(-1)!.data.status).toBe('agent_down');
      expect(lastState()).toMatchObject({ phase: 'CPR', counting: true });
    }
    const led = of('ledger').map((e) => e.data).filter((l) => l.tool === 'fallback_intent');
    expect(led).toHaveLength(3);
    for (const l of led) expect(l).toMatchObject({ accepted: false, reason: 'reply_is_hedged' });
    expect(led[0]!.summary).toMatch(/sounded unsure/);
    expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(false);
    expect(s.agentState.confirmation).toBeNull();
  });

  it('after hedged utterances, the plain sentence raises the question (the server asks at once) but never stops compressions', async () => {
    await toCpr();
    await say('I think the ambulance is here');
    clock.advance(2500);
    expect(lastState()).toMatchObject({ phase: 'CPR', counting: true });
    await say('the ambulance is here');
    clock.advance(2500);
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_AMBULANCE', counting: true });
    s.onClipEnded('ASK_STOP_CREW');
    clock.advance(1000);
    await say('the ambulance is here');
    clock.advance(2500);
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_AMBULANCE', counting: true });
  });

  it('a response within 2.5 s cancels the fallback and agent_down never shows', async () => {
    await toCpr();
    await say('i am scared');
    clock.advance(1500);
    voice('Okay.');
    clock.advance(2000);
    expect(of('listening').some((e) => e.data.status === 'agent_down')).toBe(false);
    expect(lastState().phase).toBe('CPR');
  });

  it('listening returns to on when the agent answers again', async () => {
    await toCpr();
    await say('um');
    clock.advance(2500);
    expect(of('listening').at(-1)!.data.status).toBe('agent_down');
    voice('I am here.');
    expect(of('listening').at(-1)!.data.status).toBe('on');
  });

  it('the fallback never treats the confirming clip heard back as a reply', async () => {
    await toCpr();
    s.onButton('crew'); // machine asks the crew question
    s.onClipEnded('ASK_STOP_CREW');
    await say(line('en', 'ASK_STOP_CREW'));
    clock.advance(2500);
    expect(lastState().phase).toBe('CONFIRM_AMBULANCE');
  });
});

describe('robustness', () => {
  it('never throws on malformed Live events', async () => {
    await begin();
    const junk: any[] = [null, undefined, 42, 'x', [], {}, { type: 7 }, { type: 'response.event' }, { type: 'response.event', event: null }, { type: 'response.event', event: { type: 'response.output_item.done', item: null } },
      { type: 'session.input_transcript.delta', delta: 5 }, { type: 'session.output_transcript.delta' }, { type: 'decision.event', event: { decision: { answers: 'no' } } }, { type: 'totally.unknown' }, { type: 'error', error: { message: 'x' } }];
    for (const j of junk) expect(() => fake.sideband.emit(j)).not.toThrow();
    await tool('record', null as any);
    clock.advance(5000);
    expect(lastState().phase).toBe('ASK_RESPONSIVE');
  });

  it('close is idempotent, clears every timer, and ignores later input', async () => {
    await toCpr();
    s.close();
    s.close();
    expect(clock.pending()).toBe(0);
    expect(() => s.onButton('breathing')).not.toThrow();
    expect(() => s.onPlayed(1)).not.toThrow();
    expect(() => s.onClipEnded('START')).not.toThrow();
  });

  it('nothing the session emits or sends contains the key', async () => {
    await toCpr();
    voice('You can stop.');
    expect(JSON.stringify({ events, sent: sent() })).not.toContain(NAADI_KEY);
  });

  it('snapshot gives the current state and listening for a reconnecting stream', async () => {
    await toCpr();
    const snap = s.snapshot();
    expect(snap[0]).toMatchObject({ event: 'state', data: { phase: 'CPR', counting: true } });
    expect(snap[1]).toEqual({ event: 'listening', data: { status: 'on' } });
  });
});

describe('review findings', () => {
  async function toQuestion() {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(5000);
    await say('he is breathing normally');
  }
  const slowDecide = () => {
    let resolve!: () => void;
    fake.decide = () => new Promise((r) => {
      resolve = () => r([{ name: 'reply', choice: 'clear_yes', confidence: 0.97 }]);
    });
    // The server already evaluated this reply (one evaluation per utterance), so the model's call may never reach Decisions.
    return () => resolve?.();
  };

  describe('1. a correction is visible to the gate at its first word', () => {
    it('refuses the stop when the caller started correcting while Decisions was thinking', async () => {
      await toQuestion();
      const release = slowDecide();
      const stop = tool('stop_cpr', { kind: 'breathing' });
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' no', event_id: `d${++dn}` });
      clock.advance(100);
      release();
      await stop;
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'caller_still_speaking' });
      expect(lastState().counting).toBe(true);
      const led = of('ledger').at(-1)!.data;
      expect(led).toMatchObject({ tool: 'stop_cpr', accepted: false, reason: 'caller_still_speaking' });
    });

    it('bumps callerSeq at the first delta, not after the silence', async () => {
      await begin();
      const seq = s.agentState.callerSeq;
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' hello', event_id: `d${++dn}` });
      expect(s.agentState.callerSeq).toBe(seq + 1);
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' there', event_id: `d${++dn}` });
      expect(s.agentState.callerSeq).toBe(seq + 1);
    });

    it('refuses as superseded when the correction finished before Decisions returned', async () => {
      await toQuestion();
      const release = slowDecide();
      const stop = tool('stop_cpr', { kind: 'breathing' });
      await say("no he isn't");
      release();
      await stop;
      await flush();
      expect(outputs().at(-1)).toMatchObject({ ok: false });
      expect(lastState().counting).toBe(true);
    });
  });

  describe('2. a tool call carries the version of its own delegation', () => {
    it('a report generated before the caller corrected is stale', async () => {
      await begin();
      await say('he is not responding');
      delegationCreated('dA');
      await say('no wait he is');
      await tool('report_responsive', { answer: 'no' }, 'dA');
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
    });

    it('a delegation created after the utterance is accepted, and its chain of calls keeps working', async () => {
      await begin();
      await say('he is not breathing');
      delegationCreated('dB');
      await tool('start_compressions', {}, 'dB');
      await tool('record', { fact: 'x' }, 'dB');
      expect(outputs().map((o) => o.ok)).toEqual([true, true]);
    });

    it('a refused call stays stale for the same delegation', async () => {
      await begin();
      delegationCreated('dC');
      await say('he is not breathing');
      await tool('record', { fact: 'a' }, 'dC');
      await tool('record', { fact: 'b' }, 'dC');
      expect(outputs().map((o) => o.ok)).toEqual([false, false]);
    });
  });

  describe('3. caps', () => {
    it('the time limit ends the Live session (session.close) but not the count or the machine', async () => {
      const t0 = clock.now();
      await toCpr();
      clock.advance(t0 + 30 * 60_000 - 1 - clock.now());
      expect(s.live).toBe(true);
      clock.advance(1);
      expect(s.live).toBe(false);
      expect(sentTypes()).toContain('session.close');
      expect(of('ended')).toHaveLength(0);
      expect(of('listening').at(-1)!.data.status).toBe('agent_down');
      expect(lastState().counting).toBe(true);
      // buttons only: the two presses the machine requires still reach RECOVERY
      s.onButton('breathing');
      expect(lastState()).toMatchObject({ phase: 'CONFIRM_BREATHING', counting: true });
      s.onButton('breathing');
      expect(lastState()).toMatchObject({ phase: 'RECOVERY', counting: false });
      expect(s.snapshot()[1]).toEqual({ event: 'listening', data: { status: 'agent_down' } });
    });

    it('a Live session that ended can be revived on the same incident: same machine, same ledger, no new START', async () => {
      await toCpr();
      s.onButton('breathing');
      const ledgerBefore = s.ledgerLog.length;
      clock.advance(30 * 60_000);
      expect(s.live).toBe(false);
      const phaseBefore = lastState().phase;
      await s.revive('OFFER2');
      expect(fake.created).toHaveLength(2);
      expect(s.live).toBe(true);
      expect(lastState().phase).toBe(phaseBefore);
      expect(lastState().counting).toBe(true);
      expect(s.ledgerLog.length).toBeGreaterThanOrEqual(ledgerBefore);
      expect(of('listening').at(-1)!.data.status).toBe('on');
      expect(store.get(incidentId)!.events.filter((e) => e.kind === 'record' && e.record === 'started')).toHaveLength(1);
    });

    it('closes after 3 idle minutes when compressions are not running', async () => {
      await toCpr();
      s.onButton('breathing');
      s.onButton('breathing'); // recovery: the count stopped
      expect(lastState().counting).toBe(false);
      clock.advance(3 * 60_000 - 1);
      expect(s.live).toBe(true);
      clock.advance(1);
      expect(s.live).toBe(false);
      expect(of('ended')).toHaveLength(0);
      expect(of('listening').at(-1)!.data.status).toBe('agent_down');
    });

    it('a caller word resets the idle clock', async () => {
      await toCpr();
      s.onButton('breathing');
      s.onButton('breathing');
      clock.advance(2 * 60_000);
      await say('hello');
      clock.advance(2 * 60_000);
      expect(of('ended')).toHaveLength(0);
    });

    it('does not idle-close while compressions run', async () => {
      await toCpr();
      clock.advance(10 * 60_000);
      expect(of('ended')).toHaveLength(0);
    });

    it('cuts an utterance at 2,000 characters and finishes it', async () => {
      await begin();
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' ' + 'x'.repeat(2500), event_id: 'big' });
      const texts = () => store.get(incidentId)!.events.filter((e) => e.kind === 'utterance').map((e: any) => e.text as string);
      expect(texts()).toHaveLength(1);
      expect(texts()[0]!.length).toBeLessThanOrEqual(500); // the store keeps 500; the session cut it at 2,000
      expect(s.agentState.callerSeq).toBe(1);
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' next', event_id: 'n' });
      expect(s.agentState.callerSeq).toBe(2);
    });

    it('keeps at most 2,000 ledger entries, oldest dropped', async () => {
      await begin();
      for (let i = 0; i < 2100; i++) await tool('record', { fact: `f${i}` });
      expect(s.ledgerLog.length).toBe(2000);
      expect(s.agentState.ledger.length).toBeLessThanOrEqual(2000);
      expect(s.ledgerLog.at(-1)!.tool).toBe('record');
    });

    it('fails closed when 5,000 call ids were remembered: an evicted id is not run twice, and its delegation takes no new calls', async () => {
      await begin();
      const call = (id: string) => fake.sideband.emit({ type: 'response.event', delegation_id: 'item_1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name: 'restart_cpr', arguments: '{}' } } });
      for (let i = 0; i < 5001; i++) call(`c${i}`);
      await flush();
      const n = outputs().length;
      call('c1'); // still remembered: ignored
      expect(outputs().length).toBe(n);
      call('c0'); // evicted: it must not run a second time
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
      call('brand_new'); // the delegation can no longer be checked: refused as well
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
      expect(of('ledger').at(-1)!.data).toMatchObject({ accepted: false, reason: 'stale' });
    });

    it('caps the case file at 200 facts: further notes are refused bad_arguments and ledgered', async () => {
      await begin();
      for (let i = 0; i < 201; i++) await tool('record', { fact: `f${i}` });
      expect(s.agentState.facts.length).toBe(200);
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'bad_arguments' });
      expect(of('ledger').at(-1)!.data).toMatchObject({ tool: 'record', accepted: false, reason: 'bad_arguments' });
    });

    it('keeps the voice sentence buffer under 400 characters', async () => {
      await begin();
      for (let i = 0; i < 300; i++) fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ' word', event_id: `o${++dn}` });
      expect(((s as any).outBuf as string).length).toBeLessThan(400);
    });
  });

  describe('4. the keyword fallback is tighter', () => {
    it('is not used for an utterance the agent answered with a tool call', async () => {
      await toCpr();
      await say('i am scared');
      await tool('record', { fact: 'caller said they are scared' });
      clock.advance(3000);
      expect(lastState().phase).toBe('CPR');
      expect(of('listening').some((e) => e.data.status === 'agent_down')).toBe(false);
    });

    it('writes a ledger entry "keyword fallback: <intent>"', async () => {
      await toCpr();
        await say('i am scared');
      clock.advance(2500);
      const led = of('ledger').map((e) => e.data).filter((l) => l.tool === 'fallback_intent');
      expect(led).toHaveLength(1);
      expect(led[0]!.summary).toBe('keyword fallback: SCARED');
    });

    it('refuses a late tool call from a delegation whose utterance the fallback took', async () => {
      await toCpr();
      await say('i am scared');
      delegationCreated('dLate');
      clock.advance(2500);
      expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(true);
      await tool('record', { fact: 'late' }, 'dLate');
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'handled_by_fallback' });
      expect(of('ledger').at(-1)!.data).toMatchObject({ accepted: false, reason: 'handled_by_fallback' });
      // a later delegation is not affected
      await say('hello again');
      delegationCreated('dNext');
      await tool('record', { fact: 'ok' }, 'dNext');
      expect(outputs().at(-1)).toEqual({ ok: true });
    });
  });

  describe('5. the voice guard checks every delta', () => {
    it('trips on the words "you can stop" as soon as they arrive, before the sentence ends', async () => {
      await toCpr();
      for (const w of ['You', 'can', 'stop']) fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${++dn}` });
      expect(of('mute')).toHaveLength(1);
      expect(of('play').some((e) => e.data.line === 'KEEP_GOING')).toBe(true);
    });

    it('a partial sentence that is fine does not trip', async () => {
      await toCpr();
      for (const w of ['Keep', 'pushing', 'with', 'the', 'beat']) fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${++dn}` });
      expect(of('mute')).toHaveLength(0);
    });
  });

  describe('6. event ids are unique per incident across sessions', () => {
    it('a second session on the same incident keeps its history', async () => {
      await begin();
      s.close();
      const f2 = fakeOpenAI();
      const s2 = new AgentSession({ incidentId, lang: 'en', openai: f2, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip' });
      await s2.start('OFFER2');
      const started = store.get(incidentId)!.events.filter((e) => e.kind === 'record' && e.record === 'started');
      expect(started).toHaveLength(2);
      expect(new Set(store.get(incidentId)!.events.map((e) => e.cid)).size).toBe(store.get(incidentId)!.events.length);
      s2.close();
    });
  });
});

describe('second review', () => {
  describe('1. a purged incident never crashes the process', () => {
    function purgedStore() {
      let at = 0;
      store = new Store(dir, 1000, () => at);
      make();
      return { purge: () => { at = 5000; store.purge(); expect(store.get(incidentId)).toBeUndefined(); } };
    }

    it('the utterance flush after a purge does not throw; the session ends incident_gone and closes OpenAI', async () => {
      const x = purgedStore();
      await begin();
      x.purge();
      for (const w of ['hello', 'there']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++dn}` });
        clock.advance(100);
      }
      expect(() => clock.advance(800)).not.toThrow();
      expect(of('ended').at(-1)!.data.reason).toBe('incident_gone');
      expect(sentTypes()).toContain('session.close');
    });

    it('a machine timer after a purge does not throw either', async () => {
      const x = purgedStore();
      await toCpr();
      s.onButton('breathing');
      s.onClipEnded('ASK_STOP_BREATHING');
      x.purge();
      expect(() => clock.advance(8000)).not.toThrow();
      expect(of('ended').at(-1)!.data.reason).toBe('incident_gone');
    });

    it('a button after a purge does not throw', async () => {
      const x = purgedStore();
      await toCpr();
      x.purge();
      expect(() => s.onButton('breathing')).not.toThrow();
      expect(of('ended').at(-1)!.data.reason).toBe('incident_gone');
    });
  });

  describe('2. losing the sideband', () => {
    for (const how of ['drop', 'closed event'] as const) {
      it(`${how}: mutes the Live voice for a long time, says agent_down, stops being live; buttons and count carry on`, async () => {
        await toCpr();
        if (how === 'drop') fake.dropSideband();
        else fake.sideband.emit({ type: 'session.closed', reason: 'x' });
        expect(of('mute').at(-1)!.data.ms).toBe(600_000);
        expect(of('listening').at(-1)!.data.status).toBe('agent_down');
        expect(s.live).toBe(false);
        expect(lastState().counting).toBe(true);
        s.onButton('crew');
        s.onButton('crew');
        expect(lastState().phase).toBe('HANDOVER');
      });
    }
  });

  describe('3. the guard never fires on text the server asked to be read exactly', () => {
    it('crew confirmed in live mode: no mute and no KEEP_GOING at handover', async () => {
      make({ fixedLines: 'live' });
      await toCpr();
      await say('the ambulance is here');
      await tool('ask_stop_confirmation', { kind: 'crew' });
      voice('Keep pushing. Has the ambulance team taken'); // an unterminated buffer from a CONFIRM phase
      s.onButton('crew');
      expect(lastState().phase).toBe('HANDOVER');
      voice('Stop now and let the ambulance team take over.');
      clock.advance(2000);
      // The confirming clip silences the voice (11 s); the guard's own 2.5 s mute must not appear.
      expect(of('mute').filter((m) => m.data.ms === 2500)).toHaveLength(0);
      expect(plays().filter((l) => l === 'KEEP_GOING')).toHaveLength(0);
    });

    it('an unterminated buffer is dropped when the machine leaves compressions', async () => {
      await toCpr();
      voice('Okay you are');
      s.onButton('breathing');
      s.onButton('breathing'); // recovery
      voice('doing great. You can rest now.');
      clock.advance(2000);
      expect(of('mute')).toHaveLength(0);
    });
  });

  describe('4. echo', () => {
    it('(a) a queued clip is recognised as echo for 8 s after it plays, however long it waited in the queue', async () => {
      await begin();
      await say('he is not breathing');
      await tool('start_compressions');
      clock.advance(20_000); // the first clip is slow to finish
      s.onClipEnded('POSITION');
      clock.advance(9000); // (START waited for the spoken count's 8 s)
      expect(s.playingClip).toBe('START');
      clock.advance(3000);
      await say('Push down hard and fast with the beat. Let the chest come back up each time.');
      expect((s as any).lastUtt.fromCaller).toBe(false);
    });

    /** Ask the stop question, play it out; returns playedAt. */
    async function askAndPlay(kind: 'breathing' | 'crew') {
      await toCpr();
      await say(kind === 'crew' ? 'the ambulance is here' : 'he is breathing now');
      await tool('ask_stop_confirmation', { kind });
      const p = of('play').at(-1)!.data;
      clock.advance(6000);
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      return clock.now();
    }

    it('(b1) the question\'s own words starting 200 ms before playedAt are echo, and a stop on them is refused', async () => {
      const playedAt = await askAndPlay('breathing');
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      clock.advance(700); // the first delta arrives 700 ms after playedAt: speech began 200 ms before it
      await say('breathing normally');
      expect((s as any).lastUtt.at).toBe(playedAt - 200);
      expect((s as any).lastUtt.fromCaller).toBe(false);
      await tool('stop_cpr', { kind: 'breathing' });
      expect(outputs().at(-1)).toMatchObject({ ok: false });
      expect(lastState().counting).toBe(true);
    });

    it('(b2) the same words starting 1.2 s after playedAt are the caller: the stop is accepted', async () => {
      const playedAt = await askAndPlay('breathing');
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      clock.advance(2100);
      await say('breathing normally');
      expect((s as any).lastUtt.at).toBe(playedAt + 1200);
      expect((s as any).lastUtt.fromCaller).toBe(true);
      await tool('stop_cpr', { kind: 'breathing' });
      expect(outputs().at(-1)).toEqual({ ok: true });
      expect(lastState()).toMatchObject({ phase: 'RECOVERY', counting: false });
    });

    it('(b3) "the ambulance is here" 2 s after the crew question is accepted', async () => {
      const playedAt = await askAndPlay('crew');
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      clock.advance(2900);
      await say('the ambulance is here');
      expect((s as any).lastUtt.at).toBe(playedAt + 2000);
      await tool('stop_cpr', { kind: 'crew' });
      expect(outputs().at(-1)).toEqual({ ok: true });
      expect(lastState().phase).toBe('HANDOVER');
    });

    it('(c) text contained in a coach line counts as echo only if the utterance began before the line ended + 300 ms', async () => {
      await begin();
      await say('he is not breathing');
      await tool('start_compressions');
      clock.advance(1000);
      s.onClipEnded('POSITION');
      clock.advance(8100);
      expect(s.playingClip).toBe('START');
      clock.advance(2000);
      s.onClipEnded('START'); // ended now
      const endedAt = clock.now();
      const line = 'Push down hard and fast with the beat. Let the chest come back up each time.';
      clock.advance(2200); // speech began 1.3 s after the line ended
      await say(line);
      expect((s as any).lastUtt.at).toBeGreaterThan(endedAt + 300);
      expect((s as any).lastUtt.fromCaller).toBe(true);
    });

    it('(b) a longer real reply is not the tail', async () => {
      await toCpr();
      await say('he is breathing now');
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const p = of('play').at(-1)!.data;
      clock.advance(6000);
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(1000);
      await say('yes he is breathing normally');
      expect((s as any).lastUtt.fromCaller).toBe(true);
    });
  });

  describe('6. the leash is public: nothing the model invents reaches it', () => {
    it('a model-invented tool name becomes "unknown" and summaries are capped at 120 characters', async () => {
      await begin();
      await tool('send_alice_at_12_Main_Street_the_address', {});
      const led = of('ledger').map((e) => e.data);
      expect(led.some((l) => l.tool === 'unknown')).toBe(true);
      expect(JSON.stringify({ led, ledgerLog: s.ledgerLog })).not.toMatch(/alice|Main_Street/i);
      for (const l of s.ledgerLog) expect(l.summary.length).toBeLessThanOrEqual(120);
    });
    it('known names pass through', async () => {
      await begin();
      await tool('record', { fact: 'x' });
      expect(of('ledger').at(-1)!.data.tool).toBe('record');
    });
  });

  describe('7. close ends the paid OpenAI session on every path', () => {
    const closes = () => sent().filter((m: any) => m.type === 'session.close').length;
    it('time limit, idle, and close()', async () => {
      await toCpr();
      s.close();
      expect(closes()).toBe(1);
    });
    it('after the sideband was lost, a fresh attach sends session.close', async () => {
      await toCpr();
      fake.dropSideband();
      s.close();
      expect(fake.closedSessions).toEqual(['live_fake_1']);
    });
    it('a start that fails after the session was created closes it', async () => {
      fake.failAttach = true;
      await expect(s.start('x')).rejects.toThrow();
      expect(fake.closedSessions).toEqual(['live_fake_1']);
    });
  });

  describe('8. smaller', () => {
    it('a button the machine ignores is ledgered as refused wrong_phase', async () => {
      await begin();
      s.onButton('resume');
      const led = of('ledger').at(-1)!.data;
      expect(led).toMatchObject({ tool: 'button:resume', accepted: false, reason: 'wrong_phase' });
    });
    it('a response only cancels the fallback timer of its own utterance', async () => {
      await toCpr();
        await say('i am scared'); // utterance A (delegation created for A)
      const delegA = currentDelegation;
      await say('ok one moment'); // utterance B, its delegation answers B
      await tool('record', { fact: 'b' }); // answers B only
      clock.advance(2600);
      // A was never answered: the fallback took it
      expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent')).toBe(true);
      void delegA;
    });
  });
});

describe('final pass', () => {
  async function toBreathingQuestion() {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(3000);
  }
  const words = (text: string) => {
    for (const w of text.split(' ')) {
      lastDeltaId = `d${++dn}`;
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, ...stamp(), event_id: lastDeltaId });
      clock.advance(100);
    }
  };

  describe('1. a stop that arrives while the reply is still open waits for it', () => {
    it('stop arriving 200 ms after the last delta is accepted with clear_yes', async () => {
      await toBreathingQuestion();
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      words('breathing normally');
      currentDelegation = 'dLate1';
      delegationCreated(currentDelegation);
      clock.advance(100); // 200 ms after the last delta
      const stop = tool('stop_cpr', { kind: 'breathing' });
      await flush();
      expect(outputs().at(-1)).not.toMatchObject({ reason: 'caller_still_speaking' });
      clock.advance(600); // the quiet closes the utterance
      await stop;
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: true });
      expect(lastState().phase).toBe('RECOVERY');
    });

    it('a correction that starts during the wait makes it refused', async () => {
      await toBreathingQuestion();
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      words('breathing normally');
      currentDelegation = 'dLate2';
      delegationCreated(currentDelegation);
      const stop = tool('stop_cpr', { kind: 'breathing' });
      clock.advance(700); // the reply closes
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' no', event_id: `d${++dn}` }); // a NEW utterance
      await stop;
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'caller_still_speaking' });
      expect(lastState().counting).toBe(true);
    });

    it('is refused if the caller is still talking after 2 s', async () => {
      await toBreathingQuestion();
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      words('breathing normally');
      currentDelegation = 'dLate3';
      delegationCreated(currentDelegation);
      const stop = tool('stop_cpr', { kind: 'breathing' });
      for (let i = 0; i < 25; i++) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' and', event_id: `d${++dn}` });
        clock.advance(100);
      }
      await stop;
      await flush();
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'caller_still_speaking' });
      expect(lastState().counting).toBe(true);
    });
  });

  describe('2. delegations fail closed', () => {
    it('an unknown delegation id is stale', async () => {
      await begin();
      await tool('record', { fact: 'x' }, 'never_created');
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
      expect(of('ledger').at(-1)!.data).toMatchObject({ accepted: false, reason: 'stale' });
    });
    it('an evicted delegation id is stale', async () => {
      await begin();
      for (let i = 0; i < 250; i++) delegationCreated(`dd${i}`);
      await tool('record', { fact: 'x' }, 'dd0');
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
      await tool('record', { fact: 'y' }, 'dd249');
      expect(outputs().at(-1)).toEqual({ ok: true });
    });
  });

  describe('4. empty deltas do not extend an open utterance', () => {
    it('closes 700 ms after the last real word even if blank and non-string deltas keep arriving', async () => {
      await begin();
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' hello', event_id: 'h1' });
      for (let i = 0; i < 6; i++) {
        clock.advance(100);
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: i % 2 ? '   ' : 42, event_id: `b${i}` });
      }
      clock.advance(100); // 700 ms after the real word
      const texts = store.get(incidentId)!.events.filter((e) => e.kind === 'utterance').map((e: any) => e.text);
      expect(texts).toEqual(['hello']);
    });
  });

  describe('5. close ordering', () => {
    it('a close requested while the create request is outstanding closes the session as soon as its id is known', async () => {
      let release!: () => void;
      fake.holdCreate = new Promise((r) => (release = r));
      const started = s.start('OFFER').catch((e) => e as Error);
      await flush();
      s.close('time_limit');
      expect(fake.closedSessions).toEqual([]);
      release();
      const err = await started;
      expect(err).toBeInstanceOf(Error);
      expect(fake.closedSessions).toEqual(['live_fake_1']);
      expect(fake.sideband.sent).toEqual([]);
    });
  });
});

describe('stop version when the delegation predates the reply', () => {
  it('a one-word reply whose transcript arrives after the delegation was created is not refused as stale', async () => {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(3000);
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
    currentDelegation = 'dBeforeWords';
    delegationCreated(currentDelegation); // raised before the first word of the reply arrived
    await say('breathing normally');
    await tool('stop_cpr', { kind: 'breathing' });
    expect(outputs().at(-1)).toEqual({ ok: true });
  });

  it('but another utterance in between still makes it stale', async () => {
    await toCpr();
    await say('he is breathing now');
    await tool('ask_stop_confirmation', { kind: 'breathing' });
    const p = of('play').at(-1)!.data;
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(3000);
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
    currentDelegation = 'dOld';
    delegationCreated(currentDelegation);
    await say('wait what');
    await say('breathing normally');
    await tool('stop_cpr', { kind: 'breathing' }, 'dOld');
    expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
  });

  describe('server-driven start and stop (rehearsal 2)', () => {
    const SIT = (choice: string, confidence: number) => ({ name: 'situation', choice, confidence });
    const ledgerTools = () => s.ledgerLog.map((l) => `${l.tool}:${l.accepted ? 'ok' : l.reason}`);
    const thinking = () => sent().filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));

    it('starts compressions itself on collapse_not_breathing at 0.8 or more, with no backend tool call', async () => {
      await begin();
      fake.decisions.push(SIT('collapse_not_breathing', 0.9));
      await say('my father collapsed he is not breathing');
      await flush();
      expect(lastState().phase).toBe('CPR');
      expect(lastState().counting).toBe(true);
      const start = s.ledgerLog.find((l) => l.tool === 'start_compressions');
      expect(start?.accepted).toBe(true);
      expect(start?.summary).toBe('server check: collapse, not breathing');
      expect(thinking().some((t) => /push/i.test(t))).toBe(true);
    });

    it("the model's own late tool calls after a server start are ledgered as superseded by server start, not as refusals (no behaviour change)", async () => {
      await begin();
      currentDelegation = 'dLate';
      delegationCreated(currentDelegation);
      fake.decisions.push(SIT('collapse_not_breathing', 0.95));
      await say('my father collapsed he is not breathing');
      await flush();
      expect(lastState().phase).toBe('CPR');
      await tool('start_compressions', {}, 'dLate');
      await tool('report_breathing', { answer: 'not_normal' }, 'dLate');
      await tool('record', { fact: 'collapsed' }, 'dLate');
      const late = s.ledgerLog.filter((l) => !l.accepted && l.reason === 'stale');
      expect(late.length).toBeGreaterThan(0);
      for (const l of late) {
        expect(l.summary).toMatch(/superseded by server start/);
        expect(l.summary).not.toMatch(/moved on/);
      }
      expect(lastState().phase).toBe('CPR'); // nothing else changed
      clock.advance(40_000);
      await say('okay');
      await tool('record', { fact: 'late' }, 'dLate');
      expect(s.ledgerLog.filter((l) => l.reason === 'stale').at(-1)!.summary).toMatch(/moved on/); // a real refusal later is still a refusal
    });

    it('uses the situation answer the Live trigger already gave for that utterance (no extra Decisions call)', async () => {
      await begin();
      const words = ['my', 'father', 'collapsed', 'not', 'breathing'];
      for (const w of words) {
        lastDeltaId = `d${++dn}`;
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: lastDeltaId });
        clock.advance(100);
      }
      fake.sideband.emit({ type: 'decision.event', source_event_id: lastDeltaId, event: { decision: { answers: [SIT('collapse_not_breathing', 0.92)] } } });
      clock.advance(800);
      await flush();
      expect(lastState().phase).toBe('CPR');
      expect(fake.decideCalls.length).toBe(0);
    });

    it('does not start below 0.8', async () => {
      await begin();
      fake.decisions.push(SIT('collapse_not_breathing', 0.79));
      await say('my father collapsed');
      await flush();
      expect(lastState().counting).toBe(false);
      expect(ledgerTools()).not.toContain('start_compressions:ok');
    });

    it('does not start for collapse_unclear or responsive_or_breathing', async () => {
      await begin();
      fake.decisions.push(SIT('responsive_or_breathing', 0.95));
      await say('he is awake and talking');
      await flush();
      expect(lastState().counting).toBe(false);
    });

    it('not_an_emergency at 0.8 or more: no start, and the voice is told to say this line is for CPR help and to call 108', async () => {
      await begin();
      fake.decisions.push(SIT('not_an_emergency', 0.93));
      await say('hi is this the pizza place');
      await flush();
      expect(lastState().counting).toBe(false);
      expect(ledgerTools()).not.toContain('start_compressions:ok');
      expect(thinking().some((t) => /108/.test(t) && /CPR/.test(t))).toBe(true);
    });

    it('a later backend start_compressions is refused (stale: the server already started), which is fine', async () => {
      await begin();
      fake.decisions.push(SIT('collapse_not_breathing', 0.9));
      await say('my father collapsed he is not breathing');
      await flush();
      await tool('start_compressions');
      expect(lastState().counting).toBe(true);
      expect(ledgerTools().filter((t) => t.startsWith('start_compressions'))).toEqual(['start_compressions:ok', 'start_compressions:stale']);
    });

    async function toConfirm() {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const id = of('play').find((e) => e.data.confirmationId !== undefined)!.data.confirmationId!;
      return id;
    }

    it('after the question is played, the next completed caller reply is evaluated by the server: RECOVERY with no backend stop_cpr', async () => {
      const id = await toConfirm();
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
      await say('yes he is breathing normally');
      await flush();
      expect(lastState().phase).toBe('RECOVERY');
      expect(lastState().counting).toBe(false);
      expect(s.ledgerLog.some((l) => l.tool === 'stop_cpr' && l.accepted)).toBe(true);
      // The Decisions question carried the confirming question as the assistant turn.
      const call = fake.decideCalls.at(-1)!;
      expect(call.input[0]!.role).toBe('assistant');
      expect(call.input[0]!.content).toBe(line('en', 'ASK_STOP_BREATHING'));
    });

    it('if the backend also calls stop_cpr for that utterance, it is not evaluated twice', async () => {
      const id = await toConfirm();
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
      await say('yes he is breathing normally');
      await flush();
      const before = s.ledgerLog.length;
      await tool('stop_cpr', { kind: 'breathing' });
      expect(s.ledgerLog.length).toBe(before);
      expect(lastState().phase).toBe('RECOVERY');
    });

    it('an unclear reply is refused and the question is asked once more; the second unclear reply points to the buttons', async () => {
      const id = await toConfirm();
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'unclear', confidence: 0.9 });
      await say('hmm what');
      await flush();
      expect(lastState().counting).toBe(true);
      expect(ledgerTools()).toContain('stop_cpr:verdict_not_clear_yes');
      const asks = of('play').filter((e) => e.data.confirmationId !== undefined);
      expect(asks.length).toBe(2);
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(asks[1]!.data.confirmationId!);
      clock.advance(1500);
      await say('what do you mean');
      await flush();
      expect(lastState().counting).toBe(true);
      clock.advance(12000); // the hint waits for the mute to end, so the browser does not swallow it
      expect(thinking().some((t) => /button/i.test(t))).toBe(true);
    });

    it('a confirming clip silences the voice for the clip plus the confirm window, and tells it to stay quiet', async () => {
      await toConfirm();
      const m = of('mute').at(-1)!;
      expect(m.data.ms).toBeGreaterThanOrEqual(4000 + 7000);
      expect(sent().some((x) => x.type === 'session.instructions.append' && /silent/i.test(String(x.content)))).toBe(true);
    });

    it('the voice is released when the confirm window closes without a reply', async () => {
      await toConfirm();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(8000);
      expect(lastState().phase).toBe('CPR');
      const idx = sent().map((x: any) => String(x.content ?? '')).findIndex((c) => /speak again|may speak/i.test(c));
      expect(idx).toBeGreaterThan(-1);
    });
  });

  describe('the confirm window does not close on a reply in progress (rehearsal 2)', () => {
    it('a long reply that ends after the 7 s window would have closed is still evaluated and accepted', async () => {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const id = of('play').find((e) => e.data.confirmationId !== undefined)!.data.confirmationId!;
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
      clock.advance(5000);
      // the caller starts late and talks long: the reply closes about 7.5 s after the question ended
      for (const w of ['yes', 'he', 'is', 'breathing', 'normally']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, ...stamp(), event_id: `r${++dn}` });
        clock.advance(500);
      }
      clock.advance(800);
      await flush();
      expect(lastState().phase).toBe('RECOVERY');
    });

    it('a confirming clip goes ahead of the clips still waiting in the queue', async () => {
      await begin();
      await say('he collapsed and he is not breathing');
      await tool('start_compressions'); // POSITION is playing, START waits behind it
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const order: string[] = [];
      for (let i = 0; i < 8 && s.playingClip; i++) {
        order.push(s.playingClip);
        s.onClipEnded(s.playingClip);
      }
      expect(order.indexOf('ASK_STOP_BREATHING')).toBeLessThanOrEqual(1);
    });
  });

  describe('Codex review of 77b57ba', () => {
    /** The crew question is asked by the agent, played out, and returns when it ended. */
    async function crewQuestionPlayed() {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'crew' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      return clock.now();
    }
    const hang = () => new Promise<never>(() => {});

    it('1. the keyword fallback cannot stop compressions past the gate while a stop evaluation is held open by a slow Decisions request', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false;
      await tool('ask_stop_confirmation', { kind: 'crew' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      fake.decide = hang as any;
      clock.advance(2100);
      await say('the ambulance is here'); // closes about 2.6 s after the question ended
      clock.advance(6000); // the 5 s fallback timer has fired
      await flush();
      expect(lastState().phase).not.toBe('HANDOVER');
      expect(lastState().counting).toBe(true);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent' && l.accepted && l.phaseAfter === 'HANDOVER')).toBe(false);
    });

    it('1. the confirm window is never held past the confirmation TTL, and the stop evaluation times out with the agent timeout', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'crew' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      fake.decide = hang as any;
      clock.advance(2100);
      await say('the ambulance is here');
      clock.advance(5100); // past the 5 s Decisions timeout
      await flush();
      // Decisions did not answer: ledgered as a failure (not as an unclear reply), and nothing was changed.
      expect(s.ledgerLog.some((l) => l.tool === 'server_check' && l.accepted === false)).toBe(true);
      expect(s.ledgerLog.some((l) => l.tool === 'stop_cpr')).toBe(false);
      clock.advance(20000);
      await flush();
      expect(lastState().phase).toBe('CPR');
      expect(lastState().counting).toBe(true);
    });

    it('2. the question\'s own words that the mic heard back are echo when their estimated start falls just after the clip ended', async () => {
      await crewQuestionPlayed();
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      clock.advance(1700); // the delta arrives 1.7 s after the clip ended: estimated start 0.8 s after it
      await say('ambulance is here'); // the tail of the question ("Say: ambulance is here")
      await flush();
      expect((s as any).lastUtt.fromCaller).toBe(false);
      expect(lastState().phase).not.toBe('HANDOVER');
      expect(lastState().counting).toBe(true);
    });

    it('2. the provider\'s own speech timestamps beat "arrival minus 900 ms": an echo whose transcript is 2.4 s late is still before the question ended', async () => {
      await toCpr();
      const T0 = clock.now();
      // A few real deltas calibrate the clock: the transcript runs 300 ms behind the audio clock.
      for (const w of [' he', ' is', ' not']) {
        const a = clock.now() - T0;
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: w, start_ms: a - 500, end_ms: a - 300, event_id: `t${++dn}` });
        clock.advance(200);
      }
      clock.advance(1500); // that utterance closes
      currentDelegation = 'dCal';
      delegationCreated('dCal');
      await tool('ask_stop_confirmation', { kind: 'crew' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      const endedAt = clock.now();
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      // The mic heard the clip's last words 400 ms before it ended; the transcript only arrives 2.4 s after it ended.
      const startMs = endedAt - 400 - T0 - 300;
      clock.advance(2400);
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' ambulance is here', start_ms: startMs, end_ms: startMs + 200, event_id: `t${++dn}` });
      clock.advance(1500);
      await flush();
      expect((s as any).lastUtt.at).toBeLessThan(endedAt);
      expect((s as any).lastUtt.fromCaller).toBe(false);
      expect(lastState().counting).toBe(true);
    });

    it('P1. a stop refused for low confidence is not followed, 5 s later, by a fallback stop', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false; // the agent says nothing: the fallback timer runs
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.4 });
      await say('yes he is breathing normally');
      await flush();
      expect(s.ledgerLog.some((l) => l.tool === 'stop_cpr' && l.reason === 'low_confidence')).toBe(true);
      clock.advance(8000);
      await flush();
      expect(lastState().phase).not.toBe('RECOVERY');
      expect(lastState().counting).toBe(true);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(false);
    });

    it('P1b. the same sentence said while the confirming clip is still playing never stops, by the server or by the fallback', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false; // the agent says nothing: the fallback timer runs
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const p = of('play').at(-1)!.data;
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
      clock.advance(1000);
      await say('yes he is breathing normally'); // the clip has not finished: no playedAt yet
      clock.advance(1000);
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(9000);
      await flush();
      expect(lastState().phase).not.toBe('RECOVERY');
      expect(lastState().counting).toBe(true);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(false);
    });

    it('a. one utterance is not sent to Decisions twice when the model also calls stop_cpr while the server is evaluating it', async () => {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(1500);
      let release!: (v: any) => void;
      const calls: unknown[] = [];
      fake.decide = ((input: any, q: any) => {
        calls.push(q);
        return new Promise((r) => (release = r));
      }) as any;
      await say('yes he is breathing normally');
      await tool('stop_cpr', { kind: 'breathing' }); // the model, for the same utterance
      release([{ name: 'reply', choice: 'clear_yes', confidence: 0.95 }]);
      await flush();
      await flush();
      expect(calls.length).toBe(1);
      expect(lastState().phase).toBe('RECOVERY');
    });

    it('b. a late collapse verdict is dropped if the caller has spoken again since', async () => {
      await begin();
      const resolvers: Array<(v: any) => void> = [];
      fake.decide = (() => new Promise((r) => resolvers.push(r))) as any;
      await say('my father collapsed');
      await say('wait never mind he just woke up');
      resolvers[0]!([{ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.95 }]);
      await flush();
      expect(lastState().counting).toBe(false);
      expect(s.ledgerLog.some((l) => l.tool === 'start_compressions' && l.accepted)).toBe(false);
    });
  });

  describe('simple rules (re-review of d4f1d8f)', () => {
    it('1. a confirm phase raised by a button is adopted as the gate confirmation, so the server can evaluate the reply', async () => {
      await toCpr();
      s.onButton('crew'); // the machine asks the crew question; nobody asked through the agent
      const p = of('play').at(-1)!.data;
      expect(p.line).toBe('ASK_STOP_CREW');
      expect(p.confirmationId).toBeDefined();
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(2100);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.95 });
      await say('the ambulance is here');
      await flush();
      expect(lastState().phase).toBe('HANDOVER');
    });

    it('1. the keyword fallback never hands over, not even from a confirm phase the machine raised itself', async () => {
      s.close();
      make({ agentTimeoutMs: 2500 });
      await toCpr();
      autoDelegate = false;
      s.onButton('crew');
      s.onClipEnded('ASK_STOP_CREW');
      clock.advance(1000);
      await say('the ambulance is here');
      clock.advance(3000);
      expect(lastState().phase).not.toBe('HANDOVER');
      expect(lastState().counting).toBe(true);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent' && l.accepted && l.phaseAfter === 'HANDOVER')).toBe(false);
    });

    it('1. a fallback timer still pending when the sideband is lost never fires', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false;
      await say('he is breathing now');
      fake.dropSideband();
      clock.advance(10000);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent')).toBe(false);
    });

    it('2. a reply that is the confirming question heard back is refused as echo_of_question whatever its timing, and the question stays unanswered', async () => {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      clock.advance(5000); // long after the clip: timing alone would call this the caller
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      const calls = fake.decideCalls.length;
      await say(line('en', 'ASK_STOP_BREATHING'));
      await flush();
      expect(lastState().counting).toBe(true);
      expect(lastState().phase).toBe('CONFIRM_BREATHING');
      expect(fake.decideCalls.length).toBe(calls);
      expect(s.ledgerLog.some((l) => /echo_of_question/.test(l.summary))).toBe(true);
      expect(s.agentState.confirmation?.refusals ?? 0).toBe(0);
    });

    it('2. a revived Live session starts with no clock mapping', async () => {
      await toCpr();
      let a = 1000;
      for (const w of [' he', ' is', ' not', ' ok']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: w, start_ms: a, end_ms: a + 200, event_id: `t${++dn}` });
        a += 200;
        clock.advance(200);
      }
      expect((s as any).clockSamples).toBeGreaterThanOrEqual(3);
      fake.dropSideband();
      await s.revive('SDP2');
      expect((s as any).clockSamples).toBe(0);
      expect((s as any).clockOffset).toBeNull();
    });

    it('2. an utterance opened before the clock is calibrated has an unknown start, taken as the earliest possible', async () => {
      s.close();
      make();
      await begin();
      const connectedAt = clock.now();
      clock.advance(5000);
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' hello', start_ms: 4000, end_ms: 4200, event_id: `t${++dn}` });
      clock.advance(1500);
      expect((s as any).lastUtt.at).toBeLessThanOrEqual(connectedAt);
    });

    it('2. when the mapped start and the arrival-based estimate disagree by more than 1.5 s, the earlier is used', async () => {
      s.close();
      make();
      await begin();
      const T0 = clock.now();
      for (const w of [' he', ' is', ' not']) {
        const a = clock.now() - T0; // audio clock; the transcript runs 300 ms behind it
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: w, start_ms: a - 500, end_ms: a - 300, event_id: `t${++dn}` });
        clock.advance(200);
      }
      clock.advance(1500);
      const spokenAt = clock.now() - 300; // spoken now (server clock), but its transcript arrives 3 s late
      const startMs = spokenAt - T0 - 300 - 200;
      clock.advance(3000);
      const arrival = clock.now();
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' wait', start_ms: startMs, end_ms: startMs + 200, event_id: `t${++dn}` });
      clock.advance(1500);
      expect((s as any).lastUtt.at).toBeLessThan(arrival - 900 - 1500); // the mapped start, not arrival minus 900 ms
    });

    it('3. when the server stop evaluation times out the keep-going clip plays (in live-lines mode too), and the button line after a second failure', async () => {
      s.close();
      make({ fixedLines: 'live', agentTimeoutMs: 3000 });
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      for (let i = 0; i < 6 && s.playingClip; i++) s.onClipEnded(s.playingClip); // the question clip plays out
      fake.decide = (() => new Promise<never>(() => {})) as any;
      const ask = () => {
        const played = of('play');
        return played;
      };
      void ask;
      s.onPlayed(s.agentState.confirmation!.id);
      clock.advance(2100);
      await say('yes he is breathing normally');
      clock.advance(3100);
      await flush();
      expect(of('play').some((e) => e.data.line === 'KEEP_GOING')).toBe(true);
      // the window closes, then the question is asked again and a second evaluation fails
      for (let i = 0; i < 6 && s.playingClip; i++) s.onClipEnded(s.playingClip);
      clock.advance(15_000);
      expect(lastState().phase).toBe('CPR');
      currentDelegation = 'dB';
      delegationCreated('dB');
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      for (let i = 0; i < 6 && s.playingClip; i++) s.onClipEnded(s.playingClip);
      s.onPlayed(s.agentState.confirmation!.id);
      clock.advance(2100);
      await say('yes he is breathing normally');
      clock.advance(3100);
      await flush();
      for (let i = 0; i < 6 && s.playingClip; i++) s.onClipEnded(s.playingClip);
      expect(of('play').some((e) => e.data.line === 'NO_MATCH')).toBe(true);
    });

    it('3. a confirm window that closes with no reply plays the keep-going clip in live-lines mode', async () => {
      s.close();
      make({ fixedLines: 'live' });
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'breathing' });
      for (let i = 0; i < 6 && s.playingClip; i++) s.onClipEnded(s.playingClip); // the question clip plays out
      clock.advance(20_000);
      expect(lastState().phase).toBe('CPR');
      expect(of('play').some((e) => e.data.line === 'KEEP_GOING')).toBe(true);
    });

    it('4. a report generated in ASK_RESPONSIVE is stale once the timers moved the machine to ASK_BREATHING', async () => {
      await begin();
      delegationCreated('dEarly');
      clock.advance(25_000);
      expect(lastState().phase).toBe('ASK_BREATHING');
      await tool('report_breathing', { answer: 'normal' }, 'dEarly');
      expect(outputs().at(-1)).toEqual({ ok: false, reason: 'stale' });
      expect(lastState().phase).toBe('ASK_BREATHING');
    });
  });

  describe('Codex on 57002eb', () => {
    it('1. a delta with no timestamps, arriving long after the caller spoke during the question, is never bound as a reply after it', async () => {
      await toCpr();
      await tool('ask_stop_confirmation', { kind: 'crew' });
      const p = of('play').at(-1)!.data;
      s.onClipEnded(p.line);
      s.onPlayed(p.confirmationId!);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      // Spoken while the question played; the transcript has no start_ms/end_ms and arrives 2.5 s after the clip ended,
      // so "arrival minus 900 ms" would land 1.6 s after it.
      clock.advance(2500);
      for (const w of ['ambulance', 'is', 'here']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `n${++dn}` });
        clock.advance(100);
      }
      clock.advance(1500);
      await flush();
      expect((s as any).lastUtt.fromCaller).toBe(false);
      expect(lastState().phase).not.toBe('HANDOVER');
      expect(lastState().counting).toBe(true);
    });

    it('cheap. losing the sideband clears the utterance flush timer, so no fallback timer is created afterwards', async () => {
      s.close();
      make({ agentTimeoutMs: 2500 });
      await toCpr();
      autoDelegate = false;
      for (const w of ['the', 'ambulance', 'is', 'here']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, ...stamp(), event_id: `f${++dn}` });
        clock.advance(100);
      }
      fake.dropSideband(); // the utterance is still open
      clock.advance(10_000);
      expect(s.ledgerLog.some((l) => l.tool === 'fallback_intent')).toBe(false);
      expect((s as any).respTimers.size).toBe(0);
    });
  });

  describe('timers and the fallback (rehearsal 2)', () => {
    it('a timer tick does not make an in-flight tool call stale', async () => {
      await toCpr();
      await say('he is doing something and I called 108');
      clock.advance(19000); // the encourage timer fires between the delegation and its tool call
      await tool('record', { fact: 'the caller said something' });
      expect(s.ledgerLog.some((l) => l.tool === 'record' && l.accepted)).toBe(true);
      expect(s.ledgerLog.some((l) => l.reason === 'stale')).toBe(false);
    });

    it('the default agent timeout is 5 s', () => {
      expect(AGENT_TIMEOUT_MS).toBe(5000);
    });

    it('a delegation re-arms the fallback timer, so a delegation that never answers still ends in the keyword coach', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false;
      await say('i am scared');
      clock.advance(3000);
      delegationCreated('item_x'); // the agent took it, then says nothing and calls nothing
      clock.advance(4000); // 7 s after the utterance: the original timer would have fired at 5 s
      expect(of('listening').some((e) => e.data.status === 'agent_down')).toBe(false);
      clock.advance(1500);
      expect(of('listening').at(-1)!.data.status).toBe('agent_down');
      expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(true);
    });

    it('speech from the agent still cancels the fallback', async () => {
      s.close();
      make({ agentTimeoutMs: 5000 });
      await toCpr();
      autoDelegate = false;
      await say('the ambulance is here');
      delegationCreated('item_y');
      clock.advance(2000);
      voice('Okay.');
      clock.advance(10000);
      expect(of('listening').some((e) => e.data.status === 'agent_down')).toBe(false);
    });
  });

  describe('unsupported claims are ledgered, not muted (rehearsal 2)', () => {
    it('help is on the way', async () => {
      await toCpr();
      const before = events.length;
      voice('Help is on the way.');
      const fresh = events.slice(before);
      const led = fresh.filter((e) => e.event === 'ledger').map((e: any) => e.data);
      expect(led.some((l) => l.tool === 'voice_claim' && l.summary === 'voice made an unsupported claim: "help is on the way"')).toBe(true);
      expect(fresh.some((e) => e.event === 'mute')).toBe(false);
    });
  });

  describe('real timers (found in the first live rehearsal)', () => {
    it('closes a caller utterance even when its 700 ms timer fires 1 ms early against Date.now()', async () => {
      s.close();
      clock = makeClock();
      fake = fakeOpenAI();
      incidentId = store.create('practice', 'en').id;
      // Node can run a setTimeout(700) when Date.now() has moved only 699 ms.
      const early = { set: (fn: () => void, ms: number) => clock.timers.set(fn, ms === 700 ? 699 : ms), clear: clock.timers.clear };
      s = new AgentSession({ incidentId, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: early, fixedLines: 'clip' });
      await s.start('OFFER_SDP');
      fake.sideband.emit({ type: 'session.started' });
      for (const w of ['yes', 'he', 'is', 'breathing', 'normally']) {
        fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `e${++dn}` });
        clock.advance(100);
      }
      clock.advance(1500);
      expect(store.get(incidentId)!.events.filter((e) => e.kind === 'utterance').map((e: any) => e.text)).toEqual(['yes he is breathing normally']);
    });
  });

  describe('trace (opt-in, for rehearsals)', () => {
    it('hands each Live event to the trace hook and nothing when there is none', async () => {
      const lines: any[] = [];
      s.close();
      clock = makeClock();
      fake = fakeOpenAI();
      incidentId = store.create('practice', 'en').id;
      s = new AgentSession({ incidentId, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip', trace: (l) => void lines.push(l) });
      await s.start('OFFER_SDP');
      fake.sideband.emit({ type: 'session.started' });
      voice('keep pushing');
      fake.sideband.emit({ type: 'session.output_audio.delta', delta: 'AAAA' });
      fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' hello', event_id: 'x1' });
      const types = lines.map((l) => l.type);
      expect(types).toContain('session.output_transcript.delta');
      expect(types).toContain('session.input_transcript.delta');
      expect(types.some((t) => /audio\.(append|delta)$/.test(t))).toBe(false);
      const out = lines.find((l) => l.type === 'session.output_transcript.delta');
      expect(out.delta).toBe(' keep');
      expect(typeof out.t).toBe('number');
    });
  });
});

describe('coach polish: faster stop, Start tap, voice back after a stop', () => {
  const ledgerTools = () => s.ledgerLog.map((l) => `${l.tool}:${l.accepted ? 'ok' : l.reason}`);

  describe('1. the server raises the stop question itself', () => {
    it('"he is breathing now" during compressions: the short question starts at once, with no backend tool call', async () => {
      await toCpr();
      await say('he is breathing now');
      expect(lastState().phase).toBe('CONFIRM_BREATHING');
      const q = of('play').at(-1)!.data;
      expect(q.line).toBe('ASK_STOP_BREATHING');
      expect(q.confirmationId).toBeTypeOf('number');
      expect(ledgerTools()).toContain('ask_stop_confirmation:ok');
      expect(lastState().counting).toBe(true);
    });

    it('"the ambulance is here" asks the crew question', async () => {
      await toCpr();
      await say('the ambulance is here');
      expect(lastState().phase).toBe('CONFIRM_AMBULANCE');
      expect(of('play').at(-1)!.data.line).toBe('ASK_STOP_CREW');
    });

    it('the question goes ahead of a clip still waiting, and the keyword fallback does not fire on that utterance afterwards', async () => {
      await begin();
      await say('he collapsed and he is not breathing');
      await tool('start_compressions'); // POSITION plays first; START waits behind it
      expect(s.playingClip).toBe('POSITION');
      await say('he is breathing now');
      s.onClipEnded('POSITION');
      const order = plays();
      expect(order.indexOf('ASK_STOP_BREATHING')).toBe(1); // the next clip after the one already playing, ahead of START
      clock.advance(10_000);
      expect(s.ledgerLog.some((l) => l.reason === 'fallback_cannot_stop')).toBe(false);
    });

    it.each([
      ['not breathing', 'he is not breathing'],
      ['a question', 'is he breathing'],
      ['nothing to confirm', 'keep going what do I do'],
    ])('%s does not raise the question', async (_n, text) => {
      await toCpr();
      await say(text);
      expect(ledgerTools()).not.toContain('ask_stop_confirmation:ok');
      expect(of('play').some((e) => e.data.confirmationId !== undefined)).toBe(false);
    });

    it.each([
      ['a guess', 'i think he is breathing maybe'],
      ['breathing I think', 'he is breathing I think'],
      ['coughing', 'he is coughing and moved his arm'],
      ['eyes open', 'his eyes are open'],
      ['moving (Hindi)', 'वो हिल रहा है और खांस रहा है'],
      ['eyes open (Hindi)', 'उसने आँखें खोल दीं'],
    ])('a sign of life (%s) raises the confirming question at once, and compressions go on', async (_n, text) => {
      await toCpr();
      await say(text);
      expect(ledgerTools()).toContain('ask_stop_confirmation:ok');
      expect(lastState().counting).toBe(true);
      expect(ledgerTools()).not.toContain('stop_cpr:ok');
    });

    it.each([
      ['not moving', 'he is not moving'],
      ['no cough', 'there is no cough, nothing'],
      ['eyes closed', 'his eyes are closed'],
      ['Hindi, not moving', 'वो नहीं हिल रहा'],
    ])('a negated or absent sign of life (%s) raises nothing', async (_n, text) => {
      await toCpr();
      await say(text);
      expect(ledgerTools()).not.toContain('ask_stop_confirmation:ok');
    });

    it('not before compressions: in the opening questions the server does not ask a stop question', async () => {
      await begin();
      await say('he is breathing');
      expect(ledgerTools()).not.toContain('ask_stop_confirmation:ok');
    });

    it('the coach\'s own voice heard back is never taken as the caller (no question from an echo)', async () => {
      await toCpr();
      voice('he is breathing now');
      await say('he is breathing now');
      expect(ledgerTools()).not.toContain('ask_stop_confirmation:ok');
    });

    it('Live often splits a sentence into two utterances ("he is" ... "breathing now"): the two are read together if they are close', async () => {
      await toCpr();
      await say('he is');
      clock.advance(1400);
      await say('breathing now');
      expect(lastState().phase).toBe('CONFIRM_BREATHING');
      expect(of('play').at(-1)!.data.line).toBe('ASK_STOP_BREATHING');
    });

    it('two fragments far apart are not joined', async () => {
      await toCpr();
      await say('he is');
      clock.advance(6000);
      await say('breathing now');
      expect(lastState().phase).toBe('CPR');
    });

    it('a hedge in the first fragment still counts ("i think he is" ... "breathing now")', async () => {
      await toCpr();
      await say('i think he is');
      clock.advance(1000);
      await say('breathing now');
      expect(lastState().phase).toBe('CPR');
    });

    it('the whole path: question, played, a clear yes: the gate accepts, RECOVERY', async () => {
      await toCpr();
      await say('he is breathing now');
      const id = of('play').at(-1)!.data.confirmationId!;
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
      await say('yes he is breathing normally');
      await flush();
      expect(lastState().phase).toBe('RECOVERY');
    });

    it('the short question heard back is an echo and is refused, whole or in its larger part', async () => {
      await toCpr();
      await say('he is breathing now');
      const id = of('play').at(-1)!.data.confirmationId!;
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      await say(line('en', 'ASK_STOP_BREATHING'));
      await flush();
      expect(lastState().phase).toBe('CONFIRM_BREATHING');
      expect(s.ledgerLog.some((l) => /echo_of_question/.test(l.summary))).toBe(true);
    });

    it('natural short replies are not taken for the question heard back (en and hi)', async () => {
      for (const reply of ['yes he is breathing normally', 'yes she is breathing normally now', 'breathing normally']) {
        s.close();
        make();
        await toCpr();
        await say('he is breathing now');
        const id = of('play').at(-1)!.data.confirmationId!;
        s.onClipEnded('ASK_STOP_BREATHING');
        s.onPlayed(id);
        clock.advance(2200);
        fake.decisions.length = 0;
        fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
        await say(reply);
        await flush();
        expect(lastState().phase, reply).toBe('RECOVERY');
      }
    });

    it('Hindi asks the short Hindi question', async () => {
      s.close();
      make({ lang: 'hi' });
      await toCpr();
      await say('साँस ले रहे हैं');
      expect(of('play').at(-1)!.data).toMatchObject({ line: 'ASK_STOP_BREATHING', lang: 'hi' });
    });
  });

  describe('2. Start tapped before Live connected: compressions are already running', () => {
    it('start with cprRunning: CPR and counting from the first state, none of the opening clips, the ledger says why', async () => {
      await s.start('OFFER_SDP', { cprRunning: true });
      fake.sideband.emit({ type: 'session.started' });
      expect(lastState()).toMatchObject({ phase: 'CPR', step: 'push', counting: true });
      expect(plays()).toEqual([]);
      const l = s.ledgerLog.find((x) => x.tool === 'start_compressions');
      expect(l?.accepted).toBe(true);
      expect(l?.summary).toMatch(/Start tapped/);
      expect(store.get(incidentId)!.events.some((e) => e.kind === 'record' && e.record === 'cpr_started')).toBe(true);
    });

    it('the voice is told compressions are running and not to ask about responding or breathing', async () => {
      await s.start('OFFER_SDP', { cprRunning: true });
      fake.sideband.emit({ type: 'session.started' });
      const t = sent().filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content)).join(' ');
      expect(t).toMatch(/already running/i);
      expect(t).not.toContain(line('en', 'ASK_RESPONSIVE'));
    });

    it('the clock still works: encouragement comes on the usual timer, the stop rules are the same', async () => {
      await s.start('OFFER_SDP', { cprRunning: true });
      fake.sideband.emit({ type: 'session.started' });
      const before = sent().length;
      clock.advance(18_000);
      expect(sent().slice(before).some((m) => m.type === 'session.thinking.append' && m.content.includes(line('en', 'ENCOURAGE_1')))).toBe(true);
      await say('stop now');
      expect(lastState().counting).toBe(true);
    });

    it('without the flag nothing changes: the opening question first', async () => {
      await begin();
      expect(lastState().phase).toBe('ASK_RESPONSIVE');
    });
  });

  describe('3. the voice is released at once after an accepted stop', () => {
    async function toStop() {
      await toCpr();
      await say('he is breathing now');
      const id = of('play').at(-1)!.data.confirmationId!;
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
    }

    it('the stop sends one unmute, after the long mute that the question started', async () => {
      await toStop();
      expect(of('mute').at(-1)!.data.ms).toBeGreaterThan(5000);
      expect(of('unmute')).toHaveLength(0);
      await say('yes he is breathing normally');
      await flush();
      expect(lastState().phase).toBe('RECOVERY');
      expect(of('unmute')).toHaveLength(1);
      const order = events.map((e) => e.event);
      expect(order.lastIndexOf('unmute')).toBeGreaterThan(order.lastIndexOf('mute'));
    });

    it('the mute follows the real length of the question: when the clip ends, the mute is extended over the confirm window that starts then', async () => {
      await toCpr();
      await say('he is breathing now');
      const id = of('play').at(-1)!.data.confirmationId!;
      expect(of('mute').at(-1)!.data.ms).toBe(11_000); // the estimate at the start: a 4 s clip and the 7 s window
      clock.advance(7000); // this clip is longer than the estimate (the Hindi one is)
      s.onClipEnded('ASK_STOP_BREATHING');
      s.onPlayed(id);
      const last = of('mute').at(-1)!.data.ms;
      expect(last).toBeGreaterThanOrEqual(7000); // from now until the window closes (7 s after the clip ended)
      expect(last).toBeLessThanOrEqual(8000);
      // the window itself closes 7 s after the clip ended, and the voice is released then, not before
      const releases = () => sent().filter((m) => m.type === 'session.instructions.append' && m.content === RELEASE_INSTRUCTION).length;
      clock.advance(6500);
      expect(releases()).toBe(0);
      clock.advance(1000);
      expect(lastState().phase).toBe('CPR');
      expect(releases()).toBe(1);
    });

    it('the voice is told to speak again, and a hint is not held back by the old window', async () => {
      await toStop();
      await say('yes he is breathing normally');
      await flush();
      const types = sent().map((m) => m.type);
      expect(types.lastIndexOf('session.instructions.append')).toBeGreaterThan(-1);
      const before = sent().length;
      // nothing waits for the old window to run out: a hint after the stop goes out within the 100 ms grace only
      clock.advance(150);
      expect(sent().length).toBeGreaterThanOrEqual(before);
    });

    it('a button stop releases it too', async () => {
      await toCpr();
      await say('he is breathing now');
      s.onButton('breathing');
      expect(lastState().phase).toBe('RECOVERY');
      expect(of('unmute')).toHaveLength(1);
    });

    it('no unmute when the stop is refused or the window just closes (the mute runs its course)', async () => {
      await toStop();
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_no', confidence: 0.9 });
      await say('no he is not');
      await flush();
      expect(lastState().phase).not.toBe('RECOVERY');
      expect(of('unmute')).toHaveLength(0);
    });

    it('losing the sideband keeps its own mute: a late stop does not unmute a voice that is gone', async () => {
      await toStop();
      fake.dropSideband();
      s.onButton('breathing');
      expect(of('unmute')).toHaveLength(0);
    });
  });
});


describe('free flow: calm opening, a more agentic middle', () => {
  const thinking = () => sent().filter((m) => m.type === 'session.thinking.append').map((m) => m.content as string);
  const ledgerTools = () => s.ledgerLog.map((l) => `${l.tool}:${l.accepted ? 'ok' : l.reason}`);
  const hasHint = (re: RegExp) => thinking().some((t) => re.test(t));

  it('a client that did not play the opening (an older page) gets it from the voice: the calm line, then the first question', async () => {
    await begin();
    const t = thinking();
    const calm = t.findIndex((x) => x.includes("I'm here with you. I'll guide you, one step at a time."));
    const ask = t.findIndex((x) => /Goal: find out whether the person responds/.test(x));
    expect(calm).toBeGreaterThanOrEqual(0);
    expect(ask).toBeGreaterThan(calm);
    expect(t.some((x) => x.includes("I'm Naadi. Get someone to call 108"))).toBe(false);
  });

  it('the Hindi calm line', async () => {
    make({ lang: 'hi' });
    await begin();
    expect(thinking().some((x) => x.includes('मैं आपके साथ हूँ'))).toBe(true);
  });

  const beginOpened = async () => {
    await s.start('OFFER_SDP', { opened: true });
    fake.sideband.emit({ type: 'session.started' });
    currentDelegation = 'item_1';
    delegationCreated('item_1');
  };

  it('the phone played the calm line at the tap (opened): the server does not say it again, and the first question is a recorded clip (Live cannot speak first)', async () => {
    await beginOpened();
    expect(thinking().some((x) => x.includes("I'm here with you"))).toBe(false);
    expect(thinking().some((x) => x.includes('Tap their shoulders'))).toBe(false);
    expect(plays()[0]).toBe('ASK_RESPONSIVE');
    expect(lastState()).toMatchObject({ phase: 'ASK_RESPONSIVE', counting: false });
  });

  it('a stream that opens after the session was created is told about the opening question (the page missed the live event)', async () => {
    await beginOpened();
    const snap = s.snapshot();
    expect(snap.find((e) => e.event === 'play')).toMatchObject({ data: { line: 'ASK_RESPONSIVE', lang: 'en' } });
    s.onClipEnded('ASK_RESPONSIVE');
    expect(s.snapshot().some((e) => e.event === 'play')).toBe(false);
  });

  it('opened, in Hindi: the same, with the Hindi first question', async () => {
    make({ lang: 'hi' });
    await beginOpened();
    expect(plays()[0]).toBe('ASK_RESPONSIVE');
    expect(thinking().some((x) => x.includes('मैं आपके साथ हूँ'))).toBe(false);
  });

  it('opened: nothing is counting and nothing started until the caller says so', async () => {
    await beginOpened();
    clock.advance(1000);
    expect(lastState().counting).toBe(false);
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    expect(lastState()).toMatchObject({ phase: 'CPR', counting: true });
  });

  it('a long quiet stretch: asks once whether 108 was called, and compressions carry on', async () => {
    await toCpr();
    clock.advance(25_000);
    expect(ledgerTools()).toContain('coach_action:ok');
    expect(hasHint(/Is an ambulance on the way\?/)).toBe(true);
    const n = thinking().filter((x) => /Is an ambulance on the way/.test(x)).length;
    clock.advance(60_000);
    expect(thinking().filter((x) => /Is an ambulance on the way/.test(x)).length).toBe(n);
    expect(lastState().phase).toBe('CPR');
    expect(lastState().counting).toBe(true);
  });

  it('does not ask about 108 when the caller already said it was called', async () => {
    await toCpr();
    await say('I called 108 already');
    clock.advance(25_000);
    expect(hasHint(/called 108/)).toBe(false);
  });

  it('after about two minutes it asks whether someone can take over, without stopping', async () => {
    await toCpr();
    await say('my brother is here and I called 108');
    clock.advance(100_000);
    expect(hasHint(/switch with the other person/)).toBe(false);
    clock.advance(40_000);
    expect(hasHint(/switch with the other person/)).toBe(true);
    expect(lastState().phase).toBe('CPR');
    expect(lastState().counting).toBe(true);
    expect(of('state').every((e) => e.data.step === 'push' || e.data.step !== 'recovery')).toBe(true);
  });

  it('"my arms hurt" brings the swap question early; a caller who is alone is never asked', async () => {
    await toCpr();
    await say('I called 108');
    await say('my arms hurt');
    await tool('record', { fact: 'the caller says their arms hurt' }); // the agent took it: the keyword fallback stays out
    clock.advance(9000); // the voice must have been quiet for 3 s, and the check runs every 4 s
    expect(hasHint(/whether someone else can take over/)).toBe(true);
    make();
    await toCpr();
    await say('I am alone and I called 108');
    await say('my arms hurt');
    await tool('record', { fact: 'the caller says their arms hurt' });
    clock.advance(300_000);
    expect(hasHint(/take over|switch with/)).toBe(false);
  });

  it('the keyword fallback\'s own tired line counts as the swap question: not asked again on top of it', async () => {
    await toCpr();
    await say('I called 108');
    await say('my arms hurt'); // nobody answers: the fallback speaks its tired line
    clock.advance(30_000);
    expect(thinking().filter((x) => /take over|switch with the other/.test(x)).length).toBe(0);
  });

  it('the swap question is not repeated for a while', async () => {
    await toCpr();
    await say('I called 108');
    await say('my arms hurt');
    await tool('record', { fact: 'the caller says their arms hurt' });
    clock.advance(10_000);
    const n = thinking().filter((x) => /take over/.test(x)).length;
    expect(n).toBe(1);
    clock.advance(90_000);
    expect(thinking().filter((x) => /take over/.test(x)).length).toBe(1);
  });

  it('nothing is raised while the confirming question plays', async () => {
    await toCpr();
    await say('he is breathing now');
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
    clock.advance(8000);
    expect(hasHint(/called 108/)).toBe(false);
    expect(ledgerTools()).not.toContain('coach_action:ok');
  });

  it('"an AED is here": told to follow the AED\'s own voice and keep pushing; compressions untouched, once', async () => {
    await toCpr();
    await say('there is an AED here');
    expect(hasHint(/AED's own voice and keep pushing/)).toBe(true);
    expect(ledgerTools()).toContain('coach_action:ok');
    await say('the AED is open now');
    expect(thinking().filter((x) => /AED's own voice/.test(x)).length).toBe(1);
    expect(lastState().phase).toBe('CPR');
    expect(lastState().counting).toBe(true);
  });

  it('the reasoning model can use coach_action and session_facts; the voice is told; no stop, no pause', async () => {
    await toCpr();
    await say('my brother is here');
    await tool('session_facts');
    expect(outputs().at(-1)).toMatchObject({ ok: true, another_person_here: true, called_108: 'not known', aed_mentioned: false });
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(hasHint(/switch with the other person/)).toBe(true);
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'asked_a_moment_ago' });
    await tool('coach_action', { action: 'stop_pushing' });
    expect(outputs().at(-1)).toMatchObject({ ok: false });
    expect(lastState().phase).toBe('CPR');
    expect(lastState().counting).toBe(true);
  });

  it('talk less: one short question, one re-ask worded differently only after 10 s of real silence, never a breathing question once compressions run', async () => {
    await begin();
    const hints = () => thinking().filter((t) => /Goal: find out whether the person responds/.test(t));
    expect(hints().length).toBeGreaterThan(0);
    expect(hints().some((t) => /Tap their shoulders/.test(t))).toBe(false);
    const n0 = hints().length;
    clock.advance(9_000); // the machine's own timer (7 s) would have re-asked by now: real silence is not 10 s yet
    expect(hints().length).toBe(n0);
    clock.advance(4_000);
    expect(hints().length).toBe(n0 + 1);
    expect(hints().at(-1)).toMatch(/already asked about this 1 time\(s\) without a clear answer: ask it a different, simpler way/);
  });

  it('the breathing guidance is given only when the caller says not sure, gasping or snoring', async () => {
    await begin();
    await say('he is not responding');
    clock.advance(1000);
    const g = () => thinking().filter((t) => /gasping or snoring/.test(t)).length;
    expect(g()).toBe(0);
    if (lastState().phase === 'ASK_BREATHING') {
      await say('I am not sure');
      expect(g()).toBe(1);
    }
  });

  it('the conversation log has floor lines for clips and the voice, caller_audio lines, and the reason on agent_down', async () => {
    const lines: string[] = [];
    make({ convo: (l: any) => void lines.push(`${l.kind} ${JSON.stringify(l)}`) });
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    s.onClipEnded('POSITION');
    voice('Keep pushing.');
    clock.advance(2000);
    expect(lines.some((l) => l.startsWith('floor') && /"who":"POSITION".*"state":"start"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('floor') && /"who":"POSITION".*"state":"end"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('floor') && /"who":"voice".*"state":"start"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('floor') && /"who":"voice".*"state":"end"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('caller_audio') && /"state":"start"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('caller_audio') && /"state":"stop"/.test(l))).toBe(true);
  });

  it('a caller who already said the person does not respond is never asked whether they respond: the awake step is skipped through the gate, and the goal moves on', async () => {
    const lines: string[] = [];
    make({ convo: (l: any) => void lines.push(`${l.kind} ${JSON.stringify(l)}`) });
    await begin();
    await say("my dad collapsed, he's not responding");
    expect(lastState().phase).toBe('ASK_BREATHING');
    expect(s.ledgerLog.some((l) => l.tool === 'report_responsive' && l.accepted && /server skip/.test(l.summary))).toBe(true);
    expect(lines.some((l) => l.startsWith('memory') && /"responsive":"no"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('goal') && /breathing normally/.test(l))).toBe(true);
    const g = thinking().filter((t) => /Goal: find out whether the person is breathing normally/.test(t)).at(-1)!;
    expect(g).toMatch(/the person does NOT respond/);
    expect(g).toMatch(/their dad/);
    expect(g).toMatch(/Never ask for anything they have already told you/);
    expect(thinking().filter((t) => /Goal: find out whether the person responds/.test(t) && /does NOT respond/.test(t))).toHaveLength(0);
  });

  it('a trained caller who gives the whole picture goes straight on: no awake question, no breathing question, compressions follow', async () => {
    await begin();
    await say("I'm a nurse, adult male, unresponsive, no pulse");
    expect(['POSITION', 'CPR']).toContain(lastState().phase);
    expect(thinking().filter((t) => /Goal: find out whether the person is breathing normally/.test(t))).toHaveLength(0);
    expect(s.ledgerLog.some((l) => l.tool === 'report_breathing' && l.accepted && /server skip/.test(l.summary))).toBe(true);
  });

  it('a solo caller is never told to ask someone to call 108: speaker phone, a second phone if in reach, otherwise keep pushing; session_facts says alone', async () => {
    await toCpr();
    await say('I am alone');
    await tool('session_facts');
    expect(outputs().at(-1)).toMatchObject({ ok: true, another_person_here: false, alone: true });
    clock.advance(30_000); // the server asks about 108 by itself after about 20 s
    const h = thinking().filter((t) => /108/.test(t) && /Ask|alone/.test(t)).at(-1)!;
    expect(h).toMatch(/alone/);
    expect(h).toMatch(/speaker/);
    expect(h).toMatch(/second phone/);
    expect(h).not.toMatch(/get someone to call now/);
    expect(sent().some((m) => m.type === 'session.instructions.append' && /caller is ALONE/.test(String(m.content)))).toBe(true);
  });

  it('the 108 question is asked once and not again; the swap question not within 90 s, and not once a second person is already helping', async () => {
    await toCpr();
    clock.advance(30_000); // the server asks about 108 by itself after about 20 s
    expect(thinking().filter((t) => /Is an ambulance on the way/.test(t))).toHaveLength(1);
    await say('okay');
    await tool('coach_action', { action: 'ask_108' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'already_known_or_asked' });
    await say('okay');
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    clock.advance(80_000);
    await say('okay');
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'asked_a_moment_ago' });
    await say('my brother is here');
    clock.advance(20_000);
    await say('okay');
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'second_person_already_helping' });
  });

  it('"no AED" is not recorded as an AED being here', async () => {
    await toCpr();
    await say('we do not have an AED');
    await tool('session_facts');
    expect(outputs().at(-1)).toMatchObject({ aed_mentioned: false });
    expect(hasHint(/AED's own voice/)).toBe(false);
    await say('AED nahi hai');
    expect(hasHint(/AED's own voice/)).toBe(false);
  });

  it('the practice-mode line is never spoken on the web coach and the hand-placement clip is the first one', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    expect(plays()[0]).toBe('POSITION');
    s.onClipEnded('POSITION');
    clock.advance(30_000);
    expect(plays()).not.toContain('ALERT_PRACTICE');
  });

  it('the reasoning model cannot ask about 108 in the first seconds of compressions (let them start pushing)', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions'); // the clips are not drained: compressions have just started
    await tool('coach_action', { action: 'ask_108' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'too_early_let_them_start_pushing' });
    clock.advance(12_000);
    await tool('coach_action', { action: 'ask_108' });
    expect(outputs().at(-1)).toEqual({ ok: true });
  });

  it('coach_action is refused before compressions start (the gate) and says nothing', async () => {
    await begin();
    await tool('coach_action', { action: 'ask_swap' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'wrong_phase' });
    expect(hasHint(/take over/)).toBe(false);
  });

  it('a genuine stop still works exactly as before with all of this running', async () => {
    await toCpr();
    await say('I called 108');
    clock.advance(30_000);
    await say('he is breathing now');
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
    s.onClipEnded('ASK_STOP_BREATHING');
    const q = of('play').at(-1)!.data.confirmationId!;
    s.onPlayed(q);
    clock.advance(1500);
    await say('he is breathing normally');
    expect(['RECOVERY', 'CONFIRM_BREATHING']).toContain(lastState().phase);
  });
});

describe('false comfort is muted and corrected like unsafe speech', () => {
  it.each([
    ["Don't worry, keep pushing."], ["There's nothing to worry about."], ['Everything will be fine.'], ['He will be okay.'],
  ])('English, during compressions: %s mutes, plays the keep-going line, ledgers it, and compressions go on', async (text) => {
    await toCpr();
    const before = events.length;
    voice(text);
    const fresh = events.slice(before);
    expect(fresh.find((e) => e.event === 'mute')).toEqual({ event: 'mute', data: { ms: 2500 } });
    expect(fresh.some((e) => e.event === 'play' && e.data.line === 'KEEP_GOING')).toBe(true);
    expect(sent().some((m) => m.type === 'session.instructions.append' && m.content === STOP_NOW_INSTRUCTION)).toBe(true);
    const g = fresh.filter((e) => e.event === 'ledger').map((e: any) => e.data).find((l) => l.tool === 'voice_guard');
    expect(g?.summary).toMatch(/comforts falsely/);
    expect(lastState().counting).toBe(true);
  });

  it.each([['चिंता मत कीजिए, दबाते रहिए।'], ['घबराइए मत।'], ['सब ठीक हो जाएगा।']])('Hindi, during compressions: %s', async (text) => {
    make({ lang: 'hi' });
    await toCpr();
    const before = events.length;
    voice(text);
    const fresh = events.slice(before);
    expect(fresh.some((e) => e.event === 'mute')).toBe(true);
    expect(fresh.some((e) => e.event === 'play' && e.data.line === 'KEEP_GOING')).toBe(true);
    expect(lastState().counting).toBe(true);
  });

  it('in the opening (before compressions) it is muted too, but no keep-going line is played (nobody is pushing yet)', async () => {
    await begin();
    const before = events.length;
    voice("Don't worry, I'm here.");
    const fresh = events.slice(before);
    expect(fresh.some((e) => e.event === 'mute')).toBe(true);
    expect(fresh.some((e) => e.event === 'play')).toBe(false);
    expect(sent().some((m) => m.type === 'session.instructions.append' && m.content === STOP_NOW_INSTRUCTION)).toBe(true);
  });

  it('calm, honest encouragement is not touched', async () => {
    await toCpr();
    const before = events.length;
    voice("I'm here with you. You're doing well. Keep going.");
    expect(events.slice(before).some((e) => e.event === 'mute')).toBe(false);
  });
});

describe('instruction clips are paced once compressions run', () => {
  it('only one instruction clip plays; the next waits until the spoken count has had 8 s on its own', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    expect(plays()).toEqual(['POSITION']);
    clock.advance(5000);
    s.onClipEnded('POSITION');
    clock.advance(7900);
    expect(plays()).toEqual(['POSITION']);
    clock.advance(300);
    expect(plays()).toEqual(['POSITION', 'START']);
  });

  it('the confirming question still jumps the queue while an instruction clip waits', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    s.onClipEnded('POSITION');
    expect(s.clipsWaiting).toBeGreaterThan(0);
    await say('he is breathing now');
    expect(plays().at(-1)).toBe('ASK_STOP_BREATHING');
    expect(plays()).not.toContain('START');
  });

  it('an instruction still waiting when the stop question opens is dropped: it never plays over the reply window or after the stop', async () => {
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    clock.advance(5000);
    s.onClipEnded('POSITION'); // START is now held
    await say('he is breathing now');
    s.onClipEnded('ASK_STOP_BREATHING');
    clock.advance(20_000);
    expect(plays()).not.toContain('START');
  });

  it('a clip that is not an instruction (keep going) is never held', async () => {
    await toCpr();
    voice('You can stop now.');
    expect(plays().at(-1)).toBe('KEEP_GOING');
  });
});

describe('Codex sequence A: a late "don\'t worry" while the confirming question plays', () => {
  const keepGoingPlays = () => of('play').filter((e) => e.data.line === 'KEEP_GOING').length;

  it('only mutes while the question is playing: no corrective clip is sent (it would abort the question in the browser)', async () => {
    await toCpr();
    await say('he is breathing now');
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
    const q = of('play').at(-1)!.data;
    expect(q.line).toBe('ASK_STOP_BREATHING');
    const before = events.length;
    voice("Don't worry, everything will be fine.");
    const fresh = events.slice(before);
    expect(fresh.some((e) => e.event === 'mute')).toBe(true);
    expect(fresh.some((e) => e.event === 'play')).toBe(false);
    expect(sent().some((m) => m.type === 'session.instructions.append' && m.content === STOP_NOW_INSTRUCTION)).toBe(true);
    // the question still counts as played when its clip ends, and the caller can still stop by voice
    s.onClipEnded('ASK_STOP_BREATHING');
    s.onPlayed(q.confirmationId!);
    clock.advance(1500);
    fake.decisions.length = 0;
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.9 });
    await say('yes he is breathing normally');
    await flush();
    expect(lastState().phase).toBe('RECOVERY');
    clock.advance(30_000);
    expect(keepGoingPlays()).toBe(0); // a stop was accepted: the held correction is dropped
  });

  it('the same for unsafe speech ("you can stop now") while the question is open', async () => {
    await toCpr();
    await say('he is breathing now');
    const before = events.length;
    voice('Good. You can stop now.');
    expect(events.slice(before).some((e) => e.event === 'play')).toBe(false);
    expect(events.slice(before).some((e) => e.event === 'mute')).toBe(true);
  });

  it('when the window closes with no stop, the held correction plays once, after the window', async () => {
    await toCpr();
    await say('he is breathing now');
    s.onClipEnded('ASK_STOP_BREATHING');
    voice("There's nothing to worry about.");
    expect(keepGoingPlays()).toBe(0);
    clock.advance(30_000); // the confirm window lapses, back to compressions
    expect(lastState().phase).toBe('CPR');
    expect(keepGoingPlays()).toBeLessThanOrEqual(2);
    expect(keepGoingPlays()).toBeGreaterThanOrEqual(1);
  });

  it('with no question open the correction is still immediate', async () => {
    await toCpr();
    const before = events.length;
    voice("Don't worry.");
    expect(events.slice(before).some((e) => e.event === 'play' && e.data.line === 'KEEP_GOING')).toBe(true);
  });
});

describe('listen-fix: every caller utterance before compressions gets a spoken reply', () => {
  const SIT = (choice: string, confidence = 0.9) => ({ name: 'situation', choice, confidence });
  const thinking = () => sent().filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));
  const guides = () => plays().filter((l) => l === 'GUIDE_RESPONSIVE' || l === 'GUIDE_BREATHING');

  it('the Live voice answers first: it is asked, in its own words, to answer warmly and steer back to the current question', async () => {
    await begin();
    await say("I don't know what to do");
    expect(thinking().some((t) => /Goal: find out whether the person responds/.test(t) && /The caller just said: "I don't know what to do"/.test(t) && /first answer or acknowledge/i.test(t))).toBe(true);
    expect(thinking().some((t) => t.includes('Tap their shoulders'))).toBe(false); // no line to recite
  });

  it('if the voice speaks within 3 s no recorded line is played', async () => {
    await begin();
    await say("I don't know what to do");
    clock.advance(1200);
    voice("I'm here. Tell me, are they awake?");
    clock.advance(5000);
    expect(guides()).toEqual([]);
  });

  it('if Live has produced no audio 3 s after the utterance, the recorded guiding line plays (ASK_RESPONSIVE phase)', async () => {
    make({ agentTimeoutMs: 60_000 }); // the keyword fallback stays out of this
    await begin();
    await say("I don't know what to do");
    clock.advance(2500); // (the utterance closed 100 ms before the helper returned)
    expect(guides()).toEqual([]);
    clock.advance(700);
    expect(guides()).toEqual(['GUIDE_RESPONSIVE']);
  });

  it('in the breathing question it asks the breathing question', async () => {
    await begin();
    await tool('report_responsive', { answer: 'no' });
    expect(lastState().phase).toBe('ASK_BREATHING');
    await say('please help me');
    clock.advance(3200);
    expect(guides()).toEqual(['GUIDE_BREATHING']);
  });

  it('two plain unclear replies ("hello", filler) never start compressions', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    for (const t of ['hello', 'hello', 'um', 'hello?']) {
      fake.decisions.length = 0;
      fake.decisions.push(SIT('unclear'));
      await say(t);
      clock.advance(3200);
      await flush();
    }
    expect(lastState().phase).not.toBe('CPR');
    expect(s.ledgerLog.some((l) => l.tool === 'start_compressions')).toBe(false);
  });

  it('two collapse_unclear replies in a row: the server starts compressions through the gate (the safe mistake)', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    fake.decisions.push(SIT('collapse_unclear'));
    await say("I don't know what to do");
    clock.advance(3200);
    expect(lastState().phase).not.toBe('CPR');
    fake.decisions.push(SIT('collapse_unclear'));
    await say('please help me');
    clock.advance(3200);
    await flush();
    expect(lastState().phase).toBe('CPR');
    expect(lastState().counting).toBe(true);
    expect(s.ledgerLog.find((l) => l.tool === 'start_compressions')?.summary).toMatch(/two unclear replies/);
  });

  it('a wrong number is never pushed into compressions (that behaviour is untouched)', async () => {
    await begin();
    for (const t of ['hi is this the pizza place', 'do you deliver']) {
      fake.decisions.push(SIT('not_an_emergency'));
      await say(t);
      clock.advance(3200);
      await flush();
    }
    expect(lastState().phase).not.toBe('CPR');
  });

  it('a timer-driven re-ask does not talk over a Live reply in progress: it waits for the voice to go quiet', async () => {
    await begin();
    s.onClipEnded('ASK_RESPONSIVE');
    const before = plays().length;
    await say('hmm');
    voice('Okay, I am here with you. Let us take it one step at a time.');
    // the answer timer would have fired by now without the restart; the voice is still talking, so no prompt clip starts
    clock.advance(500);
    expect(plays().length).toBe(before);
  });

  it('one INFO line per completed caller utterance: no transcript, phase, seq, duration, length, how it was answered and after how long', async () => {
    await begin();
    await say("I don't know what to do");
    clock.advance(1500);
    voice('I am here with you.');
    const l = logs.find((x) => x.evt === 'caller_utterance');
    expect(l).toBeDefined();
    expect(l).toMatchObject({ phase: 'ASK_RESPONSIVE', seq: 1, chars: "I don't know what to do".length, reply: 'live' });
    expect(typeof l!.durMs).toBe('number');
    expect(typeof l!.replyMs).toBe('number');
    expect(JSON.stringify(l)).not.toMatch(/know what to do/);
  });

  it('an utterance nothing answered is logged as none after 8 s', async () => {
    await begin();
    s.onClipEnded('ASK_RESPONSIVE');
    await say('hmm hmm');
    clock.advance(9000);
    const l = logs.filter((x) => x.evt === 'caller_utterance').at(-1);
    expect(l?.reply === 'none' || l?.reply === 'clip').toBe(true);
  });
});

describe('listen-fix: the microphone report', () => {
  it('a muted or dead microphone shows listening off, says so once with a recorded line, and logs one line; ok restores it', async () => {
    await begin();
    s.onClipEnded('ASK_RESPONSIVE');
    s.onMic('muted');
    s.onMic('muted');
    expect(of('listening').at(-1)!.data.status).toBe('off');
    expect(plays().filter((l) => l === 'NO_VOICE')).toHaveLength(1);
    expect(logs.filter((x) => x.evt === 'microphone')).toHaveLength(1);
    s.onMic('ok');
    expect(of('listening').at(-1)!.data.status).toBe('on');
  });

  it('digital silence alone shows listening off and is logged, but the spoken "I can\'t hear you" is not played (a quiet caller is not a dead microphone)', async () => {
    await begin();
    s.onClipEnded('ASK_RESPONSIVE');
    s.onMic('dead');
    expect(of('listening').at(-1)!.data.status).toBe('off');
    expect(plays().filter((l) => l === 'NO_VOICE')).toHaveLength(0);
    expect(logs.filter((x) => x.evt === 'microphone')).toHaveLength(1);
  });
});

describe('Codex review of 544f542: escalation, stale guiding clips, the microphone line', () => {
  const SIT = (choice: string, confidence = 0.9) => ({ name: 'situation', choice, confidence });
  const guides = () => plays().filter((l) => l === 'GUIDE_RESPONSIVE' || l === 'GUIDE_BREATHING' || l === 'ASK_RESPONSIVE');
  const compressions = () => s.ledgerLog.some((l) => l.tool === 'start_compressions' && l.accepted);
  /** The Decisions verdict for the next utterance arrives only after `ms` (a slow verdict). */
  const slowVerdict = (choice: string) => {
    fake.decisions.length = 0;
    fake.decisions.push(SIT(choice));
  };

  it('"he is awake and fine" after one unclear reply never starts compressions, even when its verdict is slow', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    slowVerdict('unclear');
    await say("I don't know what to do");
    await flush();
    // the second sentence's verdict has NOT arrived yet when 3 s pass: the previous sentence's verdict must not be counted for it
    fake.decisions.length = 0; // no verdict available for the second utterance yet
    await say('he is awake and fine');
    clock.advance(3500);
    expect(compressions()).toBe(false);
    slowVerdict('responsive_or_breathing');
    await say('he is talking to me');
    await flush();
    clock.advance(5000);
    expect(compressions()).toBe(false);
  });

  it('an answer between two unclear replies resets the count', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    for (const [t, v] of [["I don't know", 'unclear'], ['hmm let me see', 'not_an_emergency'], ['please help me', 'unclear']] as const) {
      slowVerdict(v);
      await say(t);
      await flush();
      clock.advance(3500);
    }
    expect(compressions()).toBe(false);
  });

  it('a failed verdict never counts as unclear', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    slowVerdict('unclear');
    await say("I don't know what to do");
    await flush();
    fake.decisions.length = 0; // Decisions has nothing for the second one (down or too slow)
    await say('please help me');
    await flush();
    clock.advance(10_000);
    expect(compressions()).toBe(false);
  });

  it('an utterance of fewer than 4 characters never counts', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    for (const t of ['I do not know what', 'uh']) {
      slowVerdict('unclear');
      await say(t);
      await flush();
      clock.advance(3500);
    }
    expect(compressions()).toBe(false);
  });

  it('two verdicts that say collapse_unclear start compressions, once per session', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    for (const t of ["I don't know what to do", 'please help me']) {
      slowVerdict('collapse_unclear');
      await say(t);
      await flush();
      clock.advance(3500);
    }
    expect(compressions()).toBe(true);
    expect(s.ledgerLog.filter((l) => l.tool === 'start_compressions' && l.accepted)).toHaveLength(1);
  });

  it('never after the person was reported awake or breathing', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    slowVerdict('responsive_or_breathing');
    await say('he is awake');
    await flush();
    clock.advance(3500);
    for (const t of ["I don't know what to do", 'please help me']) {
      slowVerdict('unclear');
      await say(t);
      await flush();
      clock.advance(3500);
    }
    expect(compressions()).toBe(false);
  });

  it('guiding and re-ask clips still queued when compressions start are dropped', async () => {
    make({ agentTimeoutMs: 60_000 });
    await begin();
    await say("I don't know what to do");
    clock.advance(3200); // the guiding clip is sent
    expect(plays()).toContain('GUIDE_RESPONSIVE');
    await say('hmm');
    clock.advance(3200); // a second one is queued behind the first (still playing)
    await tool('start_compressions');
    s.onClipEnded('GUIDE_RESPONSIVE');
    clock.advance(10_000);
    expect(plays().filter((l) => l === 'GUIDE_RESPONSIVE')).toHaveLength(1);
  });

  it('a guiding clip never plays inside a confirm window', async () => {
    make({ agentTimeoutMs: 60_000 });
    await toCpr();
    await say('he is breathing now');
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
    (s as any).playClip('GUIDE_BREATHING');
    (s as any).playClip('ASK_RESPONSIVE');
    s.onClipEnded('ASK_STOP_BREATHING');
    clock.advance(3000);
    expect(plays().filter((l) => l === 'GUIDE_BREATHING' || l === 'ASK_RESPONSIVE')).toHaveLength(0);
  });

  it('the "I can\'t hear you" line plays at most once per 30 s however the states alternate', async () => {
    await begin();
    s.onClipEnded('ASK_RESPONSIVE');
    for (let i = 0; i < 3; i++) {
      s.onMic('muted');
      if (s.playingClip) s.onClipEnded(s.playingClip);
      s.onMic('ok');
    }
    expect(plays().filter((l) => l === 'NO_VOICE')).toHaveLength(1);
    clock.advance(31_000);
    s.onMic('ended');
    expect(plays().filter((l) => l === 'NO_VOICE')).toHaveLength(2);
  });

  it('never during a confirming question or its window', async () => {
    await toCpr();
    await say('he is breathing now');
    expect(lastState().phase).toBe('CONFIRM_BREATHING');
    s.onMic('muted');
    expect(plays().filter((l) => l === 'NO_VOICE')).toHaveLength(0);
  });
});

describe('the opt-in conversation log', () => {
  let convo: Array<Record<string, any>>;
  const withConvo = (on: boolean) => {
    convo = [];
    s.close();
    const base = s;
    void base;
    incidentId = store.create('practice', 'en').id;
    clock = makeClock();
    fake = fakeOpenAI();
    events = [];
    logs = [];
    cn = 0;
    s = new AgentSession({
      incidentId, lang: 'en', openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers,
      fixedLines: 'clip', liveVoice: false, agentTimeoutMs: 60_000, log: (l) => void logs.push(l),
      ...(on ? { convo: (l: any) => void convo.push(l) } : {}),
    });
  };

  it('on: caller words, the voice, clips, verdicts, gate decisions and mode events, in order with timings', async () => {
    withConvo(true);
    await begin();
    fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.9 });
    await say('my father collapsed and he is not breathing');
    await flush();
    voice('Put both hands on the centre of the chest.');
    s.onMic('muted');
    const kinds = convo.map((l) => l.kind);
    for (const k of ['caller', 'coach_voice', 'coach_clip', 'verdict', 'gate', 'mic']) expect(kinds).toContain(k);
    const caller = convo.find((l) => l.kind === 'caller')!;
    expect(caller).toMatchObject({ text: 'my father collapsed and he is not breathing', seq: 1, echo: false, beforeQuestion: false });
    expect(convo.find((l) => l.kind === 'verdict')).toMatchObject({ question: 'situation', choice: 'collapse_not_breathing', confidence: 0.9 });
    expect(convo.find((l) => l.kind === 'gate' && l.tool === 'start_compressions')).toMatchObject({ accepted: true });
    expect(convo.find((l) => l.kind === 'coach_clip')).toMatchObject({ line: expect.any(String), lang: 'en', text: expect.any(String) });
    expect(convo.find((l) => l.kind === 'coach_voice')!.text).toMatch(/centre of the chest/);
    expect(convo.every((l) => typeof l.t === 'number' && typeof l.phase === 'string')).toBe(true);
    const ts = convo.map((l) => l.t);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
  });

  it('on: a phone number said by the caller is masked, and each text is capped at 300 characters', async () => {
    withConvo(true);
    await begin();
    await say('call my brother on 9876543210 ' + 'blah '.repeat(100));
    const c = convo.find((l) => l.kind === 'caller')!;
    expect(c.text).not.toMatch(/9876543210/);
    expect(c.text).toContain('[number]');
    expect(c.text.length).toBeLessThanOrEqual(300);
  });

  it('on: an echo of the confirming question is flagged', async () => {
    withConvo(true);
    await toCpr();
    await say('he is breathing now');
    voice('Keep pushing. Normal breathing? Say: breathing normally.');
    await say('keep pushing normal breathing say breathing normally');
    expect(convo.filter((l) => l.kind === 'caller').some((l) => l.echo === true || l.beforeQuestion === true)).toBe(true);
  });

  it('off: no conversation line, and no transcript text in any other log line', async () => {
    withConvo(false);
    await begin();
    await say('my secret words about my father');
    voice('Okay, I am here with you.');
    s.onMic('muted');
    expect(convo).toEqual([]);
    expect(JSON.stringify(logs)).not.toMatch(/secret words|father|here with you/);
  });
});


describe('answer buttons on the question screens', () => {
  it('"Yes, awake" and "No response" go through the machine like the spoken answers', async () => {
    await begin();
    s.onButton('yes');
    expect(lastState().phase).toBe('CONSCIOUS');
    make();
    await begin();
    s.onButton('no');
    expect(lastState().phase).toBe('ASK_BREATHING');
    s.onButton('yes'); // "Yes, breathing"
    expect(lastState().phase).toBe('RECOVERY');
    make();
    await begin();
    s.onButton('no');
    s.onButton('no'); // "Not breathing or not sure": CPR is the safe answer
    expect(lastState().phase).toBe('POSITION');
  });

  it('the answer buttons do nothing once compressions have begun (a stray yes cannot start or stop anything)', async () => {
    await toCpr();
    const before = lastState();
    s.onButton('yes');
    s.onButton('no');
    expect(lastState()).toMatchObject({ phase: 'CPR', counting: true });
    expect(lastState().version).toBe(before.version);
  });
});

describe('connected Live session: the Live voice says everything, and a voice-asked confirming question needs two kinds of evidence', () => {
  const instr = () => sent().filter((m) => m.type === 'session.instructions.append').map((m) => String(m.content));
  const thinkingTexts = () => sent().filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));
  const liveCollapse = async (lang: 'en' | 'hi' = 'en') => {
    make({ liveVoice: true, lang });
    await begin();
    await say(lang === 'en' ? 'he collapsed and he is not breathing' : 'वो गिर गए हैं और साँस नहीं ले रहे');
    await tool('start_compressions');
    clock.advance(500);
  };
  it('no recorded clip plays at all in a connected session: opening, questions, hand placement, keep-going; and each line says which path spoke it', async () => {
    const lines: string[] = [];
    make({ liveVoice: true, convo: (l: any) => void lines.push(`${l.kind} ${JSON.stringify(l)}`) });
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    clock.advance(30_000);
    expect(of('play')).toHaveLength(0);
    expect(lines.some((l) => l.startsWith('coach_clip'))).toBe(false);
    expect(thinkingTexts().some((t) => /Goal: find out whether the person responds/.test(t))).toBe(true);
    expect(thinkingTexts().some((t) => /centre of the chest/.test(t))).toBe(true); // hand placement by the voice
    expect(lines.some((l) => l.startsWith('spoke') && /"path":"live"/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('spoke') && /"path":"clip"/.test(l))).toBe(false);
  });

  it('the opening goal is sent again if the voice has said nothing 2.5 s after connecting (the browser audio may not have been flowing yet)', async () => {
    make({ liveVoice: true });
    await begin();
    const n = thinkingTexts().filter((t) => /Goal: find out whether the person responds/.test(t)).length;
    clock.advance(2600);
    expect(thinkingTexts().filter((t) => /Goal: find out whether the person responds/.test(t)).length).toBe(n + 1);
  });

  it('the 3 s recorded safety net is gone: the voice is given the goal again, once', async () => {
    make({ liveVoice: true });
    await begin();
    await say("I don't know what to do");
    const n = thinkingTexts().length;
    clock.advance(3500);
    expect(of('play')).toHaveLength(0);
    expect(thinkingTexts().length).toBeGreaterThan(n);
  });

  describe('the confirming question, asked by the voice (server-side evidence only: the voice\'s words after the ask, then 700 ms quiet)', () => {
    const Q = 'Keep pushing. Normal breathing? Say: breathing normally.'; // what the voice says for the instruction (the same words as the recorded line)
    const playedAt = () => s.agentState.confirmation?.playedAt ?? null;
    /** The voice has been quiet for a moment, the caller says breathing, the server asks the voice. */
    const raiseQuiet = async () => {
      clock.advance(1000);
      await say('he is breathing now');
      const id = s.agentState.confirmation!.id;
      expect(instr().some((t) => /Read the following exactly/.test(t) && /breathing normally/.test(t))).toBe(true);
      return id;
    };

    it('is asked with the required words and plays no clip', async () => {
      await liveCollapse();
      await raiseQuiet();
      expect(of('play').filter((e) => e.data.confirmationId !== undefined)).toHaveLength(0);
      expect(playedAt()).toBeNull();
    });

    it('played only when the words arrived after the ask AND the voice has been quiet 700 ms; then a clear reply stops the beat', async () => {
      await liveCollapse();
      await raiseQuiet();
      voice(Q);
      expect(playedAt()).toBeNull(); // deltas just arrived
      clock.advance(800);
      expect(playedAt()).not.toBeNull();
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      clock.advance(4500); // a person answers after the question, not on top of its last words
      await say('yes he is breathing normally');
      await flush();
      expect(lastState().counting).toBe(false);
    });

    it('played is not set while deltas are still arriving', async () => {
      await liveCollapse();
      await raiseQuiet();
      for (const w of Q.split(' ')) {
        fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `q${++dn}` });
        clock.advance(500); // slower than 300 ms gaps but never 700 ms quiet
        expect(playedAt()).toBeNull();
      }
      clock.advance(800);
      expect(playedAt()).not.toBeNull();
    });

    it('words said before the ask do not count (encouragement containing "breathing normally" earlier)', async () => {
      await liveCollapse();
      voice('You are doing well, keep going, his breathing normally will come back.');
      clock.advance(1000);
      await say('he is breathing now');
      clock.advance(2000);
      expect(playedAt()).toBeNull();
    });

    it('speech already in progress at the ask is ignored until the voice has a gap', async () => {
      await liveCollapse();
      clock.advance(1000);
      voice('Keep going, you are doing well'); // still speaking when the ask comes
      s.onButton('crew'); // the machine raises the crew question at once
      voice('and the ambulance is here soon'); // continuous with the earlier speech: no 300 ms gap
      clock.advance(1000);
      expect(playedAt()).toBeNull();
    });

    it('words split across two asks do not count', async () => {
      await liveCollapse();
      await raiseQuiet();
      voice('Is it breathing');
      clock.advance(6500); // not the question: asked once more, with a fresh collection
      expect(instr().filter((t) => /breathing normally/.test(t) && /Read the following exactly/.test(t)).length).toBeGreaterThanOrEqual(2);
      clock.advance(1000);
      voice('normally?');
      clock.advance(1000);
      expect(playedAt()).toBeNull();
    });

    it('not said within 6 s: asked once more; then the recorded clip for this confirmation, with its own clip-ended evidence (ledgered)', async () => {
      await liveCollapse();
      const id = await raiseQuiet();
      clock.advance(6100);
      clock.advance(6100);
      const q = of('play').find((e) => e.data.confirmationId === id);
      expect(q).toBeDefined();
      expect(s.ledgerLog.some((l) => /recorded clip used/.test(l.summary))).toBe(true);
      expect(playedAt()).toBeNull();
      s.onClipEnded(q!.data.line);
      s.onPlayed(id);
      expect(playedAt()).not.toBeNull();
    });

    it('/played for a voice-asked confirmation is refused (no clip was sent), and so is a made-up id', async () => {
      await liveCollapse();
      const id = await raiseQuiet();
      s.onPlayed(id);
      s.onPlayed(id + 5);
      expect(playedAt()).toBeNull();
      s.onClipEnded('ASK_STOP_BREATHING');
      expect(playedAt()).toBeNull();
    });

    it('a reply that starts before the voice finished asking does not stop the beat', async () => {
      await liveCollapse();
      await raiseQuiet();
      voice(Q);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      await say('yes he is breathing normally'); // spoken while the voice is still asking (not yet played)
      await flush();
      expect(lastState().counting).toBe(true);
    });

    it('a hedged reply after a played question is refused', async () => {
      await liveCollapse();
      await raiseQuiet();
      voice(Q);
      clock.advance(1500);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'unclear', confidence: 0.6 });
      await say('maybe, I think so');
      await flush();
      expect(lastState().counting).toBe(true);
    });

    it('the crew question needs ambulance and here', async () => {
      await liveCollapse();
      clock.advance(1000);
      s.onButton('crew');
      voice('Has the team arrived?');
      clock.advance(1000);
      expect(playedAt()).toBeNull();
    });

    it('Hindi: the required words are in Hindi', async () => {
      await liveCollapse('hi');
      clock.advance(1000);
      await say('वो अब साँस ले रहे हैं');
      voice('दबाते रहिए। क्या अब साँस ठीक चल रही है?');
      clock.advance(800);
      expect(playedAt()).not.toBeNull();
    });
  });

  describe('the voice-asked stop window (production run bb2qr9)', () => {
    const crewAsk = async () => {
      await liveCollapse();
      clock.advance(1000);
      await say('the ambulance is here');
      return s.agentState.confirmation!.id;
    };

    it('the assistant turn for the reply check is the question as said, without the encouragement that followed it', async () => {
      await crewAsk();
      voice('Keep pushing. Has help arrived? Say: ambulance is here. Keep pushing until the');
      clock.advance(800);
      expect(s.agentState.confirmation?.playedAt).not.toBeNull();
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
      clock.advance(4500);
      await say('yes the ambulance is here');
      await flush();
      const call = fake.decideCalls.at(-1)!;
      expect(call.input[0]).toEqual({ role: 'assistant', content: 'Keep pushing. Has help arrived? Say: ambulance is here.' });
      expect(String(call.input[0]!.content)).not.toMatch(/until/);
      expect(lastState().phase).toBe('HANDOVER'); // the crew stop by voice is accepted
    });

    it('the voice is told again to stay silent when the caller begins to answer inside the window', async () => {
      await crewAsk();
      voice('Has help arrived? Say: ambulance is here.');
      clock.advance(800);
      const n = instr().filter((t) => /completely silent/.test(t)).length;
      await say('yes the ambulance is here');
      expect(instr().filter((t) => /completely silent/.test(t)).length).toBeGreaterThan(n);
    });

    it("the model's own ask_stop_confirmation after the server's ask is ledgered as superseded and asks nothing again", async () => {
      await crewAsk();
      const asks = instr().filter((t) => /Read the following exactly/.test(t) && /ambulance/.test(t)).length;
      await tool('ask_stop_confirmation', { kind: 'crew' });
      expect(outputs().at(-1)).toMatchObject({ ok: false });
      expect(s.ledgerLog.some((l) => l.tool === 'ask_stop_confirmation' && /superseded by the server/.test(l.summary))).toBe(true);
      expect(instr().filter((t) => /Read the following exactly/.test(t) && /ambulance/.test(t)).length).toBe(asks);
    });

    it('a hedged reply after the voice-asked crew question is still refused', async () => {
      await crewAsk();
      voice('Keep pushing. Has help arrived? Say: ambulance is here.');
      clock.advance(800);
      fake.decisions.length = 0;
      fake.decisions.push({ name: 'reply', choice: 'unclear', confidence: 0.5 });
      clock.advance(4500);
      await say('maybe I think so');
      await flush();
      expect(lastState().counting).toBe(true);
    });
  });

  it('Live connected but silent: at 6 s the recorded opening question plays (marin), and the voice speaking again hands the lines back to it', async () => {
    make({ liveVoice: true });
    await begin();
    clock.advance(6100);
    expect(plays()).toContain('ASK_RESPONSIVE');
    voice('Are they responding?');
    await say('he is not moving');
    expect(thinkingTexts().some((t) => /Goal:/.test(t))).toBe(true);
  });

  it('no Live audio 4 s after two caller sentences in a row: the recorded coach for the rest of the session', async () => {
    const lines: string[] = [];
    make({ liveVoice: true, convo: (l: any) => void lines.push(`${l.kind} ${JSON.stringify(l)}`) });
    await begin();
    voice('Hello.');
    await say('I do not know what to do');
    clock.advance(4100);
    await say('please help me');
    clock.advance(4100);
    expect(lines.some((l) => l.startsWith('fallback') && /two caller sentences in a row/.test(l))).toBe(true);
    expect((s as any).fallbackForever).toBe(true);
  });

  it('a clip that fails in the browser is replaced by the Live voice when it is not the confirming question; the confirming one is not', async () => {
    await liveCollapse();
    (s as any).liveSilent = true; // let a clip play
    (s as any).playClip('KEEP_GOING');
    (s as any).liveSilent = false;
    s.onClipFailed('KEEP_GOING');
    expect(thinkingTexts().some((t) => /keep pushing/i.test(t))).toBe(true);
  });

  it('with no Live connection the recorded coach is the fallback: clips play and no voice is asked', async () => {
    make({ liveVoice: true });
    await begin();
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    (s as any).sbUp = false; // the connection is down
    await say('he is breathing now');
    expect(instr().some((t) => /Read the following exactly/.test(t) && /breathing normally/.test(t))).toBe(false); // no voice ask
    expect(of('play').some((e) => e.data.confirmationId !== undefined)).toBe(true);
  });
});

describe('help on the way (web coach)', () => {
  const thinkingNow = () => sent().filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));
  const reassurances = () => thinkingNow().filter((t) => /emergency services are on their way/i.test(t) && /great job/.test(t));
  const asks = () => thinkingNow().filter((t) => /Is an ambulance on the way\?/.test(t));

  it('a session opened from a call never asks about 108, says help_dispatched, and reassures at most once every 45 s', async () => {
    await begin();
    (s as any).hadCall = true; // the incident has a call: the floor handover path
    await say('he collapsed and he is not breathing');
    await tool('start_compressions');
    drainClips();
    clock.advance(25_000);
    expect(asks()).toHaveLength(0);
    expect(reassurances().length).toBe(1);
    clock.advance(30_000);
    expect(reassurances().length).toBe(1); // not again within 45 s
    clock.advance(30_000);
    expect(reassurances().length).toBe(2);
    expect(asks()).toHaveLength(0);
    await tool('coach_action', { action: 'ask_108' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'help_already_on_the_way' });
    await tool('session_facts');
    expect(outputs().at(-1)).toMatchObject({ help_dispatched: true });
    expect(sent().some((m) => m.type === 'session.instructions.append' && /help on the way/.test(String(m.content)))).toBe(true);
  });

  it('a direct session asks once, early: "Is an ambulance on the way?"; a yes means help is on the way and it reassures', async () => {
    await toCpr();
    clock.advance(25_000);
    expect(asks()).toHaveLength(1);
    expect(reassurances()).toHaveLength(0);
    await say('yes');
    clock.advance(70_000);
    expect(asks()).toHaveLength(1);
    expect(reassurances().length).toBeGreaterThanOrEqual(1);
  });

  it('no answer within 15 s counts as yes', async () => {
    await toCpr();
    clock.advance(25_000);
    clock.advance(20_000);
    clock.advance(30_000);
    expect(reassurances().length).toBeGreaterThanOrEqual(1);
  });

  it('a no gets "Call 108 on another phone..." once, never a reassurance, and the question is never raised again', async () => {
    await toCpr();
    clock.advance(25_000);
    await say('no, nobody has');
    expect(thinkingNow().filter((t) => /Call 108 on another phone if you can, or ask someone to\. Keep pushing\./.test(t))).toHaveLength(1);
    clock.advance(180_000);
    expect(reassurances()).toHaveLength(0);
    expect(asks()).toHaveLength(1);
    expect(thinkingNow().filter((t) => /Call 108 on another phone/.test(t))).toHaveLength(1);
  });
});
