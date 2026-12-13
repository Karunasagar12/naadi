import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { line, type Lang } from '@naadi/core';
import { fakeOpenAI, type FakeOpenAI } from '../src/agent/openai.js';
import { AgentSession, TEXT_CONFIRM_MS, type AgentStreamEvent } from '../src/agent/session.js';
import { CONFIRM_TTL_MS } from '@naadi/core';
import { TEXT_LANGS, reasoningBrain } from '../src/agent/text-transport.js';
import { MIC_GUARD_MS } from '../src/agent/mic-gate.js';
import { Store } from '../src/store.js';
import { flush, makeClock } from './clock-util.js';

/**
 * The text transport: Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi reach the agent coach as finished transcripts.
 * The same gate, server checks and timers as a Live session; the only speech is recorded clips of lines.ts in that language.
 */

let dir: string;
let store: Store;
let clock: ReturnType<typeof makeClock>;
let fake: FakeOpenAI;
let events: AgentStreamEvent[];
let s: AgentSession;

const SIT = (choice: string, confidence = 0.95) => ({ name: 'situation', choice, confidence });
const REPLY = (choice: string, confidence = 0.95) => ({ name: 'reply', choice, confidence });
const of = <T extends AgentStreamEvent['event']>(name: T) => events.filter((e) => e.event === name) as Extract<AgentStreamEvent, { event: T }>[];
const state = () => of('state').at(-1)!.data;
const plays = () => of('play').map((e) => e.data);
const lastPlay = () => plays().at(-1)!;
const ledger = () => s.ledgerLog;

function make(lang: Lang = 'ta', agentTimeoutMs = 2500) {
  clock = makeClock();
  fake = fakeOpenAI();
  events = [];
  const inc = store.create('practice', lang);
  s = new AgentSession({
    incidentId: inc.id, lang, openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers, fixedLines: 'clip', agentTimeoutMs,
  });
  s.startText(reasoningBrain(fake, 'brain-model'));
}

/** The caller says something (already transcribed); the clock moves past the brain and the server checks. */
async function says(text: string, agoMs: number | null = 0, advance = 300) {
  endClips();
  expect(s.textUtterance(text, agoMs === null ? null : clock.now() - agoMs)).toBe(true);
  await flush();
  clock.advance(advance);
  await flush();
}
/** The browser finished every clip that was playing (it reports each one as it ends). A confirming question is reported with `played`. */
function endClips() {
  for (let i = 0; i < 20 && s.playingClip; i++) s.onClipEnded(s.playingClip);
}
/** The browser reports the confirming question finished playing. */
function played() {
  const p = [...plays()].reverse().find((x) => x.confirmationId !== undefined)!;
  s.onPlayed(p.confirmationId!);
}

