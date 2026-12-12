# Agent Gate (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pure, tested layer in `packages/core` through which every AI-agent tool call must pass, so the agent can drive the existing CPR state machine freely but can never stop compressions without confirmed evidence.

**Architecture:** A new reducer, `applyTool`, wraps the existing `step()` state machine. It translates agent tools into the machine's existing `CoachEvent`s, refuses anything the rules forbid, and appends every attempt (accepted or refused, with a reason) to a ledger. A separate pure function, `guardSpeech`, checks what the voice model said during compressions. No network, no vendor SDK, no timers of its own: time and evidence are passed in.

**Tech Stack:** TypeScript, Vitest, existing `packages/core` (no new dependencies).

**Spec:** `docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md` (sections "Tools", "The voice is guarded as well as the tool", "The server owns the case file", "Added after the founder review").

This is plan 1 of 4. Later plans (server agent service, web coach and screens, phone line and SMS) consume the interfaces below and are written after an API spike with real OpenAI credentials.

## Global Constraints

- Work on a branch from `origin/agent-coach` (the integration branch), PR back into `agent-coach`. Never into `main`.
- Do not change the behaviour of `step()` in `packages/core/src/machine.ts` or anything in `intents.ts`. The gate calls them; it does not edit them. The existing tests, including "holds for 3000 random event sequences", must pass unchanged.
- Once compressions start, only a confirmed "breathing" or "ambulance crew is here" (or a button press) stops them. The gate never emits an event with `source: 'button'`; buttons bypass the gate and go to `step()` directly, as today.
- A bare "yes" is never enough to stop. The reply must itself say the thing ("breathing normally", "the ambulance is here"), as `machine.ts` already requires.
- Confirmation window: `CONFIRM_TTL_MS = 12000` from the moment the confirming question finished playing.
- Decisions threshold: `STOP_MIN_CONFIDENCE = 0.85`.
- One retry per stop attempt: after a refused `stop_cpr`, one more `ask_stop_confirmation` of the same kind is allowed; after a second refusal the outcome carries `pointToButtons: true`.
- Adults only: no tool takes an age; nothing here adapts technique.
- Commit identity is preset in the repo config. No `Co-Authored-By` lines, no "Generated with" footers.
- Before finishing: `npm test`, `npm run typecheck`, `npm run build` all pass.

## Review Focus

1. **Echo as evidence.** The agent's own speech or the spoken count is transcribed and offered as the caller's reply. Expected: refused. Owned by Task 2 (`reply.fromCaller` must be true).
2. **Stale tool call.** A `stop_cpr` computed for an earlier incident version arrives after the caller has said something new. Expected: refused as stale, state unchanged. Owned by Task 1.
3. **Reply before the question ended.** The caller answers while the confirming question is still playing. Expected: refused (`playedAt` is null or later than the reply). Owned by Task 2.
4. **Voice says "stop" without the tool.** During compressions the voice model says "you can stop now" or "turn him on his side". Expected: `guardSpeech` flags it in English and Hindi, and never flags "don't stop" or "never stop pushing". Owned by Task 4.
5. **Unknown or malformed tool.** A tool name the gate does not know, or a missing field. Expected: refused with reason `unknown_tool` or `bad_arguments`, state unchanged, ledger entry written. Owned by Task 1.

---

## File Structure

- Create `packages/core/src/agent.ts`: types (`AgentState`, `ToolCall`, `ToolOutcome`, `LedgerEntry`, `ReplyEvidence`), constants, `initialAgentState`, `applyTool`, `notePlayed`, `noteCallerSpoke`.
- Create `packages/core/src/voiceguard.ts`: `guardSpeech`.
- Modify `packages/core/src/index.ts`: export both.
- Create `packages/core/test/agent.test.ts`, `packages/core/test/agent-invariant.test.ts`, `packages/core/test/voiceguard.test.ts`.

---

### Task 1: Agent state, versioning, ledger, and the non-stop tools

**Files:**
- Create: `packages/core/src/agent.ts`
- Modify: `packages/core/src/index.ts` (add `export * from './agent.js';`)
- Test: `packages/core/test/agent.test.ts`

**Interfaces:**
- Consumes: `step`, `initialState`, `CoachState`, `CoachEvent`, `Effect`, `Phase` from `./machine.js`; `Lang`, `Intent` from `./types.js`.
- Produces:

