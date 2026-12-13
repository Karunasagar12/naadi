import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { line } from '@naadi/core';
import { fakeOpenAI, type FakeOpenAI, type LiveSideband } from '../src/agent/openai.js';
import { AgentSession, type AgentStreamEvent } from '../src/agent/session.js';
import type { AgentTransport } from '../src/agent/transport.js';
import { Store } from '../src/store.js';

function makeClock() {
  let t = 1_000_000;
  let id = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers = { set: (fn: () => void, ms: number) => (q.set(++id, { at: t + ms, fn }), id), clear: (h: unknown) => void q.delete(h as number) };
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
  return { now: () => t, timers, advance };
}

/** The Live socket of a call: one object the test can speak into and read from. */
function liveSocket() {
  const ev: Array<(e: any) => void> = [];
  const cl: Array<() => void> = [];
  const sent: any[] = [];
  const sb: LiveSideband = { send: (e) => void sent.push(e), close: () => void cl.forEach((f) => f()), onEvent: (f) => void ev.push(f), onClose: (f) => void cl.push(f) };
  return { sb, sent, emit: (e: object) => ev.forEach((f) => f(e)), drop: () => cl.forEach((f) => f()) };
}

function transport() {
  const t = {
    kind: 'call' as const,
    said: [] as Array<{ line: string; text: string }>,
    muted: [] as number[],
    closed: [] as string[],
    resolveSay: null as null | (() => void),
    rejectSay: null as null | ((why?: string) => void),
    silent: [] as Array<() => void>,
    fallbacks: 0,
    noteFallback: () => void (t.fallbacks++),
    sayFixed(l: string, _lang: string, text: string, own?: { graceMs: number; onSilent: () => void }) {
      t.said.push({ line: l, text });
      if (own) t.silent.push(own.onSilent);
      return new Promise<void>((res, rej) => ((t.resolveSay = res), (t.rejectSay = (why = 'not_heard') => rej(new Error(why)))));
    },
    mute: (ms: number) => void t.muted.push(ms),
    close: (r: string) => void t.closed.push(r),
  };
  return t as typeof t & AgentTransport;
}

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let events: AgentStreamEvent[];
let s: AgentSession;
let id: string;
let n = 0;
const flush = () => new Promise((r) => setImmediate(r));