const PHRASES: Record<(typeof TEXT_LANGS)[number], { collapse: string; breathing: string; crew: string; hedged: string }> = {
  ta: { collapse: 'அவர் மயங்கி விழுந்துட்டார், மூச்சு இல்ல', breathing: 'அவர் மூச்சு விடுகிறார்', crew: 'ஆம்புலன்ஸ் வந்துடுச்சு', hedged: 'மூச்சு விடுகிறார் போல இருக்கு' },
  te: { collapse: 'ఆయన కింద పడిపోయారు, ఊపిరి లేదు', breathing: 'ఊపిరి తీసుకుంటున్నారు', crew: 'అంబులెన్స్ వచ్చింది', hedged: 'బహుశా ఊపిరి తీసుకుంటున్నారు' },
  kn: { collapse: 'ಅವರು ಕುಸಿದು ಬಿದ್ದರು, ಉಸಿರಿಲ್ಲ', breathing: 'ಅವರು ಸರಿಯಾಗಿ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ', crew: 'ಆಂಬುಲೆನ್ಸ್ ಬಂದಿದೆ', hedged: 'ಬಹುಶಃ ಉಸಿರಾಡ್ತಿದ್ದಾರೆ' },
  ml: { collapse: 'അദ്ദേഹം കുഴഞ്ഞു വീണു, ശ്വാസമില്ല', breathing: 'അദ്ദേഹം സാധാരണ ശ്വസിക്കുന്നുണ്ട്', crew: 'ആംബുലൻസ് വന്നു', hedged: 'ഒരുപക്ഷേ ശ്വസിക്കുന്നുണ്ട്' },
  bn: { collapse: 'উনি অজ্ঞান হয়ে পড়ে গেছেন, শ্বাস নেই', breathing: 'উনি স্বাভাবিক শ্বাস নিচ্ছেন', crew: 'অ্যাম্বুলেন্স এসে গেছে', hedged: 'হয়তো শ্বাস নিচ্ছেন' },
  mr: { collapse: 'ते कोसळले, श्वास नाही', breathing: 'ते श्वास घेत आहेत', crew: 'रुग्णवाहिका आली', hedged: 'कदाचित श्वास घेत आहेत' },
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'naadi-text-'));
  store = new Store(dir, 1e12);
});
afterEach(() => {
  s?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe.each(TEXT_LANGS)('a text session in %s', (lang) => {
  const P = PHRASES[lang];
  beforeEach(() => make(lang));

  it('starts with no Live voice: live, text, nothing sent to OpenAI, the machine running in that language', () => {
    expect(s.isText).toBe(true);
    expect(s.live).toBe(true);
    expect(fake.created).toEqual([]);
    expect(fake.liveSockets).toEqual([]);
    expect(of('listening').at(-1)!.data.status).toBe('on');
    expect(plays().length).toBeGreaterThan(0);
    for (const p of plays()) expect(p.lang).toBe(lang);
  });

  it('announces the clip that started before the browser\'s stream opened (the opening line), so the queue behind it is not stuck', () => {
    const snap = s.snapshot().filter((e) => e.event === 'play');
    expect(snap).toHaveLength(1);
    expect(snap[0]!.data).toMatchObject({ lang });
    expect(snap[0]!.data).toEqual(plays()[0]);
  });

  it('starts compressions from the caller\'s first sentence (the server\'s Decisions check), in the caller\'s language', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(P.collapse);
    expect(state().counting).toBe(true);
    expect(fake.decideCalls[0]!.input[0]).toEqual({ role: 'user', content: P.collapse });
    expect(ledger().some((l) => l.tool === 'start_compressions' && l.accepted && /server check/.test(l.summary))).toBe(true);
    for (const p of plays()) expect(p.lang).toBe(lang);
  });

  it('does not play the opening question after compressions started while the opening line was still playing', async () => {
    // The opening line is playing, the first question waits behind it; the caller then says they collapsed.
    expect(plays().map((p) => p.line)).toEqual(['GREETING']);
    fake.decisions = [SIT('collapse_not_breathing')];
    expect(s.textUtterance(P.collapse, clock.now())).toBe(true);
    await flush();
    clock.advance(300);
    await flush();
    expect(state().counting).toBe(true);
    endClips(); // the opening line ends
    const after = plays().map((p) => p.line);
    expect(after).not.toContain('ASK_RESPONSIVE');
    expect(after).not.toContain('ASK_BREATHING');
    expect(after).toContain('POSITION');
  });

  it('stops only on a genuine report after the confirming question, and plays the recovery line in that language', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(P.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(P.breathing, 0, 100);
    expect(lastPlay()).toMatchObject({ line: 'ASK_STOP_BREATHING', lang });
    expect(state().counting).toBe(true);
    played();
    // The caller answers a moment after the question ended (words repeated straight after it ends are the question heard back).
    clock.advance(1500);
    fake.decisions = [REPLY('clear_yes')];
    await says(P.breathing, 100, 100);
    expect(state().counting).toBe(false);
    expect(lastPlay()).toMatchObject({ line: 'RECOVERY', lang });
    expect(ledger().some((l) => l.tool === 'stop_cpr' && l.accepted)).toBe(true);
  });

  it('refuses a hedged reply at full confidence and keeps counting; the question is asked once more', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(P.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(P.breathing, 0, 100);
    played();
    clock.advance(600);
    const asked = plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length;
    fake.decisions = [REPLY('clear_yes', 1)];
    await says(P.hedged, 100, 100);
    expect(state().counting).toBe(true);
    expect(ledger().some((l) => l.tool === 'stop_cpr' && !l.accepted && l.reason === 'reply_is_hedged')).toBe(true);
    expect(plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length).toBe(asked + 1);
  });

  it('never takes the confirming question heard back as the reply', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(P.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(P.breathing, 0, 100);
    played();
    clock.advance(1500);
    const before = fake.decideCalls.length;
    fake.decisions = [REPLY('clear_yes')];
    await says(line(lang, 'ASK_STOP_BREATHING'), 100, 100);
    expect(state().counting).toBe(true);
    expect(s.ledgerLog.some((l) => /echo_of_question/.test(l.summary))).toBe(true);
    expect(fake.decideCalls.length).toBe(before);
  });
});

describe('a text session', () => {
  beforeEach(() => make('ta'));

  it('asks the short stop question (the server raises it), not the long one, in every one of the six languages', () => {
    for (const l of TEXT_LANGS) {
      expect(line(l, 'ASK_STOP_BREATHING').length).toBeLessThan(line(l, 'CONFIRM_BREATHING').length * 0.75);
      expect(line(l, 'ASK_STOP_CREW').length).toBeLessThan(line(l, 'CONFIRM_AMBULANCE').length * 0.75);
    }
  });

  it('the server-raised crew question is the short crew line, and its own words heard back are an echo, not a reply', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"crew"}' }]];
    await says(PHRASES.ta.crew, 0, 100);
    expect(lastPlay()).toMatchObject({ line: 'ASK_STOP_CREW', lang: 'ta' });
    played();
    clock.advance(1500);
    const before = fake.decideCalls.length;
    fake.decisions = [REPLY('clear_yes')];
    await says(line('ta', 'ASK_STOP_CREW'), 100, 100);
    expect(state().counting).toBe(true);
    expect(fake.decideCalls.length).toBe(before);
    expect(s.ledgerLog.some((l) => /echo_of_question/.test(l.summary))).toBe(true);
  });

  it('the Start tap already began the count (cprRunning): compressions run at once and no opening line is queued', () => {
    s.close();
    make('ta');
    s.close();
    clock = makeClock();
    events = [];
    const inc = store.create('practice', 'ta');
    s = new AgentSession({ incidentId: inc.id, lang: 'ta', openai: fake, store, emit: (e) => void events.push(e), now: clock.now, timers: clock.timers, fixedLines: 'clip', agentTimeoutMs: 2500 });
    s.startText(reasoningBrain(fake, 'm'), { cprRunning: true });
    expect(state().counting).toBe(true);
    expect(plays().map((p) => p.line)).not.toContain('GREETING');
    expect(plays().map((p) => p.line)).not.toContain('ASK_RESPONSIVE');
    expect(ledger().some((l) => l.tool === 'start_compressions' && l.accepted)).toBe(true);
  });

  describe('the microphone gate (the server decides what can be a reply)', () => {
    /** The browser finishes the clips ahead of the question, so the question clip itself is sent and playing. */
    const untilQuestion = () => {
      for (let i = 0; i < 20 && s.playingClip && s.playingClip !== 'ASK_STOP_BREATHING'; i++) s.onClipEnded(s.playingClip);
    };
    async function asked() {
      fake.decisions = [SIT('collapse_not_breathing')];
      await says(PHRASES.ta.collapse);
      fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
      await says(PHRASES.ta.breathing, 0, 100);
    }

    it('the session has a gate; it drops when the confirming question clip is sent, not when it is only queued', async () => {
      const gate = s.micGate!;
      expect(gate.open).toBe(false);
      fake.decisions = [SIT('collapse_not_breathing')];
      await says(PHRASES.ta.collapse);
      fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
      expect(s.textUtterance(PHRASES.ta.breathing, clock.now())).toBe(true);
      await flush();
      // The question is accepted but waits behind the position line that is playing: the microphone is still forwarded.
      expect(s.playingClip).not.toBe('ASK_STOP_BREATHING');
      expect(gate.open).toBe(false);
      untilQuestion();
      expect(s.playingClip).toBe('ASK_STOP_BREATHING');
      expect(gate.open).toBe(true);
    });

    it('resumes 700 ms after the clip is reported ended, and ledgers the period', async () => {
      await asked();
      untilQuestion();
      const gate = s.micGate!;
      expect(gate.open).toBe(true);
      clock.advance(6000);
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS - 1);
      expect(gate.open).toBe(true);
      clock.advance(1);
      expect(gate.open).toBe(false);
      const row = ledger().find((l) => l.tool === 'mic_gate');
      expect(row).toBeDefined();
      expect(row!.accepted).toBe(true);
      expect(row!.summary).toMatch(/confirming question open 6\.\d s \(question ended\): speech in it is not a reply/);
    });

    it('a clip that is never reported ended: dropped until the session gives the clip up, then resumed, and the ledger says so', async () => {
      await asked();
      untilQuestion();
      const gate = s.micGate!;
      clock.advance(14_000);
      expect(gate.open).toBe(true);
      clock.advance(2000); // the clip fallback (15 s) plus the guard
      expect(gate.open).toBe(false);
      expect(ledger().find((l) => l.tool === 'mic_gate')!.summary).toMatch(/clip never reported ended/);
    });

    it('ordinary lines (not a confirming question) never drop the microphone', async () => {
      const gate = s.micGate!;
      fake.decisions = [SIT('collapse_not_breathing')];
      await says(PHRASES.ta.collapse);
      for (let i = 0; i < 6; i++) {
        expect(gate.open).toBe(false);
        endClips();
      }
      expect(ledger().some((l) => l.tool === 'mic_gate')).toBe(false);
    });

    it('FINDING 1: words the server could not tie to audio forwarded after the question (at = null) can never stop compressions, whatever Decisions says', async () => {
      await asked();
      untilQuestion();
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS + 200);
      fake.decisions = [REPLY('clear_yes', 1)];
      const before = fake.decideCalls.length;
      expect(s.textUtterance(PHRASES.ta.breathing, null, { duringQuestion: true, qEnd: null, lastWordMs: null })).toBe(true);
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(true);
      expect(ledger().some((l) => l.tool === 'stop_cpr' && l.accepted)).toBe(false);
      // The server does not even ask Decisions: the utterance is earlier than the question's end.
      expect(fake.decideCalls.slice(before).some((c) => (c.questions as Array<{ name: string }>).some((q) => q.name === 'reply'))).toBe(false);
    });

    it('FINDING 2: the question\'s own fragment ("மூச்சு விடுறாங்க"), unbound, never stops compressions', async () => {
      await asked();
      untilQuestion();
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS + 200);
      fake.decisions = [REPLY('clear_yes', 1)];
      expect(s.textUtterance('மூச்சு விடுறாங்க', null, { duringQuestion: true, qEnd: null, lastWordMs: null })).toBe(true);
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(true);
    });

    it('a transcript bound to audio forwarded after the question (at after the guard) is evaluated and can stop', async () => {
      await asked();
      untilQuestion();
      s.onClipEnded('ASK_STOP_BREATHING');
      played();
      clock.advance(MIC_GUARD_MS + 1500);
      fake.decisions = [REPLY('clear_yes')];
      expect(s.textUtterance(PHRASES.ta.breathing, clock.now() - 500)).toBe(true);
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(false);
    });

    /** A reply spoken at server time `at`, after a question whose period ended at `qEnd`; `d` says when its words were heard. */
    async function askedAndClosed() {
      await asked();
      untilQuestion();
      clock.advance(6000);
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS);
      return s.micGate!.periods().at(-1)!.end!;
    }
    const during = (qEnd: number, lastWordAgo: number, over: object = {}) => ({ duringQuestion: true, straddles: false, qEnd, lastWordMs: qEnd - lastWordAgo, ...over });

    it('FINDING 2: speech during the question near its end, then the rest after it: the rest is not a reply, the ledger says spoke_during_question, and the question is asked again once', async () => {
      const qEnd = await askedAndClosed();
      fake.decisions = [REPLY('clear_yes', 1)];
      // "I don't think..." heard in the last second of the question (words earlier than the guard), delivered after it ended
      expect(s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 800))).toBe(true);
      await flush();
      const asks = plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length;
      clock.advance(1500);
      // ...then "he is breathing normally" after the guard: bound by the path, but not a reply
      const before = fake.decideCalls.length;
      expect(s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd })).toBe(true);
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(true);
      expect(fake.decideCalls.slice(before).some((c) => (c.questions as Array<{ name: string }>).some((q) => q.name === 'reply'))).toBe(false);
      expect(ledger().some((l) => l.tool === 'mic_gate' && /^spoke_during_question/.test(l.summary))).toBe(true);
      expect(plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length).toBe(asks + 1);
    });

    it('...and the answer to the asked-again question is a fresh reply that can stop', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 500));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd });
      await flush();
      clock.advance(300);
      // the second question is sent, plays and ends
      for (let i = 0; i < 6 && s.playingClip !== 'ASK_STOP_BREATHING'; i++) s.onClipEnded(s.playingClip!);
      clock.advance(3000);
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS + 1200);
      fake.decisions = [REPLY('clear_yes')];
      expect(s.textUtterance(PHRASES.ta.breathing, clock.now() - 400, { duringQuestion: false, qEnd: s.micGate!.periods().at(-1)!.end })).toBe(true);
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(false);
    });

    it('a segment that straddles the end of the question counts as mid-sentence even if its last word is later than 3 s from the end', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('x', null, during(qEnd, -4000, { straddles: true }));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd });
      await flush();
      expect(ledger().some((l) => /^spoke_during_question/.test(l.summary))).toBe(true);
    });

    it('speech during the question that ended more than 3 s before it closed does not make the next reply mid-sentence', async () => {
      const qEnd = await askedAndClosed();
      fake.decisions = [REPLY('clear_yes')];
      s.textUtterance('ஆமாம்', null, during(qEnd, 3500));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 400, { duringQuestion: false, qEnd });
      await flush();
      clock.advance(300);
      await flush();
      expect(ledger().some((l) => /^spoke_during_question/.test(l.summary))).toBe(false);
      expect(state().counting).toBe(false);
    });

    it('the question heard back during its own period (an echo) does not make the caller mid-sentence', async () => {
      const qEnd = await askedAndClosed();
      fake.decisions = [REPLY('clear_yes')];
      s.textUtterance(line('ta', 'ASK_STOP_BREATHING'), null, during(qEnd, 300));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 400, { duringQuestion: false, qEnd });
      await flush();
      clock.advance(300);
      await flush();
      expect(ledger().some((l) => /^spoke_during_question/.test(l.summary))).toBe(false);
      expect(state().counting).toBe(false);
    });

    it('FINDING 1: words the path placed inside the question (a late burst of audio) are never bound, whatever the Decisions check says', async () => {
      const qEnd = await askedAndClosed();
      fake.decisions = [REPLY('clear_yes', 1)];
      const before = fake.decideCalls.length;
      s.textUtterance(PHRASES.ta.breathing, null, during(qEnd, 2500));
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(true);
      expect(fake.decideCalls.slice(before).some((c) => (c.questions as Array<{ name: string }>).some((q) => q.name === 'reply'))).toBe(false);
    });

    it('the re-ask has a limit: a caller who talks across the asked-again question too is told to keep going and use the button, not asked again', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 500));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd }); // the re-ask happens
      await flush();
      const asks = plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length;
      for (let i = 0; i < 8 && s.playingClip !== 'ASK_STOP_BREATHING'; i++) s.onClipEnded(s.playingClip!);
      clock.advance(3000);
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      const qEnd2 = s.micGate!.periods().at(-1)!.end ?? clock.now() + MIC_GUARD_MS;
      clock.advance(MIC_GUARD_MS);
      // the caller talks across this one too
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd2, 500));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd: qEnd2 });
      await flush();
      endClips(); // the keep-going line ends, the button line follows
      expect(plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length).toBe(asks); // no third question
      expect(plays().some((p) => p.line === 'NO_MATCH' && p.lang === 'ta')).toBe(true);
      expect(ledger().some((l) => /not asking a third time/.test(l.summary))).toBe(true);
      expect(state().counting).toBe(true);
      expect(s.agentState.coach.phase).toBe('CPR');
    });

    it('every way a stop attempt ends gives the next attempt its own re-ask (a button press here), so the limit is per attempt', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 500));
      await flush();
      clock.advance(1500);
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd }); // attempt 1: its re-ask is used
      await flush();
      expect(ledger().filter((l) => /^spoke_during_question:/.test(l.summary))).toHaveLength(1);
      // The attempt ends: a button press takes the machine out of the confirmation.
      s.onButton('breathing');
      s.onButton('not_breathing');
      await flush();
      expect(s.agentState.coach.phase).not.toMatch(/^CONFIRM/);
      // A new attempt: compressions running again, the caller reports, a question is asked and played.
      s.onButton('ready');
      await flush();
      fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
      fake.decisions = [SIT('collapse_not_breathing')];
      await says(PHRASES.ta.breathing, null, 100);
      for (let i = 0; i < 10 && s.playingClip !== 'ASK_STOP_BREATHING'; i++) s.onClipEnded(s.playingClip!);
      expect(s.agentState.coach.phase).toBe('CONFIRM_BREATHING');
      {
        clock.advance(3000);
        played();
        s.onClipEnded('ASK_STOP_BREATHING');
        const q = s.micGate!.periods().at(-1)!.end ?? clock.now() + MIC_GUARD_MS;
        clock.advance(MIC_GUARD_MS);
        s.textUtterance('எனக்கு தெரியல', null, during(q, 500));
        await flush();
        clock.advance(1500);
        s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd: q });
        await flush();
        // attempt 2 gets its own single re-ask (not the "third time" message)
        expect(ledger().some((l) => /not asking a third time/.test(l.summary))).toBe(false);
        expect(ledger().filter((l) => /^spoke_during_question:/.test(l.summary)).length).toBe(2);
      }
    });

    it('a mid-sentence flag ends with its question: a report made after the window lapsed is not held against it', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 500));
      await flush();
      clock.advance(TEXT_CONFIRM_MS + 100); // the confirm window closes: keep-going, back to compressions
      await flush();
      expect(s.agentState.coach.phase).toBe('CPR');
      const asks = plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length;
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 300, { duringQuestion: false, qEnd });
      await flush();
      expect(ledger().some((l) => /^spoke_during_question/.test(l.summary))).toBe(false);
      expect(plays().filter((p) => p.line === 'ASK_STOP_BREATHING').length).toBe(asks);
    });

    it('a new question period forgets a mid-sentence flag from the last one', async () => {
      const qEnd = await askedAndClosed();
      s.textUtterance('எனக்கு தெரியல', null, during(qEnd, 500));
      await flush();
      // the machine's confirm window lapses, the caller reports again, a new question is asked
      clock.advance(TEXT_CONFIRM_MS + 100);
      await flush();
      fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
      await says(PHRASES.ta.breathing, null, 100);
      for (let i = 0; i < 8 && s.playingClip !== 'ASK_STOP_BREATHING'; i++) s.onClipEnded(s.playingClip!);
      clock.advance(3000);
      played();
      s.onClipEnded('ASK_STOP_BREATHING');
      clock.advance(MIC_GUARD_MS + 1200);
      fake.decisions = [REPLY('clear_yes')];
      s.textUtterance(PHRASES.ta.breathing, clock.now() - 400, { duringQuestion: false, qEnd: s.micGate!.periods().at(-1)!.end });
      await flush();
      clock.advance(300);
      await flush();
      expect(state().counting).toBe(false);
    });

    it('closing the session ends any dropped period', async () => {
      await asked();
      untilQuestion();
      const gate = s.micGate!;
      expect(gate.open).toBe(true);
      s.close();
      expect(gate.open).toBe(false);
    });
  });

  it('a text session\'s confirm window is longer than the machine\'s 7 s but ends before the confirmation expires', async () => {
    expect(TEXT_CONFIRM_MS).toBeGreaterThan(7000);
    expect(TEXT_CONFIRM_MS).toBeLessThan(CONFIRM_TTL_MS);
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing, 0, 100);
    played();
    endClips();
    clock.advance(8500); // past the machine's 7 s
    await flush();
    expect(s.agentState.coach.phase).toBe('CONFIRM_BREATHING');
    fake.decisions = [REPLY('clear_yes')];
    await says(PHRASES.ta.breathing, 100, 100); // the slow reply is still heard
    expect(state().counting).toBe(false);
  });

  it('the longer window still closes: with no reply the question lapses at the text window and compressions go on', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing, 0, 100);
    played();
    endClips();
    clock.advance(TEXT_CONFIRM_MS + 100);
    await flush();
    expect(s.agentState.coach.phase).toBe('CPR');
    expect(state().counting).toBe(true);
  });

  it('speaks only recorded lines: what the brain writes is never played, said or sent anywhere', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'record', arguments: '{"fact":"caller says he collapsed"}' }]];
    await says('அவர் பெயர் ராமு');
    for (const p of plays()) expect(Object.keys(p).sort()).toEqual(expect.arrayContaining(['line', 'lang']));
    // Every line played exists in lines.ts for Tamil.
    for (const p of plays()) expect(line('ta', p.line).length).toBeGreaterThan(0);
    expect(fake.sideband.sent).toEqual([]);
    expect(s.agentState.facts).toContain('caller says he collapsed');
  });

  it('puts the brain\'s tool calls through the gate: a stop with no question is refused and counting goes on', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'stop_cpr', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing);
    expect(state().counting).toBe(true);
    expect(ledger().some((l) => l.tool === 'stop_cpr' && !l.accepted)).toBe(true);
  });

  it('lets the brain start compressions on its own call, through the gate', async () => {
    fake.decisions = [SIT('unclear')];
    fake.responses = [[{ name: 'start_compressions', arguments: '{}' }]];
    await says('ஐயோ, அவர் விழுந்துட்டார்');
    expect(state().counting).toBe(true);
    expect(ledger().some((l) => l.tool === 'start_compressions' && l.accepted)).toBe(true);
    expect(fake.respondCalls[0]!.model).toBe('brain-model');
    expect(fake.respondCalls[0]!.instructions).toMatch(/no voice/i);
  });

  it('ignores a tool the coach does not have', async () => {
    fake.decisions = [SIT('unclear')];
    fake.responses = [[{ name: 'send_link', arguments: '{}' }, { name: 'end_call', arguments: '{"reason":"not_emergency"}' }]];
    await says('ஐயோ');
    expect(ledger().some((l) => l.tool === 'send_link' || l.tool === 'end_call')).toBe(false);
  });

  it('judges a reply that began while the question was still playing as one that did, and refuses it', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing, 0, 100);
    clock.advance(1000);
    played(); // the clip ended just now
    clock.advance(200);
    fake.decisions = [REPLY('clear_yes')];
    // The browser says the caller began speaking 1.5 s ago, before the clip ended.
    await says(`ஆமாம் ஆமாம் இப்போது ${PHRASES.ta.breathing}`, 1500, 100);
    expect(state().counting).toBe(true);
    // The server does not even ask Decisions about it: it began before the question finished.
    expect(fake.decideCalls.some((c) => (c.questions as Array<{ name: string }>).some((q) => q.name === 'reply'))).toBe(false);
    expect(ledger().some((l) => l.tool === 'stop_cpr' && l.accepted)).toBe(false);
  });

  it('a bare yes never stops it', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing, 0, 100);
    played();
    clock.advance(600);
    fake.decisions = [REPLY('clear_yes')];
    await says('ஆமாம்', 100, 100);
    expect(state().counting).toBe(true);
  });

  it('after two refused replies the caller is pointed to the buttons with the written "tap a button" line', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    fake.responses = [[{ name: 'ask_stop_confirmation', arguments: '{"kind":"breathing"}' }]];
    await says(PHRASES.ta.breathing, 0, 100);
    played();
    clock.advance(600);
    fake.decisions = [REPLY('clear_yes')];
    await says(PHRASES.ta.hedged, 100, 100);
    played();
    clock.advance(600);
    await says('ஒருவேளை மூச்சு விடுகிறார்', 100, 100);
    expect(state().counting).toBe(true);
    expect(plays().some((p) => p.line === 'NO_MATCH' && p.lang === 'ta')).toBe(true);
  });

  it('a brain that fails leaves the server checks and the keyword coach: the count still starts and nothing is silent', async () => {
    fake.failRespond = true;
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    expect(state().counting).toBe(true);
    expect(ledger().some((l) => l.tool === 'server_check' && !l.accepted && /reasoning model/.test(l.summary))).toBe(true);
  });

  it('refuses an empty or blank utterance and one after it closed', async () => {
    expect(s.textUtterance('   ', null)).toBe(false);
    s.close();
    expect(s.textUtterance('ஐயோ', null)).toBe(false);
  });

  it('a session that is not a text session takes no text utterances', () => {
    clock = makeClock();
    const inc = store.create('practice', 'en');
    const live = new AgentSession({ incidentId: inc.id, lang: 'en', openai: fake, store, emit: () => undefined, now: clock.now, timers: clock.timers, fixedLines: 'clip' });
    expect(live.isText).toBe(false);
    expect(live.textUtterance('he collapsed', null)).toBe(false);
    live.close();
  });

  it('a session cannot be started twice', () => {
    expect(() => s.startText(reasoningBrain(fake, 'm'))).toThrow();
  });

  it('keeps the keyword coach as the fallback: "not breathing" after a stop button goes back to the hands step', async () => {
    fake.decisions = [SIT('collapse_not_breathing')];
    await says(PHRASES.ta.collapse);
    s.onButton('breathing');
    s.onButton('breathing');
    await flush();
    clock.advance(10);
    expect(state().counting).toBe(false);
    fake.decisions = [];
    await says('மூச்சு இல்ல', 0, 3000);
    // "not breathing" after a stop goes back through the hands step to compressions.
    expect(state().step).toBe('hands');
    expect(ledger().some((l) => l.tool === 'fallback_intent' && /NOT_BREATHING/.test(l.summary))).toBe(true);
  });
});