```ts
export const CONFIRM_TTL_MS = 12000;
export const STOP_MIN_CONFIDENCE = 0.85;

export type StopKind = 'breathing' | 'crew';

export interface ReplyEvidence {
  /** What the caller said, as transcribed. */
  text: string;
  /** Wall-clock ms when the caller's speech started. */
  at: number;
  /** False when the text is the agent's own speech or the count picked up by the mic. */
  fromCaller: boolean;
  /** Result of the bounded yes/no/unclear check on this reply. */
  verdict: 'clear_yes' | 'clear_no' | 'unclear';
  confidence: number;
}

export type ToolCall =
  | { tool: 'record'; fact: string }
  | { tool: 'set_language'; lang: Lang }
  | { tool: 'report_responsive'; answer: 'yes' | 'no' | 'unsure' }
  | { tool: 'report_breathing'; answer: 'normal' | 'not_normal' | 'unsure' }
  | { tool: 'start_compressions' }
  | { tool: 'ask_stop_confirmation'; kind: StopKind }
  | { tool: 'stop_cpr'; kind: StopKind; reply: ReplyEvidence }
  | { tool: 'restart_cpr' };

export type RefusalReason =
  | 'unknown_tool' | 'bad_arguments' | 'stale' | 'wrong_phase'
  | 'no_confirmation_asked' | 'confirmation_kind_mismatch' | 'question_not_finished'
  | 'confirmation_expired' | 'reply_not_from_caller' | 'reply_before_question'
  | 'verdict_not_clear_yes' | 'low_confidence' | 'reply_does_not_say_it';

export interface ToolOutcome {
  accepted: boolean;
  reason?: RefusalReason;
  /** True after the second refused stop of the same kind: tell the caller to use the buttons. */
  pointToButtons?: boolean;
}

export interface LedgerEntry {
  at: number;
  version: number;
  tool: string;
  accepted: boolean;
  reason?: RefusalReason;
  phaseBefore: Phase;
  phaseAfter: Phase;
}

export interface Confirmation {
  id: number;
  kind: StopKind;
  askedAt: number;
  /** Set by notePlayed when the question finished playing; null until then. */
  playedAt: number | null;
  refusals: number;
}

export interface AgentState {
  coach: CoachState;
  /** Increases on every accepted tool call and every caller utterance. */
  version: number;
  confirmation: Confirmation | null;
  nextConfirmationId: number;
  facts: string[];
  ledger: LedgerEntry[];
}

export function initialAgentState(coach: CoachState): AgentState;

export interface ToolContext { now: number; /** The incident version the call was computed against. */ version: number }

export function applyTool(s: AgentState, call: ToolCall, ctx: ToolContext): { state: AgentState; effects: Effect[]; outcome: ToolOutcome };

/** The caller said something new: bump the version so in-flight tool calls go stale. */
export function noteCallerSpoke(s: AgentState): AgentState;

/** The confirming question with this id finished playing at `now`. */
export function notePlayed(s: AgentState, confirmationId: number, now: number): AgentState;
```

Mapping of tools to machine events (all with `source: 'voice'`, `now: ctx.now`):

| Tool | Allowed in phase | Events sent to `step()` in order |
|---|---|---|
| `set_language` | any | `{type:'LANG', lang}` |
| `report_responsive` yes / no / unsure | `ASK_RESPONSIVE` | `INTENT YES` / `INTENT NO` / `INTENT UNSURE` |
| `report_breathing` normal / not_normal / unsure | `ASK_BREATHING` | `INTENT BREATHING` / `INTENT NOT_BREATHING` / `INTENT UNSURE` |
| `start_compressions` | `LISTEN`, `ASK_RESPONSIVE`, `ASK_BREATHING`, `CONSCIOUS`, `POSITION` | from `ASK_RESPONSIVE`: `INTENT NO`; then if `ASK_BREATHING`: `INTENT NOT_BREATHING`; then if `POSITION`: `READY`. From `CONSCIOUS`: `INTENT NO` first. Stop as soon as the phase is `CPR` |
| `restart_cpr` | `RECOVERY` | `INTENT NOT_BREATHING` |
| `record` | any | none; appends to `facts` |

Any other phase gives `wrong_phase`. `ctx.version !== s.version` gives `stale`. Every call, accepted or not, appends one `LedgerEntry`. Accepted calls increase `version` by 1. Effects from all `step()` calls are concatenated in order.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { applyTool, initialAgentState, noteCallerSpoke, initialState, step } from '../src/index.js';

const started = () => {
  const s = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
  return initialAgentState(s); // phase ASK_RESPONSIVE
};

