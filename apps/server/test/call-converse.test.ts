import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TIMINGS } from '@naadi/core';
import { fakeOpenAI, type FakeOpenAI, type LiveSideband } from '../src/agent/openai.js';
import { AgentSession, SPOKEN_ESTIMATE_MS } from '../src/agent/session.js';
import type { AgentTransport } from '../src/agent/transport.js';
import { Operator } from '../src/call/operator.js';
import { OPERATOR_LINES } from '../src/call/operator-lines.js';
import { fakeSms, type FakeSms } from '../src/call/twilio.js';
import { Store } from '../src/store.js';
import { flush, makeClock } from './clock-util.js';

/** The phone operator holds a conversation until the situation check says there is an emergency (the production call e526f18c: "Hello" started the CPR script). */

function liveSocket() {
  const ev: Array<(e: any) => void> = [];
  const sent: any[] = [];
  const sb: LiveSideband = { send: (e) => void sent.push(e), close: () => {}, onEvent: (f) => void ev.push(f), onClose: () => {} };
  return { sb, sent, emit: (e: object) => ev.forEach((f) => f(e)) };
}

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let sms: FakeSms;
let s: AgentSession;
let sock: ReturnType<typeof liveSocket>;
let closing: string[];
let convo: Array<Record<string, any>>;
let n = 0;
let dispatches = 0;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-conv-'));
  store = new Store(dir, 1e12);
  clock = makeClock();
  fake = fakeOpenAI();
  sms = fakeSms();
  closing = [];
  convo = [];
  const incidentId = store.create('practice', 'en').id;
  s = new AgentSession({ incidentId, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip', convo: (l: any) => void convo.push(l) });
  sock = liveSocket();
  const tr: AgentTransport = { kind: 'call', sayFixed: () => new Promise(() => {}), mute: () => {}, close: () => {}, closeWithLine: async (text) => void closing.push(text) };
  const op = new Operator({ publicUrl: 'https://naadi.example', sms, phone: () => '+919876501234', incidentId, incidentToken: store.get(incidentId)!.token, linkTimeoutMs: 40_000, dispatch: () => void dispatches++ });
  dispatches = 0;
  s.startCall(sock.sb, tr, { sessionId: 'live_c', operator: op });
});
afterEach(() => {
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

async function caller(text: string, verdict?: { choice: string; confidence?: number }) {
  fake.decisions.length = 0;
  if (verdict) fake.decisions.push({ name: 'situation', choice: verdict.choice, confidence: verdict.confidence ?? 0.92 });
  for (const w of text.split(' ')) {
    sock.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++n}` });
    clock.advance(100);
  }
  clock.advance(700);
  sock.emit({ type: 'session.delegation.created', delegation: { id: `dl${++n}`, type: 'delegation', target: 'responses' } });
  await flush();
}
function operatorSays(text: string) {
  for (const w of text.split(' ')) {
    sock.emit({ type: 'session.output_transcript.delta', delta: ` ${w}`, event_id: `o${++n}` });
    clock.advance(50);
  }
  clock.advance(600);
}
const thinking = () => sock.sent.filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));
const stepHints = () => thinking().filter((t) => /shoulders|chest|hands/i.test(t));
const started = () => convo.filter((l) => l.kind === 'call' && l.note === 'machine started');

describe('the machine does not start on a greeting', () => {
  it('"Hello", "Hello?" and "I did not get you" leave the phase IDLE, recite no step and text nothing', async () => {
    await caller('Hello', { choice: 'unclear', confidence: 0.4 });
    await caller('Hello?', { choice: 'unclear', confidence: 0.4 });
    await caller('No I did not get you', { choice: 'unclear', confidence: 0.5 });
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(stepHints()).toEqual([]);
    expect(sms.sent).toHaveLength(0);
    expect(started()).toHaveLength(0);
  });

  it('a loud turn with no words never starts the machine: the operator asks "Has someone collapsed?", and 15 s later says it cannot hear, sends the link and stays IDLE', async () => {
    s.callerHeard();
    clock.advance(3000);
    expect(s.agentState.coach.phase).toBe('IDLE');
    clock.advance(6000); // 9 s: the direct question
    expect(thinking().some((t) => /Has someone collapsed\?/.test(t))).toBe(true);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sms.sent).toHaveLength(0);
    clock.advance(15_500);
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.cannotHear))).toBe(true);
    expect(sms.sent).toHaveLength(1);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(started()).toHaveLength(0);
    clock.advance(10 * 60_000);
    expect(s.agentState.coach.phase).toBe('IDLE'); // no timer marches the call anywhere
  });

  it('a transcript that arrives after the direct question is handled like any other: a collapse starts the coaching, from a verdict', async () => {
    s.callerHeard();
    clock.advance(9000);
    await caller('yes my father has collapsed', { choice: 'collapse_unclear' });
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(started()[0]!.reason).toBe('situation verdict');
  });

  it('the transcript event names Live-style APIs use are taken as the caller\'s words', async () => {
    fake.decisions.length = 0;
    fake.decisions.push({ name: 'situation', choice: 'collapse_not_breathing', confidence: 0.9 });
    for (const w of ['my', 'father', 'collapsed']) {
      sock.emit({ type: 'conversation.item.input_audio_transcription.delta', delta: ` ${w}`, event_id: `a${++n}` });
      clock.advance(100);
    }
    clock.advance(800);
    sock.emit({ type: 'session.delegation.created', delegation: { id: 'dq', type: 'delegation', target: 'responses' } });
    await flush();
    expect(s.transcriptWords).toBe(3);
    expect(s.agentState.coach.phase).not.toBe('IDLE');
  });

  it('(a) greetings, then "my father collapsed, he is not breathing": the machine starts, the link is requested by the server, the log says why', async () => {
    await caller('Hello', { choice: 'unclear', confidence: 0.4 });
    await caller("I didn't get you", { choice: 'unclear', confidence: 0.4 });
    expect(s.agentState.coach.phase).toBe('IDLE');
    await caller("my father collapsed, he's not breathing", { choice: 'collapse_not_breathing' });
    expect(s.agentState.coach.phase).not.toBe('IDLE');
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]!.body).toMatch(/^Naadi CPR coach\. Open: /);
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatchObject({ reason: 'situation verdict', verdict: 'collapse_not_breathing', confidence: 0.92 });
    expect(thinking().some((t) => /texted a link to this phone/i.test(t))).toBe(true);
  });

  it('(b) straight in: "my husband has collapsed, he is not waking up" at collapse_unclear starts it and texts at once', async () => {
    await caller('my husband has collapsed, he is not waking up', { choice: 'collapse_unclear' });
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(sms.sent).toHaveLength(1);
    expect(s.ledgerLog.some((l) => l.tool === 'send_link' && l.accepted)).toBe(true);
  });

  it('a collapse below the bar does not start it', async () => {
    await caller('maybe someone fell', { choice: 'collapse_unclear', confidence: 0.5 });
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sms.sent).toHaveLength(0);
  });

  it('a clear yes to the operator\'s own question "Has someone collapsed?" starts it', async () => {
    operatorSays('Hello, this is the emergency line. Has someone collapsed or is someone hurt?');
    await caller('Yes', { choice: 'unclear', confidence: 0.3 });
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(started()[0]).toMatchObject({ reason: 'direct yes to the question about a collapse' });
    expect(sms.sent).toHaveLength(1);
  });

  it('a bare yes that answers nothing about a collapse does not start it', async () => {
    operatorSays('Can you hear me okay?');
    await caller('Yes', { choice: 'unclear', confidence: 0.3 });
    expect(s.agentState.coach.phase).toBe('IDLE');
  });

  it('the model asking for the link right after is the same message, not a resend', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    sock.emit({ type: 'response.event', delegation_id: 'dX', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cX', name: 'send_link', arguments: '{}' } } });
    await flush();
    expect(sms.sent).toHaveLength(1);
  });
});

describe('not an emergency', () => {
  it('(c) "sorry, wrong number" ends politely with the closing line: no steps, no text', async () => {
    await caller('sorry, wrong number', { choice: 'not_an_emergency', confidence: 0.95 });
    expect(closing).toEqual([OPERATOR_LINES.en.endNotEmergency]);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sms.sent).toHaveLength(0);
    expect(stepHints()).toEqual([]);
  });
  it('below the bar it keeps talking', async () => {
    await caller('is this the pizza place', { choice: 'not_an_emergency', confidence: 0.5 });
    expect(closing).toEqual([]);
  });
});

describe('during the steps', () => {
  it('an unclear caller is answered first, then asked in simpler words, never the identical sentence', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    await caller("what? I didn't get you", { choice: 'unclear', confidence: 0.3 });
    expect(thinking().some((t) => /First answer what they said/.test(t) && /simpler words/.test(t) && /Never repeat your last sentence/.test(t))).toBe(true);
  });

  it('a question asked twice in a row is worded differently the second time', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    (s as any).say('ASK_RESPONSIVE', 'en');
    (s as any).say('ASK_RESPONSIVE', 'en');
    const asks = thinking().filter((t) => /shoulders/i.test(t));
    expect(asks).toHaveLength(3);
    expect(asks[0]).not.toMatch(/do not say it the same way again/);
    expect(asks[1]).toMatch(/do not say it the same way again/);
    expect(asks[2]).toMatch(/do not say it the same way again/);
  });

  it('no machine timer re-asks or advances a question on a call: the voice asks again in its own words, the machine waits for a report', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    const asks = () => thinking().filter((t) => /shoulders/i.test(t)).length;
    const before = asks();
    clock.advance(10 * 60_000);
    expect(asks()).toBe(before);
    expect(s.agentState.coach.unanswered).toBe(0);
    expect(['ASK_RESPONSIVE', 'ASK_BREATHING']).toContain(s.agentState.coach.phase); // only the keyword fallback may move it, never a timer
  });
});

describe('other emergencies, children and the awake patient', () => {
  it('(d) "my mother has chest pain but she is talking" gets the redirect once, no steps, no text; one more exchange, then a polite close', async () => {
    await caller("my mother has chest pain but she's talking to me", { choice: 'other_emergency' });
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.otherEmergency))).toBe(true);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sms.sent).toHaveLength(0);
    expect(closing).toEqual([]);
    await caller('okay thank you', { choice: 'unclear', confidence: 0.4 });
    expect(closing).toEqual([OPERATOR_LINES.en.endOtherEmergency]);
    expect(stepHints()).toEqual([]);
    expect(sms.sent).toHaveLength(0);
  });

  it('after the redirect, if the person then collapses the coaching starts', async () => {
    await caller('my mother has chest pain', { choice: 'other_emergency' });
    await caller('she just collapsed, she is not breathing', { choice: 'collapse_not_breathing' });
    expect(s.agentState.coach.phase).not.toBe('IDLE');
    expect(closing).toEqual([]);
    expect(sms.sent).toHaveLength(1);
  });

  it('(e) "my baby is not breathing": adults only, no count, no steps, no text', async () => {
    await caller('my baby is not breathing', { choice: 'child' });
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.childPatient))).toBe(true);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(s.agentState.coach.beatOn).toBe(false);
    expect(sms.sent).toHaveLength(0);
    expect(stepHints()).toEqual([]);
  });

  it('(f) "a road accident, a man is bleeding" is redirected too', async () => {
    await caller('there has been a road accident, a man is bleeding', { choice: 'other_emergency' });
    expect(thinking().some((t) => t.includes('call 108 or 112'))).toBe(true);
    expect(sms.sent).toHaveLength(0);
    expect(thinking().some((t) => /help is on the way/i.test(t))).toBe(false);
  });

  it('once the person is reported awake on a call, no timer carries the call on to the position or compressions', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    sock.emit({ type: 'session.delegation.created', delegation: { id: 'dAw', type: 'delegation', target: 'responses' } });
    sock.emit({ type: 'response.event', delegation_id: 'dAw', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cAw', name: 'report_responsive', arguments: JSON.stringify({ answer: 'yes' }) } } });
    await flush();
    expect(s.agentState.coach.phase).toBe('CONSCIOUS');
    clock.advance(10 * 60_000);
    expect(s.agentState.coach.phase).toBe('CONSCIOUS');
    expect(s.agentState.coach.beatOn).toBe(false);
  });

  it('the honest opening and the not-108 answer are written in both languages', () => {
    expect(OPERATOR_LINES.en.opening).toBe("Naadi emergency line, this is a demo. What's your emergency?");
    expect(OPERATOR_LINES.en.notA108).toBe("No. I'm an automated CPR coach. For an ambulance call 108.");
    for (const k of ['otherEmergency', 'childPatient', 'notA108'] as const) expect(OPERATOR_LINES.hi[k].length).toBeGreaterThan(10);
  });
});

describe('the bars on a call', () => {
  it('a collapse at 0.69 (the Decisions model is careful with "he is not waking up") starts the coaching and the text', async () => {
    await caller('My husband has collapsed. He is not waking up', { choice: 'collapse_unclear', confidence: 0.69 });
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(sms.sent).toHaveLength(1);
  });
  it('a child at 0.67 is redirected; the model cannot end the call itself after the redirect', async () => {
    await caller('My baby is not breathing', { choice: 'child', confidence: 0.67 });
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.childPatient))).toBe(true);
    sock.emit({ type: 'session.delegation.created', delegation: { id: 'dEnd', type: 'delegation', target: 'responses' } });
    sock.emit({ type: 'response.event', delegation_id: 'dEnd', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cEnd', name: 'end_call', arguments: JSON.stringify({ reason: 'other_emergency' }) } } });
    await flush();
    expect(closing).toEqual([]);
  });
  it('wrong number needs the full bar to end the call', async () => {
    await caller('is this the pizza shop', { choice: 'not_an_emergency', confidence: 0.7 });
    expect(closing).toEqual([]);
  });
});


describe('no march on timers', () => {
  it('a quiet caller after the verdict start is asked once more and then waited for, never walked to the position', async () => {
    await caller('my husband has collapsed', { choice: 'collapse_unclear' });
    clock.advance(10 * 60_000);
    expect(['ASK_RESPONSIVE', 'ASK_BREATHING']).toContain(s.agentState.coach.phase); // never POSITION or CPR on silence
    expect(s.agentState.coach.beatOn).toBe(false);
  });
});


describe('the Live voice leads by report_situation (no transcripts needed)', () => {
  let rn = 0;
  const report = async (kind: string, evidence = 'caller words') => {
    const d = `dr${++rn}`;
    sock.emit({ type: 'session.delegation.created', delegation: { id: d, type: 'delegation', target: 'responses' } });
    sock.emit({ type: 'response.event', delegation_id: d, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `cr${rn}`, name: 'report_situation', arguments: JSON.stringify({ kind, evidence }) } } });
    await flush();
  };
  const lastOut = () => sock.sent.filter((m) => m.type === 'response.item.create').map((m) => JSON.parse(m.item.output)).at(-1);

  it('adult_collapse with no transcript at all starts the coaching and texts the link; the reason is the live report', async () => {
    await report('adult_collapse', 'my father collapsed and he is not breathing');
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(lastOut()).toMatchObject({ ok: true });
    expect(sms.sent).toHaveLength(1);
    expect(started()[0]).toMatchObject({ reason: 'live report', report: 'adult_collapse' });
    expect(s.ledgerLog.some((l) => l.tool === 'report_situation' && l.accepted)).toBe(true);
  });

  it('awake_or_breathing: the 108 or 112 line, no steps, no text, then a polite close without any transcript', async () => {
    await report('awake_or_breathing', 'he is responding, please send help');
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.otherEmergency))).toBe(true);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sms.sent).toHaveLength(0);
    expect(stepHints()).toEqual([]);
    expect(closing).toEqual([]);
    clock.advance(26_000);
    expect(closing).toEqual([OPERATOR_LINES.en.endOtherEmergency]);
  });

  it('child and other_emergency get their lines; a later adult_collapse report still starts the coaching', async () => {
    await report('child', 'my baby is not breathing');
    expect(thinking().some((t) => t.includes(OPERATOR_LINES.en.childPatient))).toBe(true);
    await report('adult_collapse', 'no wait, it is my father, he collapsed');
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    clock.advance(60_000);
    expect(closing).toEqual([]);
  });

  it('not_emergency closes politely; cannot_tell and a greeting change nothing', async () => {
    await report('cannot_tell', 'hello');
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(closing).toEqual([]);
    await report('not_emergency', 'wrong number');
    expect(closing).toEqual([OPERATOR_LINES.en.endNotEmergency]);
  });

  it('refuses an unknown kind, and refuses everything once the coaching has started', async () => {
    await report('banana');
    expect(lastOut()).toMatchObject({ ok: false, reason: 'bad_arguments' });
    await report('adult_collapse');
    await report('adult_collapse');
    expect(lastOut()).toMatchObject({ ok: false, reason: 'wrong_phase' });
  });

  it('disagreement: the voice says adult_collapse but the transcript (sure) says the person is awake: nothing starts, the direct question is asked again; the voice then confirms and it starts', async () => {
    await caller('he is awake and talking, he just fell', { choice: 'responsive_or_breathing', confidence: 0.95 });
    await report('adult_collapse', 'he fell');
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(lastOut()).toMatchObject({ ok: false, ask: expect.stringContaining('Has someone collapsed') });
    expect(thinking().some((t) => /Has someone collapsed, and are they not responding\?/.test(t))).toBe(true);
    expect(sms.sent).toHaveLength(0);
    await report('adult_collapse', 'yes he is not responding');
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
    expect(sms.sent).toHaveLength(1);
  });

  it('disagreement the other way: the transcript says collapse but the voice reported awake a moment ago: no start on the transcript alone', async () => {
    await report('awake_or_breathing', 'he is responding');
    await caller('my father collapsed', { choice: 'collapse_unclear', confidence: 0.9 });
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(thinking().some((t) => /Has someone collapsed, and are they not responding\?/.test(t))).toBe(true);
  });

  it('nothing here stops compressions: after the start the tool is refused and the count is untouched', async () => {
    await report('adult_collapse');
    await report('awake_or_breathing', 'he woke up');
    expect(s.agentState.coach.beatOn).toBe(false);
    expect(lastOut()).toMatchObject({ ok: false, reason: 'wrong_phase' });
    expect(s.agentState.coach.phase).toBe('ASK_RESPONSIVE');
  });
});


describe('the demonstration dispatch on an adult collapse', () => {
  it('the operator is told the four points in order, the simulated ambulance is dispatched once, and the link is texted', async () => {
    await caller("my father collapsed, he's not breathing", { choice: 'collapse_not_breathing' });
    const hint = thinking().find((t) => /sending an ambulance to you now/.test(t))!;
    expect(hint).toBeTruthy();
    const order = ['sending an ambulance', 'he needs CPR', 'texted a link', 'staying on the line'].map((x) => hint.indexOf(x));
    expect(order.every((x) => x >= 0) && [...order].sort((a, b) => a - b).join() === order.join()).toBe(true);
    expect(dispatches).toBe(1);
    expect(sms.sent).toHaveLength(1);
  });
  it('other emergencies and children get no pretend dispatch', async () => {
    await caller('my baby is not breathing', { choice: 'child' });
    expect(dispatches).toBe(0);
    expect(thinking().some((t) => /sending an ambulance/.test(t))).toBe(false);
  });
});
