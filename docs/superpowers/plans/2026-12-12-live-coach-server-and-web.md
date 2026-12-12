# Live Coach (server and web) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person opens `/coach2` on a phone, taps Start, and is coached through hands-only CPR by a GPT-Live voice agent whose every action passes the agent gate, with a presenter's "leash" page showing each action and refusal live.

**Architecture:** The browser talks to OpenAI by WebRTC, but only through an SDP exchange on Naadi's server, which holds the key, chooses the session configuration and attaches a sideband WebSocket to the same session. The server owns the case file: it turns Live events into gate calls (`packages/core/src/agent.ts`), runs the machine's timers, calls the Decisions API, checks the voice with `guardSpeech`, and pushes a small event stream to the browser. The browser plays the Live audio, the spoken count and fixed-line clips, shows the screens, and can mute the Live voice instantly.

**Tech Stack:** TypeScript; Fastify 5 (existing `apps/server`); React 19 + Vite (existing `apps/web`); `ws` for the sideband (already a transitive dependency of `@fastify/websocket`; add it as a direct dependency of `apps/server` only if it is not importable); Vitest. No other new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md`. **Verified API shapes:** `docs/superpowers/specs/2026-12-12-openai-live-api-notes.md` and `scripts/spike/` (read sections 2, 3, 5, 6, 7 and 9 before writing code; the JSON-lines files in `scripts/spike/out/` are your test fixtures).

This is plan 2 of 4. Plan 1 (the gate) is merged. Plans 3 (phone line and SMS) and 4 (other languages) follow.

## Global Constraints

- Branch from `origin/agent-coach`; PR into `agent-coach`, never `main`. Two workers run in parallel: **Part S** touches only `apps/server/**`, `README.md` (env table) and `.env.example`; **Part W** touches only `apps/web/**` and `docs/designs/**`. Neither edits `packages/core`.
- The gate is the only way to change the machine. Never call `step()` directly. Every `now` and every utterance time passed to the gate comes from the server's `Date.now()`.
- The server builds stop evidence itself (text, time, `fromCaller`, verdict, confidence, seq). It never forwards evidence from the model's tool arguments.
- The OpenAI key (`OPENAI_API_KEY`) stays on the server. It never appears in a response, a log line, an error message or a test snapshot. Never read or print `.env`; tests use a fake OpenAI.
- English and Hindi only in this plan (`lang` `en` or `hi`). Other languages show today's coach.
- Fixed lines are played by the browser as clips from the existing endpoint `GET /api/voice/:lang/:id`, not spoken by the Live voice, when `AGENT_FIXED_LINES=clip` (the default). With `AGENT_FIXED_LINES=live` the server sends them to the Live voice with the "Read the following exactly" instruction. Fixed lines: `POSITION`, `START`, `CONFIRM_BREATHING`, `CONFIRM_AMBULANCE`, `KEEP_GOING`, `RECOVERY`, `RESTART`, `HANDOVER`, `ALERT_PRACTICE`. Do not press "Prepare voices" or set `VOICE_WARM`.
- Reasoning model: env `AGENT_BRAIN_MODEL`, default `gpt-6.3-astra`, used as the Responses delegation backend. Decisions model: `gpt-6-luna`.
- Constants: `UTTERANCE_GAP_MS = 700` (silence that ends a caller utterance), `TRANSCRIPT_LAG_MS = 900` (subtract from a delta's arrival time to estimate when it was spoken), `GUARD_MUTE_MS = 2500`, `AGENT_TIMEOUT_MS = 2500`.
- Commit identity is preset. No `Co-Authored-By`, no "Generated with". Before finishing: `npm test`, `npm run typecheck`, `npm run build`.

## The contract between server and browser (both parts implement exactly this)

HTTP, all under an incident created by the existing `POST /api/incidents` (`mode: 'practice'`), authorised by the existing `x-incident-token` header:

| Call | Body | Reply |
|---|---|---|
| `POST /api/agent/:id/session` | `{ sdp: string, lang: 'en' \| 'hi' }` | `201 { sdp: string }` (the answer). `409` if a session is already live for the incident. `503 { reason: 'agent_unavailable' }` if OpenAI refuses or no key is set |
| `GET /api/agent/:id/stream` | (SSE, same auth as the incident's existing watch stream) | events below |
| `POST /api/agent/:id/played` | `{ confirmationId: number }` | `204` |
| `POST /api/agent/:id/clip-ended` | `{ line: LineId }` | `204` |
| `POST /api/agent/:id/button` | `{ action: 'breathing' \| 'crew' \| 'not_breathing' \| 'ready' \| 'resume' \| 'reset' }` | `204` |
| `GET /api/leash/:token` | (SSE; `token` is the incident's existing report token) | `ledger` events only, replayed from the start |

SSE events on `/api/agent/:id/stream` (JSON in `data`, event name in `event`):

```ts
type AgentStreamEvent =
  | { event: 'state'; data: { phase: Phase; step: 'start' | 'shout' | 'breathing' | 'hands' | 'push' | 'recovery' | 'handover'; counting: boolean; version: number; cprMs: number } }
  | { event: 'play'; data: { line: LineId; lang: Lang; confirmationId?: number } }      // browser plays the clip; reports clip-ended, and played when confirmationId is set
  | { event: 'mute'; data: { ms: number } }                                              // mute the Live voice now for ms
  | { event: 'listening'; data: { status: 'on' | 'off' | 'agent_down' } }
  | { event: 'floor'; data: { holder: 'call' | 'web' } }                                  // phone line: who holds the floor. A page opened from a call link keeps the Live voice muted until holder is 'web'
  | { event: 'ledger'; data: LedgerEntry & { summary: string } }
  | { event: 'ended'; data: { reason: string } };
```

`step` is derived from `phase`: IDLE/LISTEN `start`; ASK_RESPONSIVE/CONSCIOUS `shout`; ASK_BREATHING `breathing`; POSITION `hands`; CPR/CONFIRM_* `push`; RECOVERY `recovery`; HANDOVER `handover`. `counting` is true exactly when the machine's `beatOn` is true.

Every stream connection begins with the current `state`, then `listening`, then `floor` (once a Live session is attached), then `mute` while a screen is waiting to take the floor from a phone call, so a late subscriber learns the same things as an early one. A page opened from a call link starts with the Live voice muted and unmutes it only on `floor` with holder `web`; it subscribes to the stream before it applies the SDP answer.

---

# Part S: server agent service (worker S)

Files (all new unless marked): `apps/server/src/agent/openai.ts` (HTTP and WebSocket calls to OpenAI behind an interface so tests inject a fake), `agent/prompts.ts` (Live instructions, backend instructions with the rule sheet, tool declarations, Decisions questions), `agent/utterances.ts` (grouping transcript deltas into caller utterances), `agent/session.ts` (one `AgentSession` per incident: state, timers, event handling), `agent/routes.ts` (the HTTP and SSE routes above), modify `apps/server/src/app.ts` (register routes; add `agent?: AgentDeps` to `AppDeps`), modify `config.ts` (`openaiKey`, `agentBrainModel`, `agentFixedLines`), tests under `apps/server/test/agent-*.test.ts`.

### Task S1: OpenAI client behind an interface

**Produces:**
```ts
export interface LiveSideband { send(ev: object): void; close(): void; onEvent(cb: (ev: any) => void): void; onClose(cb: () => void): void }
export interface OpenAIClient {
  createWebrtcSession(session: object, sdp: string): Promise<{ id: string; sdp: string }>;   // POST /v1/live/sessions, see notes section 6
  attach(sessionId: string): LiveSideband;                                                  // wss://api.openai.com/v1/live/sessions/{id}/attach
  decide(input: Array<{ role: 'assistant' | 'user'; content: string }>, questions: object[]): Promise<Array<{ name: string; choice: string; confidence: number }>>; // POST /v1/decisions
}
export function realOpenAI(key: string): OpenAIClient;
export function fakeOpenAI(): OpenAIClient & { sideband: { emit(ev: object): void; sent: object[] }; decisions: Array<{ name: string; choice: string; confidence: number }> };
```
- [ ] Tests first (`agent-openai.test.ts`) against a local HTTP server: `createWebrtcSession` posts `{ session, transport: { type: 'webrtc', sdp } }` with a Bearer header and returns `{ id, sdp }`; a non-2xx throws an error whose message contains neither the key nor the response body; `decide` maps the response shape in notes section 1 to the array above; the sideband deduplicates replayed events by `event_id`.
- [ ] Implement. No logging of headers or bodies.
- [ ] Commit: "Agent service: OpenAI client for Live sessions, sideband and Decisions".

### Task S2: prompts, tools and Decisions questions

**Produces:** `buildSessionConfig(lang: 'en' | 'hi', model: string): object` returning the `session` object for `createWebrtcSession`: `model: 'gpt-live-1.1'`, Live `instructions` (calm emergency coach; at most two short sentences; speak `lang`; never tell the caller to stop pushing, rest or move the patient; ask the backend to act; do not ask the stop questions yourself, the app plays them), `delegation: { type: 'responses', responses: { model, instructions: <rule sheet from the design doc, verbatim list>, tools: [...] , tool_choice: 'auto', parallel_tool_calls: false } }`, and `triggers` with one Decisions question `reply` (choices `clear_yes`, `clear_no`, `unclear`) on `session.input_transcript.delta`. Tool declarations, exactly these names and parameters: `record { fact: string }`, `report_responsive { answer: 'yes'|'no'|'unsure' }`, `report_breathing { answer: 'normal'|'not_normal'|'unsure' }`, `start_compressions {}`, `ask_stop_confirmation { kind: 'breathing'|'crew' }`, `stop_cpr { kind: 'breathing'|'crew' }`, `restart_cpr {}`. Note `stop_cpr` takes no evidence from the model.
- [ ] Tests: the config validates against the shapes in the spike notes (no `model` inside a trigger's `decisions`; tools have `additionalProperties: false`); the backend instructions contain each rule-sheet line; `stop_cpr` has no evidence parameters.
- [ ] Commit: "Agent service: session config, rule sheet and tool declarations".

### Task S3: caller utterances

**Produces:**
```ts
export class Utterances {
  constructor(gapMs?: number, lagMs?: number);
  /** Feed one input transcript delta as it arrives; returns a finished utterance when a gap closed the previous one. */
  push(delta: string, arrivedAt: number): Utterance | null;
  /** Call on a timer: returns the open utterance if it has been quiet for gapMs. */
  flush(now: number): Utterance | null;
}
export interface Utterance { text: string; at: number /* server ms when speech began: first arrival minus lagMs */; endedAt: number }
export function isEcho(u: Utterance, recentCoachText: string[], countWords: string[]): boolean;
```
`isEcho` is true when, after lower-casing and stripping punctuation, the utterance is contained in (or contains at least 80% of the words of) any coach line spoken or played in the last 8 seconds, or consists only of count words ("one", "two", "three", "four", "एक", "दो", "तीन", "चार", digits).
- [ ] Tests: deltas 100 ms apart join; a 700 ms gap splits; `at` is first arrival minus 900; echo cases (the CONFIRM_BREATHING line read back, "one two three four", a partial overlap) and non-echo cases ("yes he is breathing normally" right after the question).
- [ ] Commit: "Agent service: group transcript deltas into caller utterances, detect echo".

### Task S4: the session (the heart)

**Produces:** `class AgentSession` constructed with `{ incidentId, lang, openai: OpenAIClient, store, emit: (ev: AgentStreamEvent) => void, now: () => number, timers: { set, clear }, fixedLines: 'clip' | 'live' }`, with methods `start(sdp): Promise<string>`, `onButton(action)`, `onPlayed(confirmationId)`, `onClipEnded(line)`, `close()`.

Behaviour, each bullet with a test in `agent-session.test.ts` driven by `fakeOpenAI()` and fake timers (replay the spike's JSON-lines where useful):
- [ ] On `start`: create the incident's `AgentState` (`initialAgentState` after an `applyCoachEvent` START with origin `user`, mode practice, the chosen lang), create the Live session, attach the sideband, emit `state` and `listening on`.
- [ ] Effects from the gate are executed by the session: `say`/`ask` for a fixed line emit `play` (clip mode) or send `session.instructions.append` with the read-exactly wrapper (live mode); `say`/`ask` for any other line send `session.thinking.append` telling the voice what to convey; `timer`/`clearTimer` use the injected timers and fire `applyCoachEvent(..., {type:'TIMER', id, now}, 'timer')`; `beat` changes `counting` in the next `state`; `record` and `handover` go to the existing incident store as today's client events do.
- [ ] A backend tool call (`response.event` containing `response.output_item.done` with a `function_call`, notes section 3) becomes an `applyTool` call with `ctx = { now: now(), version: <the version when the caller's latest utterance was recorded> }`. The outcome is returned as `function_call_output` (`{"ok":true}` or `{"ok":false,"reason":"..."}` plus `"use_buttons":true` when `pointToButtons`) followed by `response.create`. Every outcome is emitted as a `ledger` event with a plain-English `summary` ("stop refused: reply unclear").
- [ ] `stop_cpr` from the model: the session builds `ReplyEvidence` from the latest caller utterance (`text`, `at`, `seq` from `noteCallerSpoke`), `fromCaller: !isEcho(...)`, and `verdict`/`confidence` from the newest Decisions `reply` answer for that utterance (await `openai.decide` with the confirming question as the assistant turn if no trigger answer has arrived). Arguments from the model other than `kind` are ignored.
- [ ] Every finished caller utterance calls `noteCallerSpoke(state, utterance.at)` before anything else uses it.
- [ ] `ask_stop_confirmation` accepted: in clip mode the `play` event carries `confirmationId`; `onPlayed(id)` calls `notePlayed(state, id, now())`. In live mode `notePlayed` is called 2.5 s after the last output transcript delta of the read-exactly line.
- [ ] Voice guard: output transcript deltas are accumulated per sentence; when `guardSpeech(sentence, lang, phaseWhenGenerated).ok` is false the session emits `mute { ms: 2500 }`, emits `play { line: 'KEEP_GOING' }`, sends `session.instructions.append` "Stop speaking immediately and say nothing more until the caller speaks.", and writes a ledger entry with tool `voice_guard`.
- [ ] Buttons: `breathing` and `crew` send `INTENT BREATHING`/`AMBULANCE` with source `button` through `applyCoachEvent(..., 'user')` (twice is not needed: the machine's own rules decide); `not_breathing`, `ready`, `resume`, `reset` map to `INTENT NOT_BREATHING` (button), `READY`, `RESUME`, `RESET`.
- [ ] Agent down: if the sideband closes unexpectedly, or a caller utterance gets no tool call and no output transcript within 2500 ms, emit `listening agent_down` and route that utterance through `matchIntent` + `applyFallbackIntent`. The count is unaffected. A test proves compressions continue and a spoken "the ambulance is here" twice still hands over through the fallback.
- [ ] The whole session never throws on malformed Live events (unknown types are ignored; a test feeds garbage).
- [ ] Commit per group of bullets; final commit "Agent service: session orchestration through the gate".

### Task S5: routes, config, docs

- [ ] `routes.ts` implements the contract table. Rate limits: reuse `limits.create` for `/session` and `limits.events` for the others. One live session per incident. SSE streams send a comment line every 15 s.
- [ ] `config.ts`: `openaiKey: env.OPENAI_API_KEY ?? null`, `agentBrainModel`, `agentFixedLines`. `/api/config` gains `agent: boolean` (true when a key is set); nothing else about the key.
- [ ] Tests (`agent-routes.test.ts`, with `fakeOpenAI`): the full happy path over HTTP (create incident, post SDP, receive `state`, feed a caller utterance on the fake sideband, model calls `start_compressions`, stream shows `push` and `counting: true`, ledger entry appears on `/api/leash/:token`); auth failures; `503` with no key; the key never appears in any response body or header.
- [ ] README env table and `.env.example`: add `OPENAI_API_KEY`, `AGENT_BRAIN_MODEL`, `AGENT_FIXED_LINES` (names and one-line purpose, no values), plus the six `RATE_*` names from PR #12 if `.env.example` lacks them.
- [ ] `npm test && npm run typecheck && npm run build`. One PR into `agent-coach`, "Closes #<issue>".

---

# Part W: web live coach and leash page (worker W)

Builds on the `/coach2` preview (`apps/web/src/screens/coach2/`, merged from PR #27). Files: new `apps/web/src/lib/agent-client.ts` (WebRTC join, SSE, HTTP calls, behind an interface so tests inject fakes), new `apps/web/src/lib/coach2-audio.ts` (count clips and fixed-line clips through the existing `AudioEngine` where possible, Live voice element mute), modify `Coach2.tsx` (live mode when `/api/config` says `agent: true` and lang is en or hi; keep the scripted preview behind `?preview=1`), new `apps/web/src/screens/Leash.tsx` at `/leash/:token`, tests under `apps/web/src/lib/__tests__/agent-*.test.ts`.

### Task W1: agent client
**Produces:** `connectAgent({ incidentId, token, lang, onEvent, audioEl, getUserMedia, RTCPeerConnection, fetch, EventSource }): Promise<AgentConnection>` with `AgentConnection { played(id), clipEnded(line), button(action), muteVoice(ms), close() }`. Follows the browser pseudocode in `scripts/spike/webrtc-notes.md` exactly (data channel `oai-events` created before the offer; wait for ICE gathering with a 10 s timeout; POST `{ sdp, lang }` to `/api/agent/:id/session`; apply the answer). `muteVoice(ms)` sets `audioEl.muted = true` and restores it after `ms`. On an SSE `mute` event it calls `muteVoice`.
- [ ] Tests with fake `RTCPeerConnection`, `EventSource` and `fetch`: the order of calls; a `503` resolves to a rejected promise with reason `agent_unavailable`; `mute` mutes at once and unmutes after the time; `close` stops tracks and closes both channels.

### Task W2: sound
- [ ] The spoken count: four clips per language ("one".."four" for en; "एक", "दो", "तीन", "चार" for hi). There are no such clips today and voices must not be generated here: use the browser's `speechSynthesis` to speak the count words in the chosen language as the first version, scheduled by the existing `coach2-count.ts` timing (110 per minute, 20 s on, 10 s off), lowered to 40% volume while a fixed-line clip or the Live voice is audible. If `speechSynthesis` has no voice for the language, show the visual count only. Put the scheduling in a pure function with tests (which beat speaks which word; nothing during rests; nothing when `counting` is false).
- [ ] Fixed-line clips: on a `play` event, fetch `/api/voice/:lang/:line` (existing endpoint and cache) and play it; when it ends call `clipEnded(line)` and, if the event carried `confirmationId`, `played(confirmationId)`. If the fetch fails, speak the line's text from `LINES` with `speechSynthesis` and report the same way. Mute the Live voice element while a clip plays.
- [ ] The existing tap-to-resume logic (`apps/web/src/lib/audio-resume.ts`) covers the Live `<audio>` element too: a rejected `audioEl.play()` shows the same prompt.

### Task W3: the screens go live
- [ ] Start button: creates a practice incident (existing API), then `connectAgent`. While connecting, the Start screen shows one calm line ("Connecting…" label, 8 languages already exist or are added to `coach2-labels.ts`).
- [ ] `state` events drive the screen: `step` selects the screen; `counting` runs the count display and sound; `cprMs` shows the small elapsed time.
- [ ] The two stop buttons call `button('breathing')` and `button('crew')`; the hands screen has "My hands are ready" calling `button('ready')`; recovery has "They stopped breathing" calling `button('not_breathing')`; handover has "Start CPR again" calling `button('resume')`.
- [ ] `listening` events: `off` shows "I can't hear you. Use the buttons."; `agent_down` shows nothing alarming, only keeps the buttons prominent.
- [ ] If `connectAgent` rejects, or the language is not en/hi, navigate to today's coach (`/coach?mode=practice&lang=...`) so nobody is left with nothing.
- [ ] Tests (node env, fakes): a `state` sequence maps to the right screen ids; buttons call the right actions; a rejected connection falls back.

### Task W4: the leash page
- [ ] `/leash/:token` subscribes to `GET /api/leash/:token` and lists ledger entries newest first: time, the `summary`, and a green "accepted" or red "refused" tag with the reason in words. At the top: the current step, "compressions running" or "stopped", and counts of accepted and refused actions. Plain, large type for a laptop on a stage. No controls.
- [ ] The handover screen of `/coach2` shows a small "leash" link with the token for the presenter (practice sessions only).
- [ ] Tests: entries render in order; refused entries show the reason text from a small map covering every `RefusalReason` in `packages/core/src/agent.ts`.

### Task W5: check on a real page
- [ ] `npm test && npm run typecheck && npm run build`. Start the built server locally with no OpenAI key and confirm in Chromium (playwright-core, executable `~/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`) that `/coach2` falls back to today's coach and `/coach2?preview=1` still shows the scripted preview. Screenshots of the leash page (with a fixture stream) into `docs/designs/coach2/`. One PR into `agent-coach`, "Closes #<issue>". State plainly that no real OpenAI session and no real phone were used.

## Review Focus

1. **A model that sends stop evidence in its arguments.** Expected: ignored; evidence is built by the server (Task S4).
2. **Echo of the confirming clip heard as the reply.** Expected: `fromCaller` false, stop refused (S3, S4).
3. **The Live voice says "you can stop" during compressions.** Expected: mute within one event, KEEP_GOING plays, ledger entry (S4, W1).
4. **OpenAI is down or slow at the first tap.** Expected: the person lands on today's coach within a few seconds, never a blank screen (S5 `503`, W3).
5. **The SSE stream drops on a phone that locks its screen.** Expected: `EventSource` reconnects and the server replays the current `state` as the first event of every connection (S5, W1): add this test to both parts.