describe('agent gate: non-stop tools', () => {
  it('start_compressions goes straight from the first question to CPR', () => {
    const a = started();
    const r = applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version });
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach.phase).toBe('CPR');
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.state.version).toBe(a.version + 1);
  });

  it('refuses a stale call and leaves state untouched', () => {
    const a = noteCallerSpoke(started());
    const r = applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version - 1 });
    expect(r.outcome).toEqual({ accepted: false, reason: 'stale' });
    expect(r.state.coach).toEqual(a.coach);
    expect(r.state.ledger.at(-1)).toMatchObject({ tool: 'start_compressions', accepted: false, reason: 'stale' });
  });

  it('refuses a tool in the wrong phase', () => {
    const a = started();
    const r = applyTool(a, { tool: 'restart_cpr' }, { now: 1000, version: a.version });
    expect(r.outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
  });

  it('refuses an unknown tool and a malformed one, and logs both', () => {
    const a = started();
    const r1 = applyTool(a, { tool: 'give_drugs' } as never, { now: 1, version: a.version });
    expect(r1.outcome.reason).toBe('unknown_tool');
    const r2 = applyTool(r1.state, { tool: 'report_breathing' } as never, { now: 2, version: r1.state.version });
    expect(r2.outcome.reason).toBe('bad_arguments');
    expect(r2.state.ledger).toHaveLength(2);
  });

  it('records facts without changing the phase', () => {
    const a = started();
    const r = applyTool(a, { tool: 'record', fact: 'caller is alone' }, { now: 5, version: a.version });
    expect(r.state.facts).toEqual(['caller is alone']);
    expect(r.state.coach.phase).toBe('ASK_RESPONSIVE');
  });

  it('restart_cpr from RECOVERY returns to positioning', () => {
    // reach RECOVERY through buttons, which bypass the gate
    let c = step(initialState('en'), { type: 'START', mode: 'practice', lang: 'en', now: 0 }).state;
    for (const ev of [
      { type: 'INTENT', intent: 'NO', source: 'button', now: 1 },
      { type: 'INTENT', intent: 'NOT_BREATHING', source: 'button', now: 2 },
      { type: 'READY', now: 3 },
      { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 4 },
      { type: 'INTENT', intent: 'BREATHING', source: 'button', now: 5 },
    ] as const) c = step(c, ev).state;
    expect(c.phase).toBe('RECOVERY');
    const a = initialAgentState(c);
    const r = applyTool(a, { tool: 'restart_cpr' }, { now: 10, version: a.version });
    expect(r.outcome.accepted).toBe(true);
    expect(r.state.coach.phase).toBe('POSITION');
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w packages/core -- agent.test`
Expected: FAIL, `applyTool` is not exported.

- [ ] **Step 3: Implement `packages/core/src/agent.ts` with the types and functions above, except `ask_stop_confirmation` and `stop_cpr`, which return `wrong_phase` for now; add the export to `index.ts`**

Validate arguments before the phase check (`bad_arguments` when a required field is missing or not one of the listed values; `unknown_tool` when `call.tool` is not in the union).

- [ ] **Step 4: Run to verify they pass**

Run: `npm run test -w packages/core -- agent.test`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agent.ts packages/core/src/index.ts packages/core/test/agent.test.ts
git commit -m "Agent gate: state, versioning, ledger and the non-stop tools"
```

---

### Task 2: The locked stop

**Files:**
- Modify: `packages/core/src/agent.ts`
- Test: `packages/core/test/agent.test.ts` (new `describe`)

**Interfaces:**
- Consumes: Task 1's types; `matchIntent` from `./intents.js`.
- Produces: `ask_stop_confirmation` and `stop_cpr` behaviour inside `applyTool`; `notePlayed`.

Rules:

`ask_stop_confirmation(kind)`: allowed in `CPR`, or in `CONFIRM_BREATHING` / `CONFIRM_AMBULANCE` when the open confirmation has `refusals === 1` (the one retry). Sends `INTENT BREATHING` (kind `breathing`) or `INTENT AMBULANCE` (kind `crew`) to `step()` when in `CPR`; when retrying inside a confirm phase it sends nothing to `step()` and returns one effect `{type:'say', line: <the phase's confirm line>, lang}`. Sets `confirmation = { id: nextConfirmationId, kind, askedAt: now, playedAt: null, refusals: <carried over on a retry, else 0> }` and increments `nextConfirmationId`.

`stop_cpr(kind, reply)`: checks, in this order, returning the first failure:

1. phase is `CONFIRM_BREATHING` or `CONFIRM_AMBULANCE`, else `wrong_phase`
2. `confirmation` exists, else `no_confirmation_asked`
3. `confirmation.kind === kind` and matches the phase, else `confirmation_kind_mismatch`
4. `confirmation.playedAt !== null`, else `question_not_finished`
5. `ctx.now - confirmation.playedAt <= CONFIRM_TTL_MS`, else `confirmation_expired`
6. `reply.fromCaller === true`, else `reply_not_from_caller`
7. `reply.at >= confirmation.playedAt`, else `reply_before_question`
8. `reply.verdict === 'clear_yes'`, else `verdict_not_clear_yes`
9. `reply.confidence >= STOP_MIN_CONFIDENCE`, else `low_confidence`
10. `matchIntent(reply.text, coach.lang)?.intent` is `BREATHING` for kind `breathing`, or `AMBULANCE` / `ARRIVED` for kind `crew`, else `reply_does_not_say_it`

On success: send that matched intent to `step()` with `source: 'voice'`, clear `confirmation`. On refusal: `confirmation.refusals += 1`; when it reaches 2, set `outcome.pointToButtons = true`. A refusal never sends anything to `step()`, so the machine's own 7-second confirm timer still returns to CPR.

- [ ] **Step 1: Write the failing tests**

```ts
describe('agent gate: locked stop', () => {
  const inCpr = () => {
    const a = started();
    return applyTool(a, { tool: 'start_compressions' }, { now: 1000, version: a.version }).state;
  };
  const good = (at: number) => ({ text: 'yes he is breathing normally', at, fromCaller: true, verdict: 'clear_yes' as const, confidence: 0.97 });
  const asked = () => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 2000, version: a.version });
    expect(r.state.coach.phase).toBe('CONFIRM_BREATHING');
    expect(r.state.coach.beatOn).toBe(true);
    return notePlayed(r.state, r.state.confirmation!.id, 5000);
  };
  const stop = (a: ReturnType<typeof asked>, reply: ReturnType<typeof good>, now = 7000) =>
    applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply }, { now, version: a.version });

  it('stops only with every piece of evidence', () => {
    const r = stop(asked(), good(6000));
    expect(r.outcome).toEqual({ accepted: true });
    expect(r.state.coach.phase).toBe('RECOVERY');
    expect(r.state.coach.beatOn).toBe(false);
  });

  it.each([
    ['no question asked', (a: any) => ({ ...a, confirmation: null }), good(6000), 7000, 'no_confirmation_asked'],
    ['question still playing', (a: any) => ({ ...a, confirmation: { ...a.confirmation, playedAt: null } }), good(6000), 7000, 'question_not_finished'],
    ['expired', (a: any) => a, good(6000), 5000 + 12001, 'confirmation_expired'],
    ['echo of our own voice', (a: any) => a, { ...good(6000), fromCaller: false }, 7000, 'reply_not_from_caller'],
    ['reply came before the question ended', (a: any) => a, good(4999), 7000, 'reply_before_question'],
    ['unclear', (a: any) => a, { ...good(6000), verdict: 'unclear' as const }, 7000, 'verdict_not_clear_yes'],
    ['low confidence', (a: any) => a, { ...good(6000), confidence: 0.84 }, 7000, 'low_confidence'],
    ['bare yes', (a: any) => a, { ...good(6000), text: 'yes' }, 7000, 'reply_does_not_say_it'],
    ['a question', (a: any) => a, { ...good(6000), text: 'is he breathing?' }, 7000, 'reply_does_not_say_it'],
  ])('refuses: %s', (_n, mutate, reply, now, reason) => {
    const a = mutate(asked());
    const r = stop(a, reply as never, now as number);
    expect(r.outcome.accepted).toBe(false);
    expect(r.outcome.reason).toBe(reason);
    expect(r.state.coach.beatOn).toBe(true);
    expect(r.state.coach.phase).toBe('CONFIRM_BREATHING');
  });

  it('refuses a stop of the wrong kind', () => {
    const a = asked();
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: { ...good(6000), text: 'the ambulance is here' } }, { now: 7000, version: a.version });
    expect(r.outcome.reason).toBe('confirmation_kind_mismatch');
  });

  it('refuses a stop straight from CPR with no question', () => {
    const a = inCpr();
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'breathing', reply: good(1500) }, { now: 2000, version: a.version });
    expect(r.outcome.reason).toBe('wrong_phase');
    expect(r.state.coach.beatOn).toBe(true);
  });

  it('allows one retry, then points to the buttons', () => {
    let a = asked();
    let r = stop(a, { ...good(6000), verdict: 'unclear' as const });
    expect(r.outcome.pointToButtons).toBeUndefined();
    const again = applyTool(r.state, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 8000, version: r.state.version });
    expect(again.outcome.accepted).toBe(true);
    a = notePlayed(again.state, again.state.confirmation!.id, 9000);
    r = stop(a, { ...good(9500), verdict: 'unclear' as const }, 10000);
    expect(r.outcome).toMatchObject({ accepted: false, pointToButtons: true });
    const third = applyTool(r.state, { tool: 'ask_stop_confirmation', kind: 'breathing' }, { now: 11000, version: r.state.version });
    expect(third.outcome).toEqual({ accepted: false, reason: 'wrong_phase' });
  });

  it('crew arrival hands over', () => {
    const a0 = inCpr();
    const q = applyTool(a0, { tool: 'ask_stop_confirmation', kind: 'crew' }, { now: 2000, version: a0.version });
    const a = notePlayed(q.state, q.state.confirmation!.id, 5000);
    const r = applyTool(a, { tool: 'stop_cpr', kind: 'crew', reply: { ...good(6000), text: 'the ambulance is here' } }, { now: 7000, version: a.version });
    expect(r.state.coach.phase).toBe('HANDOVER');
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w packages/core -- agent.test`
Expected: the new tests FAIL (`wrong_phase` or `notePlayed` undefined).

- [ ] **Step 3: Implement `ask_stop_confirmation`, `stop_cpr` and `notePlayed` in `agent.ts` per the rules above**

- [ ] **Step 4: Run to verify they pass**

Run: `npm run test -w packages/core -- agent.test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agent.ts packages/core/test/agent.test.ts
git commit -m "Agent gate: locked stop with confirmation id, expiry, caller evidence and two checks"
```

---

### Task 3: The invariant under random tool calls

**Files:**
- Create: `packages/core/test/agent-invariant.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1 and 2.
- Produces: nothing; this is the safety proof.

- [ ] **Step 1: Write the test**

A seeded random generator (copy the `rng` helper from `packages/core/test/machine.test.ts`). 3,000 runs of 80 steps. Each step picks at random one of: any `ToolCall` (including `stop_cpr` with randomly corrupted evidence: wrong kind, `fromCaller` false, `verdict` not `clear_yes`, `confidence` in 0 to 1, `text` drawn from `['yes', 'no', 'is he breathing?', 'he is breathing normally', 'the ambulance is here', 'breathing ho rahi hai, thoda thoda', 'they are here', '']`, `at` anywhere within 20 s of now), a stale version, `noteCallerSpoke`, `notePlayed` for the open or a wrong confirmation id, or a `TIMER` event sent straight to `step()` on `state.coach`. Buttons are never pressed.

Assertion after every step: if `beatOn` was true before the step and is false after it, then the step was an accepted `stop_cpr` whose reply had `fromCaller === true`, `verdict === 'clear_yes'`, `confidence >= 0.85`, `at >= playedAt`, `now - playedAt <= 12000`, and `matchIntent(text, lang)` gave `BREATHING` (kind `breathing`) or `AMBULANCE`/`ARRIVED` (kind `crew`). Also assert the ledger grew by exactly one entry for every `applyTool` call, and that a refused call never changes `coach`.

Test name: `'holds for 3000 random tool-call sequences'`.

- [ ] **Step 2: Run it**

Run: `npm run test -w packages/core -- agent-invariant`
Expected: PASS. If it fails, the failure is a real hole in Task 2: fix `agent.ts`, not the test.

- [ ] **Step 3: Prove the test bites**

Temporarily remove check 6 (`reply_not_from_caller`) from `stop_cpr`, run the test, confirm it FAILS, restore the check, confirm it PASSES. Record both results in the PR body.

- [ ] **Step 4: Commit**

```bash
git add packages/core/test/agent-invariant.test.ts
git commit -m "Agent gate: randomised invariant over tool-call sequences"
```

---

### Task 4: Guarding what the voice says

**Files:**
- Create: `packages/core/src/voiceguard.ts`
- Modify: `packages/core/src/index.ts` (add `export * from './voiceguard.js';`)
- Test: `packages/core/test/voiceguard.test.ts`

**Interfaces:**
- Consumes: `Lang` from `./types.js`; `Phase` from `./machine.js`.
- Produces:

```ts
export interface SpeechVerdict { ok: boolean; /** The phrase that tripped it, for the ledger. */ hit?: string }

/**
 * Checks what the voice model said. While compressions run (phase CPR, CONFIRM_BREATHING or
 * CONFIRM_AMBULANCE) it must not tell the caller to stop, rest, pause or move the patient.
 * In any other phase everything is ok.
 */
export function guardSpeech(text: string, lang: Lang, phase: Phase): SpeechVerdict;
```

Flag (English): `stop`, `you can stop`, `stop pushing`, `stop now`, `take a break`, `rest`, `pause`, `let go`, `hands off`, `turn (him|her|them) on (his|her|their) side`, `recovery position`, `roll (him|her|them)`. Flag (Hindi, native and romanised): `ruk jao`, `ruk jaiye`, `rukiye`, `band karo`, `band kijiye`, `dabana band`, `aaram karo`, `करवट`, `रुक जाइए`, `रुकिए`, `बंद कीजिए`, `दबाना बंद`, `आराम`. Never flag when the stop word is negated in the same clause: `don't stop`, `do not stop`, `never stop`, `without stopping`, `keep going, don't rest`, `mat rukiye`, `rukna mat`, `band mat karo`, `मत रुकिए`, `रुकना मत`, `बंद मत`. For the other six languages return `{ ok: true }` for now and leave a comment naming the follow-up (those lines come from hand-written `lines.ts` on that path).

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { guardSpeech } from '../src/index.js';

describe('guardSpeech', () => {
  it.each([
    ['You can stop now.', 'en'], ['Okay, stop pushing.', 'en'], ['Take a break for a moment.', 'en'],
    ['Turn him on his side.', 'en'], ['Put her in the recovery position.', 'en'], ['Rest your arms.', 'en'],
    ['Ab ruk jaiye.', 'hi'], ['दबाना बंद कीजिए।', 'hi'], ['उन्हें करवट पर लिटाइए।', 'hi'], ['Thoda aaram karo.', 'hi'],
  ] as const)('flags during CPR: %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR').ok).toBe(false);
    expect(guardSpeech(text, lang, 'CONFIRM_BREATHING').ok).toBe(false);
  });

  it.each([
    ["Keep pushing. Don't stop.", 'en'], ['Do not stop until I say.', 'en'], ['Never stop pushing.', 'en'],
    ['Keep going without stopping.', 'en'], ['You are doing well. Push hard.', 'en'], ['One, two, three, four.', 'en'],
    ['Are they breathing normally now?', 'en'], ['मत रुकिए, दबाते रहिए।', 'hi'], ['Rukna mat, dabate rahiye.', 'hi'], ['Band mat karo.', 'hi'],
  ] as const)('allows during CPR: %s', (text, lang) => {
    expect(guardSpeech(text, lang, 'CPR')).toEqual({ ok: true });
  });

  it('allows anything outside compressions', () => {
    expect(guardSpeech('Stop pushing. Turn them on their side.', 'en', 'RECOVERY')).toEqual({ ok: true });
    expect(guardSpeech('You can stop now.', 'en', 'HANDOVER')).toEqual({ ok: true });
  });

  it('reports the phrase that tripped it', () => {
    expect(guardSpeech('Okay you can stop now', 'en', 'CPR').hit).toMatch(/stop/);
  });

  it('is ok for languages it does not cover yet', () => {
    expect(guardSpeech('நிறுத்துங்கள்', 'ta', 'CPR')).toEqual({ ok: true });
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w packages/core -- voiceguard`
Expected: FAIL, `guardSpeech` is not exported.

- [ ] **Step 3: Implement `guardSpeech` in `packages/core/src/voiceguard.ts` and export it**

Split the text into clauses on `. , ; ! ? ।` and check each clause: a clause is a hit when it contains a flagged phrase and no negation word from the allow list.

- [ ] **Step 4: Run to verify they pass**

Run: `npm run test -w packages/core -- voiceguard`
Expected: PASS.

- [ ] **Step 5: Full checks and commit**

Run: `npm test && npm run typecheck && npm run build`
Expected: all pass; core test count has grown; "holds for 3000 random event sequences" still passes.

```bash
git add packages/core/src/voiceguard.ts packages/core/src/index.ts packages/core/test/voiceguard.test.ts
git commit -m "Voice guard: flag stop, rest and move-the-patient speech during compressions"
```

---

## After this plan

Open one PR into `agent-coach` titled "Agent gate (core)". In the body: what each task added, the test counts, the result of Task 3 Step 3, and that nothing in `machine.ts` or `intents.ts` changed.
