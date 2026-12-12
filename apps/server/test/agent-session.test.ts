import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { line } from '@naadi/core';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { AgentSession, type AgentStreamEvent } from '../src/agent/session.js';
import { STOP_NOW_INSTRUCTION } from '../src/agent/prompts.js';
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
let cn = 0;

const flush = () => new Promise((r) => setImmediate(r));

function make(opts: { lang?: 'en' | 'hi'; fixedLines?: 'clip' | 'live' } = {}) {
  clock = makeClock();
  fake = fakeOpenAI();
  events = [];
  cn = 0;
  incidentId = store.create('practice', opts.lang ?? 'en').id;
  s = new AgentSession({
    incidentId,
    lang: opts.lang ?? 'en',
    openai: fake,
    store,
    emit: (e) => void events.push(e),
    now: clock.now,
    timers: clock.timers,
    fixedLines: opts.fixedLines ?? 'clip',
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

/** The caller speaks: one delta per word 100 ms apart, then quiet long enough to close the utterance. */
async function say(text: string) {
  for (const w of text.split(' ')) {
    fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++dn}` });
    clock.advance(100);
  }
  clock.advance(700);
  await flush();
}
/** The voice speaks (output transcript). */
function voice(text: string) {
  for (const w of text.split(' ')) {
    fake.sideband.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${++dn}` });
    clock.advance(50);
  }
}
async function tool(name: string, args: object | string = {}) {
  fake.sideband.emit({
    type: 'response.event',
    delegation_id: 'item_1',
    event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `call_${++cn}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args), status: 'completed' } },
  });
  await flush();
}
async function begin() {
  const answer = await s.start('OFFER_SDP');
  fake.sideband.emit({ type: 'session.started' });
  return answer;
}
/** Start, then the model starts compressions. Clips are played out. */
async function toCpr() {
  await begin();
  await say('he collapsed and he is not breathing');
  await tool('start_compressions');
  drainClips();
  expect(lastState().phase).toBe('CPR');
}
function drainClips() {
  for (let i = 0; i < 10 && s.playingClip; i++) s.onClipEnded(s.playingClip);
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
    expect(thinking.some((m) => m.content.includes(line('en', 'ASK_RESPONSIVE')))).toBe(true);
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
    // ALERT_PRACTICE, POSITION, START play in order, each when the previous clip ended.
    expect(plays()).toEqual(['ALERT_PRACTICE']);
    s.onClipEnded('ALERT_PRACTICE');
    expect(plays()).toEqual(['ALERT_PRACTICE', 'POSITION']);
    s.onClipEnded('POSITION');
    s.onClipEnded('START');
    expect(plays()).toEqual(['ALERT_PRACTICE', 'POSITION', 'START']);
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
    s.onButton('not_breathing'); // state moves on under the model
    await tool('report_responsive', { answer: 'no' });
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
    const ev = { type: 'response.event', delegation_id: 'd', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'same', name: 'record', arguments: '{"fact":"a"}' } } };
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
    expect(p.line).toBe(kind === 'crew' ? 'CONFIRM_AMBULANCE' : 'CONFIRM_BREATHING');
    expect(p.confirmationId).toBe(1);
    clock.advance(6000);
    s.onClipEnded(p.line);
    s.onPlayed(p.confirmationId!);
    clock.advance(1000);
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
      { role: 'assistant', content: line('en', 'CONFIRM_AMBULANCE') },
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

  it('refuses the confirming clip heard back through the microphone', async () => {
    await toQuestion('breathing');
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.99 });
    await say('Are they breathing normally now? If they are, say breathing normally.');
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
    await tool('stop_cpr', { kind: 'breathing' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'reply_before_question' });
    expect(lastState().counting).toBe(true);
  });

  it('uses a Decisions trigger answer for the same utterance instead of calling decide', async () => {
    await toQuestion('crew');
    await say('the ambulance is here');
    const lastDelta = `d${dn}`;
    fake.sideband.emit({
      type: 'decision.event',
      delegation_id: null,
      source_event_id: lastDelta,
      source_event_type: 'session.input_transcript.delta',
      event: { type: 'decision.completed', decision: { answers: [{ type: 'choice', name: 'reply', choice: 'clear_yes', confidence: 0.95 }] } },
    });
    const calls = fake.decideCalls.length;
    await tool('stop_cpr', { kind: 'crew' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(fake.decideCalls.length).toBe(calls);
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

  it('in live mode the question counts as played 2.5 s after the last output transcript delta', async () => {
    make({ fixedLines: 'live' });
    await toCpr();
    await say('the ambulance is here');
    await tool('ask_stop_confirmation', { kind: 'crew' });
    voice('Keep pushing. Has the ambulance team taken over?');
    clock.advance(2500);
    clock.advance(1000);
    fake.decisions.push({ name: 'reply', choice: 'clear_yes', confidence: 0.97 });
    await say('the ambulance is here');
    await tool('stop_cpr', { kind: 'crew' });
    expect(outputs().at(-1)).toEqual({ ok: true });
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
    expect(plays().at(-1)).toBe('CONFIRM_BREATHING');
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

  it('an utterance with no tool call and no speech within 2.5 s goes to the keyword fallback; compressions continue and the ambulance twice hands over', async () => {
    await toCpr();
    await say('the ambulance is here');
    expect(lastState().phase).toBe('CPR');
    clock.advance(2500);
    expect(of('listening').at(-1)!.data.status).toBe('agent_down');
    expect(lastState()).toMatchObject({ phase: 'CONFIRM_AMBULANCE', counting: true });
    // the question plays, then the caller says it again
    s.onClipEnded('CONFIRM_AMBULANCE');
    clock.advance(1000);
    await say('the ambulance is here');
    clock.advance(2500);
    expect(lastState()).toMatchObject({ phase: 'HANDOVER', counting: false });
    expect(s.agentState.ledger.some((l) => l.tool === 'fallback_intent' && l.accepted)).toBe(true);
  });

  it('a response within 2.5 s cancels the fallback and agent_down never shows', async () => {
    await toCpr();
    await say('the ambulance is here');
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
    s.onClipEnded('CONFIRM_AMBULANCE');
    await say(line('en', 'CONFIRM_AMBULANCE'));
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
