import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RULE_SHEET, TOOL_DECLARATIONS, buildOperatorConfig } from '../src/agent/prompts.js';
import { fakeOpenAI, type FakeOpenAI, type LiveSideband } from '../src/agent/openai.js';
import { AgentSession, type AgentStreamEvent } from '../src/agent/session.js';
import type { AgentTransport } from '../src/agent/transport.js';
import { Operator } from '../src/call/operator.js';
import { indianMobile } from '../src/call/numbers.js';
import { OPERATOR_LINES } from '../src/call/operator-lines.js';
import { fakeSms, type FakeSms } from '../src/call/twilio.js';
import { Store } from '../src/store.js';
import { flush, makeClock } from './clock-util.js';

const PHONE = '+919876501234';
const cfg = buildOperatorConfig('en', 'gpt-6.3-astra', 'pcmu') as any;

describe('buildOperatorConfig', () => {
  it('asks Live for mu-law 8 kHz, or PCM 24 kHz as the fallback', () => {
    expect(cfg.audio.format).toEqual({ type: 'audio/pcmu', rate: 8000 });
    expect((buildOperatorConfig('en', 'm', 'pcm24') as any).audio.format).toEqual({ type: 'audio/pcm', rate: 24000 });
    expect(cfg.model).toBe('gpt-live-1.1');
    expect(cfg.delegation.responses.model).toBe('gpt-6.3-astra');
    expect(cfg.triggers).toHaveLength(1);
  });

  it('the opening line (the model of the voice\'s own greeting, and its fallback) in English and Hindi', () => {
    expect(OPERATOR_LINES.en.opening).toBe("Naadi emergency line, this is a demo. What's your emergency?");
    expect(OPERATOR_LINES.hi.opening).toBe('नादी इमरजेंसी लाइन, यह एक डेमो है। आपकी क्या इमरजेंसी है?');
  });

  it('Live instructions make a human operator and keep the duties and the forbidden things', () => {
    const t = cfg.instructions as string;
    expect(t).toContain("Naadi emergency line, this is a demo. What's your emergency?");
    expect(t).toMatch(/this is just a conversation/i);
    expect(t).toMatch(/wrong number.*call 108/i);
    expect(t).toMatch(/texts the link to this phone itself/i);
    expect(t).toMatch(/contractions/i);
    expect(t).toMatch(/never say the same sentence twice in a row/i);
    expect(t).toMatch(/No\. I'm an automated CPR coach\. For an ambulance call 108/);
    expect(t).not.toMatch(/do not volunteer/i);
    expect(t).toMatch(/never tell the caller to stop pushing/i);
    expect(t).toMatch(/never say that this is 108/i);
    expect(t).toMatch(/never count aloud/i);
    expect(t).toMatch(/never claim to be the 108 service/i);
    expect(t).toMatch(/This is a demonstration line, and your opening says so/);
    expect(t).not.toMatch(/no ambulance has been sent/i); // the owner dropped the "is it real" rule
    expect(t).not.toMatch(/count "one, two/i);
    expect((buildOperatorConfig('hi', 'm', 'pcmu') as any).instructions).toContain('नादी इमरजेंसी लाइन, यह एक डेमो है। आपकी क्या इमरजेंसी है?');
  });
});

describe('the text message', () => {
  it('link shape and one-line body in each language', async () => {
    const sms = fakeSms();
    const op = new Operator({ publicUrl: 'https://naadi.example/', sms, phone: () => PHONE, incidentId: 'inc1', incidentToken: 'tok_X-1', linkTimeoutMs: 40_000 });
    expect(await op.sendLink('en')).toBe('sent');
    expect(sms.sent[0]!.body).toBe('Naadi CPR coach. Open: https://naadi.example/coach2#i=inc1&t=tok_X-1&lang=en');
    expect(await op.sendLink('hi')).toBe('sent');
    expect(sms.sent[1]!.body).toBe('Naadi CPR coach. Open: https://naadi.example/coach2#i=inc1&t=tok_X-1&lang=hi');
    expect(sms.sent[0]!.body).not.toContain('\n');
    expect(sms.sent[0]!.to).toBe(PHONE);
  });
  it('one send and one resend, then a limit; a failed send is reported and still counts', async () => {
    const sms = fakeSms();
    const op = new Operator({ publicUrl: 'https://x', sms, phone: () => PHONE, incidentId: 'i', incidentToken: 't', linkTimeoutMs: 1 });
    sms.fail = true;
    expect(await op.sendLink('en')).toBe('failed');
    sms.fail = false;
    expect(await op.sendLink('en')).toBe('sent');
    expect(await op.sendLink('en')).toBe('limit');
    expect(sms.sent).toHaveLength(2);
  });
  it('with no number known nothing is sent', async () => {
    const sms = fakeSms();
    const op = new Operator({ publicUrl: 'https://x', sms, phone: () => null, incidentId: 'i', incidentToken: 't', linkTimeoutMs: 1 });
    expect(await op.sendLink('en')).toBe('no_number');
    expect(sms.sent).toHaveLength(0);
  });
});

function liveSocket() {
  const ev: Array<(e: any) => void> = [];
  const cl: Array<() => void> = [];
  const sent: any[] = [];
  const sb: LiveSideband = { send: (e) => void sent.push(e), close: () => void cl.forEach((f) => f()), onEvent: (f) => void ev.push(f), onClose: (f) => void cl.push(f) };
  return { sb, sent, emit: (e: object) => ev.forEach((f) => f(e)) };
}

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let sms: FakeSms;
let events: AgentStreamEvent[];
let s: AgentSession;
let sock: ReturnType<typeof liveSocket>;
let closing: Array<{ text: string; reason?: string }>;
let incidentId: string;
let n = 0;
let logged: string[];

function setup(linkTimeoutMs = 40_000) {
  clock = makeClock();
  fake = fakeOpenAI();
  sms = fakeSms();
  events = [];
  closing = [];
  logged = [];
  incidentId = store.create('practice', 'en').id;
  s = new AgentSession({ incidentId, lang: 'en', openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers, fixedLines: 'clip' });
  sock = liveSocket();
  const tr: AgentTransport = {
    kind: 'call',
    sayFixed: () => new Promise(() => {}),
    mute: () => {},
    close: () => {},
    closeWithLine: async (text, _ms, reason) => void closing.push({ text, reason }),
  };
  const op = new Operator({ publicUrl: 'https://naadi.example', sms, phone: () => PHONE, incidentId, incidentToken: store.get(incidentId)!.token, linkTimeoutMs });
  s.startCall(sock.sb, tr, { sessionId: 'live_c', operator: op });
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-op-'));
  store = new Store(dir, 1e12);
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(JSON.stringify(a)));
  logged = [];
  setup();
});
afterEach(() => {
  s.close();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function caller(text: string, deleg: string) {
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
async function tool(name: string, deleg: string, args: object = {}) {
  sock.emit({ type: 'response.event', delegation_id: deleg, event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${++n}`, name, arguments: JSON.stringify(args) } } });
  await flush();
}
const outputs = () => sock.sent.filter((m) => m.type === 'response.item.create').map((m) => JSON.parse(m.item.output));
const thinking = () => sock.sent.filter((m) => m.type === 'session.thinking.append').map((m) => String(m.content));
const reminders = () => thinking().filter((t) => /text message with the link is waiting/.test(t));

describe('only Indian mobile numbers are texted (D)', () => {
  it('normalises a number to +91 and ten digits starting 6 to 9', () => {
    for (const raw of ['+919876501234', '919876501234', '09876501234', '9876501234', '+91 98765-01234', ' 91 9876501234 ']) expect(indianMobile(raw)).toBe('+919876501234');
    for (const raw of ['+14155550123', '+915876501234', '5876501234', '+9198765012', '+9198765012345', 'anonymous', 'Restricted', '', '+91987650123x', '0091 9876501234']) expect(indianMobile(raw), raw).toBeNull();
  });
  it('any other number gets no text; the model is told to read out the short address and keep coaching', async () => {
    for (const phone of ['+14155550123', 'anonymous', null]) {
      const sms2 = fakeSms();
      const op = new Operator({ publicUrl: 'https://naadi.example/', sms: sms2, phone: () => phone, incidentId: 'i', incidentToken: 't', linkTimeoutMs: 1 });
      expect(await op.sendLink('en')).toBe('no_number');
      expect(sms2.sent).toHaveLength(0);
      expect(op.shortAddress()).toBe('naadi.example');
    }
  });
  it('through the session: refused in the ledger, and the model is told what to do instead', async () => {
    const sms2 = fakeSms();
    const sock2 = liveSocket();
    const s2 = new AgentSession({ incidentId: store.create('practice', 'en').id, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip' });
    const op = new Operator({ publicUrl: 'https://naadi.example', sms: sms2, phone: () => '+14155550123', incidentId: 'i', incidentToken: 't', linkTimeoutMs: 1 });
    s2.startCall(sock2.sb, { kind: 'call', sayFixed: () => new Promise(() => {}), mute() {}, close() {} }, { sessionId: 'x', operator: op });
    for (const w of ['my', 'father']) sock2.emit({ type: 'session.input_transcript.delta', delta: ` ${w}`, event_id: `q${w}` });
    clock.advance(800);
    sock2.emit({ type: 'session.delegation.created', delegation: { id: 'dq', type: 'delegation', target: 'responses' } });
    sock2.emit({ type: 'response.event', delegation_id: 'dq', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cq', name: 'send_link', arguments: '{}' } } });
    await flush();
    expect(sms2.sent).toHaveLength(0);
    const out = sock2.sent.filter((m) => m.type === 'response.item.create').map((m) => JSON.parse(m.item.output)).at(-1);
    expect(out).toEqual({ ok: false, reason: 'no_sms_number', read_out_address: 'naadi.example', keep_coaching_by_voice: true });
    expect(s2.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false });
    s2.close();
  });
});

describe('send_link', () => {
  it('sends the text once, tells the model, and writes the outcome to the ledger', async () => {
    await caller('my father is hurt', 'd1');
    await tool('send_link', 'd1');
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]!.body).toContain(`/coach2#i=${incidentId}&t=`);
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(s.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: true });
  });

  it('a second call is a resend; a third is refused', async () => {
    await caller('my father is hurt', 'd1');
    await tool('send_link', 'd1');
    await tool('send_link', 'd1');
    await tool('send_link', 'd1');
    expect(sms.sent).toHaveLength(2);
    expect(outputs().at(-1)).toMatchObject({ ok: false });
    expect(s.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false });
  });

  it('a failed send says so to the model, which is told to keep coaching by voice', async () => {
    sms.fail = true;
    await caller('my father is hurt', 'd1');
    await tool('send_link', 'd1');
    expect(outputs().at(-1)).toMatchObject({ ok: false, keep_coaching_by_voice: true });
    expect(s.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false });
    expect(s.ledgerLog.at(-1)!.summary).toMatch(/failed/);
  });

  it('is refused on a session with no call (the web transport cannot send texts)', async () => {
    const web = new AgentSession({ incidentId: store.create('practice', 'en').id, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip' });
    await web.start('OFFER');
    fake.sideband.emit({ type: 'session.delegation.created', delegation: { id: 'w1', type: 'delegation', target: 'responses' } });
    fake.sideband.emit({ type: 'response.event', delegation_id: 'w1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'cw', name: 'send_link', arguments: '{}' } } });
    await flush();
    expect(sms.sent).toHaveLength(0);
    expect(web.ledgerLog.at(-1)).toMatchObject({ tool: 'send_link', accepted: false, reason: 'origin_not_allowed' });
    web.close();
  });

  it('after the link timeout with no web join the operator is hinted once to mention the message again', async () => {
    await caller('my father is hurt', 'd1');
    await tool('send_link', 'd1');
    clock.advance(39_000);
    expect(reminders()).toHaveLength(0);
    clock.advance(2_000);
    expect(reminders()).toHaveLength(1);
    clock.advance(200_000);
    expect(reminders()).toHaveLength(1);
  });

  it('no reminder once the screen holds the floor', async () => {
    await caller('my father is hurt', 'd1');
    await tool('send_link', 'd1');
    await s.prepareWeb('OFFER');
    await s.takeFloorForWeb();
    clock.advance(60_000);
    expect(reminders()).toHaveLength(0);
  });
});

describe('end_call', () => {
  it('before compressions: the closing line is spoken and the call ends', async () => {
    await caller('wrong number sorry', 'd1');
    await tool('end_call', 'd1', { reason: 'not_emergency' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(closing).toHaveLength(1);
    expect(closing[0]!.text).toBe(OPERATOR_LINES.en.endNotEmergency);
    expect(closing[0]!.text).toMatch(/108/);
    expect(s.ledgerLog.at(-1)).toMatchObject({ tool: 'end_call', accepted: true });
  });

  it('another emergency gets its own line', async () => {
    await caller('there is a fire', 'd1');
    await tool('end_call', 'd1', { reason: 'other_emergency' });
    expect(closing[0]!.text).toBe(OPERATOR_LINES.en.endOtherEmergency);
  });

  it('is refused once compressions have started, and the call stays', async () => {
    await caller('he collapsed and he is not breathing', 'd1');
    await tool('start_compressions', 'd1');
    expect(s.agentState.coach.beatOn).toBe(true);
    await tool('end_call', 'd1', { reason: 'not_emergency' });
    expect(closing).toHaveLength(0);
    expect(outputs().at(-1)).toMatchObject({ ok: false });
    expect(s.ledgerLog.at(-1)).toMatchObject({ tool: 'end_call', accepted: false, reason: 'wrong_phase' });
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  it('refused after compressions even if they were stopped (the person recovered)', async () => {
    await caller('he collapsed and he is not breathing', 'd1');
    await tool('start_compressions', 'd1');
    await tool('end_call', 'd1', { reason: 'other_emergency' });
    expect(closing).toHaveLength(0);
  });

  it('bad arguments are refused without ending anything', async () => {
    await caller('hello', 'd1');
    await tool('end_call', 'd1', { reason: 'because' });
    expect(closing).toHaveLength(0);
    expect(outputs().at(-1)).toMatchObject({ ok: false });
  });
});

describe('a call that drops while compressions are running', () => {
  const dropped = () => sms.sent.filter((m) => m.body.startsWith('Call dropped. Open: '));

  async function cpr() {
    await caller('he collapsed and he is not breathing', 'd1');
    await tool('start_compressions', 'd1');
    expect(s.agentState.coach.beatOn).toBe(true);
  }

  it('sends the one allowed resend at once, with the link, and keeps the count running for a web join', async () => {
    await cpr();
    await tool('send_link', 'd1');
    expect(sms.sent).toHaveLength(1);
    s.callDropped();
    await flush();
    expect(sms.sent).toHaveLength(2);
    expect(dropped()).toHaveLength(1);
    expect(dropped()[0]!.body).toBe(`Call dropped. Open: https://naadi.example/coach2#i=${incidentId}&t=${store.get(incidentId)!.token}&lang=en`);
    expect(dropped()[0]!.to).toBe(PHONE);
    expect(s.agentState.coach.beatOn).toBe(true);
    expect(s.ledgerLog.some((e) => e.summary.startsWith('call_dropped'))).toBe(true);
  });

  it('the link was texted when the emergency was established, so the dropped-call text is the second', async () => {
    await cpr();
    s.callDropped();
    await flush();
    expect(sms.sent).toHaveLength(2);
    expect(dropped()).toHaveLength(1);
  });

  it('in Hindi when the call was in Hindi (roman letters: Devanagari would make a second segment)', async () => {
    await caller('namaste', 'd0');
    await tool('set_language', 'd0', { lang: 'hi' });
    await caller('he collapsed and he is not breathing', 'd1');
    await tool('start_compressions', 'd1');
    s.callDropped();
    await flush();
    expect(sms.sent.at(-1)!.body).toMatch(/^Call dropped\. Open: https:\/\/naadi\.example\/coach2#i=/);
    expect(sms.sent.at(-1)!.body).toContain('lang=hi');
  });

  it('nothing more than one send and one resend: with both used there is no third', async () => {
    await cpr();
    clock.advance(50_000); // the early link is no longer "just sent": a caller who says it did not arrive gets the resend
    await tool('send_link', 'd1');
    await tool('send_link', 'd1');
    expect(sms.sent).toHaveLength(2);
    s.callDropped();
    await flush();
    expect(sms.sent).toHaveLength(2);
    expect(s.ledgerLog.some((e) => e.summary.startsWith('call_dropped'))).toBe(true);
  });

  it('a failed text is ledgered and nothing throws', async () => {
    await cpr();
    sms.fail = true;
    s.callDropped();
    await flush();
    expect(s.ledgerLog.some((e) => /text message failed/.test(e.summary))).toBe(true);
    expect(s.agentState.coach.beatOn).toBe(true);
  });

  it('with no compressions running nothing is sent', async () => {
    await caller('wrong number', 'd1');
    s.callDropped();
    await flush();
    expect(sms.sent).toHaveLength(0);
    expect(s.ledgerLog.some((e) => e.summary.startsWith('call_dropped'))).toBe(false);
  });

  it('after the screen has the floor it is not the call that dropped', async () => {
    await cpr();
    await tool('send_link', 'd1');
    await s.prepareWeb('OFFER');
    await s.takeFloorForWeb();
    s.callDropped();
    await flush();
    expect(sms.sent).toHaveLength(1);
  });

  it('the number is nowhere but the text message', async () => {
    await cpr();
    s.callDropped();
    await flush();
    expect(JSON.stringify([s.ledgerLog, events, store.get(incidentId), logged])).not.toContain('9876501234');
  });
});

describe('the caller\'s phone number goes nowhere but the text message', () => {
  it('is absent from the ledger, the stream, the incident record, what the model is told and every log line', async () => {
    await caller('my father collapsed', 'd1');
    await tool('send_link', 'd1');
    sms.fail = true;
    await tool('send_link', 'd1');
    await tool('end_call', 'd1', { reason: 'other_emergency' });
    await tool('record', 'd1', { fact: 'someone called 108' });
    s.close('done');
    const everything = JSON.stringify([s.ledgerLog, events, store.get(incidentId), sock.sent, fake.sideband.sent, logged]);
    expect(everything).not.toContain(PHONE);
    expect(everything).not.toContain('9876501234');
  });
});

describe('set_language accepts only en and hi, and keeps the session in step (K)', () => {
  it('another language is refused bad_arguments and nothing changes', async () => {
    await caller('namaste', 'd1');
    await tool('set_language', 'd1', { lang: 'ta' });
    expect(outputs().at(-1)).toMatchObject({ ok: false, reason: 'bad_arguments' });
    expect(s.language).toBe('en');
    expect(s.agentState.coach.lang).toBe('en');
    await tool('set_language', 'd1', { lang: 'xx' });
    await tool('set_language', 'd1', {});
    expect(s.language).toBe('en');
    expect(s.agentState.coach.lang).toBe('en');
  });
  it('hi is accepted: the session, the machine and the lines it speaks are Hindi together', async () => {
    await caller('namaste', 'd1');
    await tool('set_language', 'd1', { lang: 'hi' });
    expect(outputs().at(-1)).toEqual({ ok: true });
    expect(s.language).toBe('hi');
    expect(s.agentState.coach.lang).toBe('hi');
  });
});

describe('a tool result that finishes after the floor moved is dropped (H)', () => {
  it('send_link completing after the screen took the floor is not sent to the new Live socket, and is ledgered', async () => {
    let finish!: (v: { ok: boolean }) => void;
    const slow = { send: () => new Promise<{ ok: boolean }>((r) => (finish = r)) };
    const sock2 = liveSocket();
    const s2 = new AgentSession({ incidentId: store.create('practice', 'en').id, lang: 'en', openai: fake, store, emit: () => {}, now: clock.now, timers: clock.timers, fixedLines: 'clip' });
    const op = new Operator({ publicUrl: 'https://naadi.example', sms: slow, phone: () => PHONE, incidentId: 'i', incidentToken: 't', linkTimeoutMs: 40_000 });
    s2.startCall(sock2.sb, { kind: 'call', sayFixed: () => new Promise(() => {}), mute() {}, close() {} }, { sessionId: 'x', operator: op });
    sock2.emit({ type: 'session.input_transcript.delta', delta: ' collapsed', event_id: 'e1' });
    clock.advance(800);
    sock2.emit({ type: 'session.delegation.created', delegation: { id: 'dh', type: 'delegation', target: 'responses' } });
    sock2.emit({ type: 'response.event', delegation_id: 'dh', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'ch', name: 'send_link', arguments: '{}' } } });
    await flush();
    await s2.prepareWeb('OFFER');
    await s2.takeFloorForWeb();
    const before = fake.sideband.sent.length;
    finish({ ok: true });
    await flush();
    expect(fake.sideband.sent.slice(before).some((m: any) => m.type === 'response.item.create' || m.type === 'response.create')).toBe(false);
    expect(sock2.sent.some((m) => m.type === 'response.item.create')).toBe(false);
    expect(s2.ledgerLog.some((e) => (e.reason as string) === 'not_floor_holder')).toBe(true);
    s2.close();
  });
});

describe('the demonstration dispatch lines', () => {
  it('the opening labels the call as a demo, in English and Hindi', () => {
    expect(OPERATOR_LINES.en.opening).toBe("Naadi emergency line, this is a demo. What's your emergency?");
    expect(OPERATOR_LINES.hi.opening).toContain('डेमो');
  });
  it('the dispatch line covers the four points in order, with and without the text', () => {
    const t = OPERATOR_LINES.en.dispatch;
    const i = ['sending an ambulance', 'he needs CPR', 'texted a link', 'staying on the line'].map((x) => t.indexOf(x));
    expect(i.every((x) => x >= 0)).toBe(true);
    expect([...i].sort((a, b) => a - b)).toEqual(i);
    expect(OPERATOR_LINES.en.dispatchNoText).not.toMatch(/texted/);
    expect(OPERATOR_LINES.hi.dispatch.length).toBeGreaterThan(40);
  });
  it('the operator prompt scripts the dispatch on an adult collapse, and nothing about claiming it is real or saying it is not', () => {
    const t = (buildOperatorConfig('en', 'm', 'pcmu') as any).instructions as string;
    expect(t).toMatch(/I'm sending an ambulance to you now/);
    expect(t).toMatch(/I'm staying on the line with you/);
    expect(t).not.toMatch(/no ambulance has been sent/i);
    expect(t).not.toMatch(/really coming/i);
    expect(t).toMatch(/For these callers never say that help is on the way/); // other emergencies and children: no pretend dispatch
  });
});