function make() {
  clock = makeClock();
  fake = fakeOpenAI();
  events = [];
  id = store.create('practice', 'en').id;
  s = new AgentSession({ incidentId: id, lang: 'en', openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers, fixedLines: 'clip' });
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-floor-'));
  store = new Store(dir, 1e12);
  make();
});
afterEach(() => {
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

const of = <T extends AgentStreamEvent['event']>(name: T) => events.filter((e) => e.event === name) as Extract<AgentStreamEvent, { event: T }>[];
const lastState = () => of('state').at(-1)!.data;

async function callerSays(sock: ReturnType<typeof liveSocket>, text: string, deleg: string) {
  // The call's machine starts only on an emergency: the situation check says so for these sentences.
  if (/collaps|not breathing|not waking/.test(text)) fake.decisions.push({ name: 'situation', choice: /not breathing/.test(text) ? 'collapse_not_breathing' : 'collapse_unclear', confidence: 0.92 });
  for (const w of text.split(' ')) {
    sock.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `d${++n}` });
    clock.advance(100);
  }
  clock.advance(700);
  sock.emit({ type: 'session.delegation.created', delegation: { id: deleg, type: 'delegation', target: 'responses' } });
  await flush();
}
async function toolOn(sock: ReturnType<typeof liveSocket>, name: string, deleg: string, args: object = {}) {
  sock.emit({ type: 'response.event', delegation_id: deleg, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${++n}`, name, arguments: JSON.stringify(args) } } });
  await flush();
}
const outputsOf = (sock: ReturnType<typeof liveSocket>) => sock.sent.filter((m) => m.type === 'response.item.create').map((m) => JSON.parse(m.item.output));

async function callToCpr() {
  const sock = liveSocket();
  const tr = transport();
  s.startCall(sock.sb, tr, { sessionId: 'live_call_1' });
  sock.emit({ type: 'session.started' });
  await callerSays(sock, 'he collapsed and he is not breathing', 'dA');
  await toolOn(sock, 'start_compressions', 'dA');
  expect(lastState().phase).toBe('CPR');
  return { sock, tr };
}

describe('a call as the incident transport', () => {
  it('starts the machine at the first caller words, not when the call connects (the operator greets first)', async () => {
    const sock = liveSocket();
    s.startCall(sock.sb, transport(), { sessionId: 'live_call_1' });
    expect(s.floor).toBe('call');
    expect(s.live).toBe(true);
    expect(s.agentState.coach.phase).toBe('IDLE');
    expect(sock.sent.some((m) => m.type === 'session.thinking.append' && m.content.includes(line('en', 'GREETING')))).toBe(false);
    await callerSays(sock, 'my father collapsed', 'dA');
    expect(s.agentState.coach.phase).not.toBe('IDLE');
    // no second greeting from the machine
    expect(sock.sent.some((m) => m.type === 'session.thinking.append' && m.content.includes(line('en', 'GREETING')))).toBe(false);
  });

  it('starts compressions from the first sentence; fixed lines are read exactly, never played as clips', async () => {
    const { sock, tr } = await callToCpr();
    expect(s.agentState.coach.beatOn).toBe(true);
    expect(of('play')).toHaveLength(0);
    // a line that is not a confirming question is conveyed in the voice's own words; the written one is the fallback
    const read = () => sock.sent.some((m) => m.type === 'session.instructions.append' && m.content.includes(line('en', 'START')));
    expect(sock.sent.some((m) => m.type === 'session.thinking.append' && m.content.includes(line('en', 'START')))).toBe(true);
    expect(read()).toBe(false);
    expect(tr.said.map((x) => x.line)).toContain('START');
    // the voice stayed silent for the grace: now it is read exactly, and the bridge is told it was a fallback
    tr.silent.forEach((f) => f());
    expect(read()).toBe(true);
    expect(tr.fallbacks).toBeGreaterThan(0);
  });

  it('the practice-mode line ("this is practice, no alert is sent") is never said on a call', async () => {
    const { sock } = await callToCpr();
    expect(sock.sent.some((m) => String(m.content ?? '').includes(line('en', 'ALERT_PRACTICE')))).toBe(false);
  });

  it('on a call a confirming question is never counted as played, even when its audio was heard to the end', async () => {
    // main's rule: the question counts only on the browser's clip-ended report. A call has no clip and no browser, and Live speech never counts.
    const { sock, tr } = await callToCpr();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    const ask = tr.said.filter((x) => x.line === 'CONFIRM_BREATHING');
    expect(ask).toHaveLength(1);
    tr.resolveSay!();
    await flush();
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    // a browser report cannot stand in for it while the call holds the floor
    s.onPlayed(s.agentState.confirmation!.id);
    s.onClipEnded('CONFIRM_BREATHING');
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    await callerSays(sock, 'yes he is breathing normally', 'dC');
    await toolOn(sock, 'stop_cpr', 'dC', { kind: 'breathing' });
    expect(outputsOf(sock).at(-1)).toMatchObject({ ok: false });
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  const asks = (sock: ReturnType<typeof liveSocket>) => sock.sent.filter((m) => m.type === 'session.instructions.append' && String(m.content).includes(line('en', 'CONFIRM_BREATHING')));

  it('a question that was not heard is asked once more; even when that one is heard it does not count as played', async () => {
    const { sock, tr } = await callToCpr();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    expect(asks(sock)).toHaveLength(1);
    tr.rejectSay!();
    await flush();
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    clock.advance(600);
    expect(asks(sock)).toHaveLength(2);
    expect(tr.said.filter((x) => x.line === 'CONFIRM_BREATHING')).toHaveLength(2);
    tr.resolveSay!();
    await flush();
    expect(s.agentState.confirmation?.playedAt).toBeNull();
  });

  it('asked only once more: a second miss leaves it unplayed, and a stop on it is refused', async () => {
    const { sock, tr } = await callToCpr();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    tr.rejectSay!();
    await flush();
    clock.advance(600);
    tr.rejectSay!();
    await flush();
    clock.advance(10_000);
    expect(asks(sock)).toHaveLength(2);
    expect(s.agentState.confirmation?.playedAt).toBeNull();
    await callerSays(sock, 'he is breathing normally', 'dC');
    await toolOn(sock, 'stop_cpr', 'dC', { kind: 'breathing' });
    expect(outputsOf(sock).at(-1)).toMatchObject({ ok: false });
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  it('a question cut off by the guard\'s mute is asked again only after the mute', async () => {
    const { sock, tr } = await callToCpr();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    tr.rejectSay!('muted');
    await flush();
    clock.advance(1000);
    expect(asks(sock)).toHaveLength(1);
    clock.advance(2000);
    expect(asks(sock)).toHaveLength(2);
  });

  it('no second ask when the confirming question is no longer open', async () => {
    const { sock, tr } = await callToCpr();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    s.onButton('not_breathing');
    expect(s.agentState.confirmation).toBeNull();
    tr.rejectSay!();
    await flush();
    clock.advance(5000);
    expect(asks(sock)).toHaveLength(1);
  });

  it('the guard mutes the call transport and has KEEP_GOING read after the mute, never as a clip', async () => {
    const { sock, tr } = await callToCpr();
    sock.emit({ type: 'session.output_transcript.delta', delta: ' You can stop now', event_id: 'o1' });
    expect(tr.muted).toEqual([2500]);
    expect(of('play')).toHaveLength(0);
    expect(sock.sent.some((m) => m.type === 'session.instructions.append' && m.content.includes('Stop speaking'))).toBe(true);
    expect(sock.sent.some((m) => m.type === 'session.instructions.append' && m.content.includes(line('en', 'KEEP_GOING')))).toBe(false);
    clock.advance(2600);
    expect(sock.sent.some((m) => m.type === 'session.instructions.append' && m.content.includes(line('en', 'KEEP_GOING')))).toBe(true);
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  it('closing the Live session of the call tells the transport; the machine and the count carry on', async () => {
    const { sock, tr } = await callToCpr();
    sock.drop();
    expect(tr.closed).toEqual(['lost']);
    expect(s.live).toBe(false);
    expect(s.agentState.coach.beatOn).toBe(true);
    expect(lastState().counting).toBe(true);
  });

  it('a new Live socket can be attached to the same call after the first was lost (same machine, same ledger)', async () => {
    const { sock, tr } = await callToCpr();
    const ledgerBefore = s.ledgerLog.length;
    sock.drop();
    const sock2 = liveSocket();
    s.reviveCall(sock2.sb, { sessionId: 'live_call_2' });
    expect(s.live).toBe(true);
    expect(s.floor).toBe('call');
    expect(s.agentState.coach.beatOn).toBe(true);
    expect(s.ledgerLog.length).toBeGreaterThanOrEqual(ledgerBefore);
    // the old socket's events are not heard any more
    await callerSays(sock, 'ignored words', 'dX');
    await toolOn(sock, 'record', 'dX', { fact: 'from the dead socket' });
    expect(s.agentState.facts).not.toContain('from the dead socket');
    void tr;
  });

  it('the time limit and idle end the call side too', async () => {
    const sock = liveSocket();
    const tr = transport();
    s.startCall(sock.sb, tr, { sessionId: 'x', maxMs: 60_000 });
    clock.advance(61_000);
    expect(tr.closed).toEqual(['time_limit']);
  });

  it('only closing the call socket in sideband close counts as lost once; our own end does not call it lost', async () => {
    const { tr } = await callToCpr();
    s.close('done');
    expect(tr.closed.filter((r) => r === 'lost')).toHaveLength(0);
  });
});

describe('one floor holder', () => {
  async function handoverReady() {
    const { sock, tr } = await callToCpr();
    const answer = await s.prepareWeb('WEB_OFFER');
    return { sock, tr, answer };
  }

  it('a web session can be prepared while the call holds the floor; the call stays in charge', async () => {
    const { answer } = await handoverReady();
    expect(answer).toBe('ANSWER_1');
    expect(s.floor).toBe('call');
    expect(s.live).toBe(true);
    // the browser is told to keep the Live voice silent until it holds the floor, again and again
    expect(of('mute')).toHaveLength(1);
    expect(of('mute')[0]!.data.ms).toBe(4000);
    clock.advance(3100);
    clock.advance(3100);
    expect(of('mute').length).toBeGreaterThanOrEqual(3);
  });

  it('the silence stops once the floor passes, so the voice is audible within a few seconds, not 20', async () => {
    await handoverReady();
    await s.takeFloorForWeb();
    const n = of('mute').length;
    clock.advance(30_000);
    expect(of('mute').length).toBe(n);
  });

  it('discarding the prepared session stops the silence too', async () => {
    await handoverReady();
    s.discardWeb();
    const n = of('mute').length;
    clock.advance(30_000);
    expect(of('mute').length).toBe(n);
  });

  it('prepareWeb is refused when no call holds the floor', async () => {
    await expect(s.prepareWeb('x')).rejects.toThrow();
  });

  it('only the floor holder reaches the gate: after the swap the call socket is ignored and ledgered not_floor_holder', async () => {
    const { sock } = await handoverReady();
    await s.takeFloorForWeb();
    expect(s.floor).toBe('web');
    await callerSays(sock, 'old call words', 'dOld');
    await toolOn(sock, 'record', 'dOld', { fact: 'stale call fact' });
    expect(s.agentState.facts).not.toContain('stale call fact');
    expect(s.ledgerLog.some((e) => (e.reason as string) === 'not_floor_holder')).toBe(true);
    // the web sideband is the one heard
    fake.sideband.emit({ type: 'session.input_transcript.delta', delta: ' hello', event_id: 'w1' });
    clock.advance(800);
    expect(s.agentState.callerSeq).toBeGreaterThan(0);
  });

  it('handover keeps the machine exactly: phase, CPR clock, counting and ledger; an open confirmation is cleared', async () => {
    const { sock } = await handoverReady();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    expect(s.agentState.confirmation).not.toBeNull();
    clock.advance(5000);
    const before = { phase: s.agentState.coach.phase, started: s.agentState.coach.cprStartedAt, beatOn: s.agentState.coach.beatOn, ledger: s.agentState.ledger.length, log: s.ledgerLog.length };
    await s.takeFloorForWeb();
    const after = s.agentState;
    expect(after.coach.phase).toBe(before.phase);
    expect(after.coach.cprStartedAt).toBe(before.started);
    expect(after.coach.beatOn).toBe(true);
    expect(after.ledger.length).toBe(before.ledger);
    expect(after.confirmation).toBeNull();
    expect(lastState().counting).toBe(true);
    expect(of('listening').at(-1)!.data.status).toBe('on');
    expect(of('ended')).toHaveLength(0);
  });

  it('a stop that rested on the call\'s question cannot go through on the web side', async () => {
    const { sock } = await handoverReady();
    await callerSays(sock, 'he is breathing now', 'dB');
    await toolOn(sock, 'ask_stop_confirmation', 'dB', { kind: 'breathing' });
    await s.takeFloorForWeb();
    fake.sideband.emit({ type: 'session.delegation.created', delegation: { id: 'dW', type: 'delegation', target: 'responses' } });
    fake.sideband.emit({ type: 'response.event', delegation_id: 'dW', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cw1', name: 'stop_cpr', arguments: '{"kind":"breathing"}' } } });
    await flush();
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  it('after the swap, fixed lines are clips again (web), and the call transport is released', async () => {
    const { tr } = await handoverReady();
    await s.takeFloorForWeb();
    clock.advance(40_000); // a machine timer speaks
    expect(tr.said.length).toBeGreaterThanOrEqual(1);
    const callSaid = tr.said.length;
    clock.advance(40_000);
    expect(tr.said.length).toBe(callSaid);
  });

  it('the swap does not tell the call transport the Live session was lost', async () => {
    const { tr, sock } = await handoverReady();
    await s.takeFloorForWeb();
    sock.drop(); // the call closes its own Live socket afterwards
    expect(tr.closed.filter((r) => r === 'lost')).toHaveLength(0);
    expect(s.live).toBe(true);
  });

  it('discardWeb closes the prepared web session and the call keeps the floor', async () => {
    await handoverReady();
    s.discardWeb();
    expect(fake.closedSessions).toEqual(['live_fake_1']);
    expect(s.floor).toBe('call');
    await expect(s.takeFloorForWeb()).rejects.toThrow();
  });

  it('if the web side cannot be listened to (attach fails) nothing changes hands', async () => {
    const { sock } = await handoverReady();
    fake.failAttach = true;
    await expect(s.takeFloorForWeb()).rejects.toThrow();
    expect(s.floor).toBe('call');
    await callerSays(sock, 'still on the call', 'dS');
    expect(s.agentState.callerSeq).toBeGreaterThan(0);
  });

  it('plan 2 behaviour is unchanged for a plain web session (no floor holder checks get in the way)', async () => {
    const answer = await s.start('OFFER');
    expect(answer).toBe('ANSWER_1');
    expect(s.floor).toBe('web');
    fake.sideband.emit({ type: 'session.started' });
    expect(s.live).toBe(true);
    expect(lastState().phase).toBe('ASK_RESPONSIVE');
  });
});

describe('the floor and the mute are part of what a stream starts with', () => {
  it('a floor event with the holder goes out when the floor passes to the screen', async () => {
    const sock = liveSocket();
    s.startCall(sock.sb, transport(), { sessionId: 'x' });
    await s.prepareWeb('OFFER');
    expect(of('floor')).toHaveLength(0);
    await s.takeFloorForWeb();
    expect(of('floor').map((e) => e.data.holder)).toEqual(['web']);
  });

  it('the snapshot of a connecting stream has the floor, and the mute while a screen waits', async () => {
    const sock = liveSocket();
    s.startCall(sock.sb, transport(), { sessionId: 'x' });
    expect(s.snapshot().map((e) => e.event)).toEqual(['state', 'listening', 'floor']);
    expect(s.snapshot().find((e) => e.event === 'floor')).toEqual({ event: 'floor', data: { holder: 'call' } });
    await s.prepareWeb('OFFER');
    const snap = s.snapshot();
    expect(snap.map((e) => e.event)).toEqual(['state', 'listening', 'floor', 'mute']);
    expect(snap.at(-1)).toEqual({ event: 'mute', data: { ms: 4000 } });
    await s.takeFloorForWeb();
    expect(s.snapshot().map((e) => e.event)).toEqual(['state', 'listening', 'floor']);
    expect(s.snapshot().find((e) => e.event === 'floor')).toEqual({ event: 'floor', data: { holder: 'web' } });
  });

  it('a plain web session says the screen holds the floor', async () => {
    await s.start('OFFER');
    expect(s.snapshot().find((e) => e.event === 'floor')).toEqual({ event: 'floor', data: { holder: 'web' } });
  });

  it('before anything is attached there is no floor to report', () => {
    expect(s.snapshot().map((e) => e.event)).toEqual(['state', 'listening']);
  });
});
