# Phone Line (call bridge, operator, SMS, handover) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone calls +91 80 6427 2304; an AI operator answers, starts coaching CPR on the call at once, texts a link, and when the link's Start is tapped the web coach takes over the same incident mid-push and the call ends.

**Architecture:** Vobiz answers the call by asking Naadi's server for instructions (the Answer URL) and then streams the call audio both ways over a WebSocket to Naadi's server. The server relays that audio to a GPT-Live session over its own WebSocket, so every sound the caller hears passes through Naadi and can be dropped. The call uses the same per-incident agent state, gate, ledger, voice guard and fallback as the web coach (plan 2); only the transport differs. Handover is one server-side change of who "holds the floor" for the incident.

**Tech Stack:** TypeScript, Fastify 5 with `@fastify/websocket` (already used for `/api/stt`), the plan 2 agent service in `apps/server/src/agent/`, Twilio's REST API over `fetch` (no SDK), Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md` (sections "The flow", "Two agents, one case file", "When things fail"). API facts: `docs/superpowers/specs/2026-12-12-openai-live-api-notes.md` (section 2 for the Live WebSocket; it lists `audio/pcmu` 8 kHz as a supported format, from the docs).

This is plan 3 of 4. It starts after plan 2's Part S (PR #33) is merged, because it changes `apps/server/src/agent/session.ts`.

## Global Constraints

- Branch from `origin/agent-coach`; PR into `agent-coach`, never `main`. Touches `apps/server/**`, the README env table, and one small change in `apps/web/src/screens/coach2/` (Task 6). Never edits `packages/core`.
- Everything in plan 2's Global Constraints still holds: the gate is the only way to change the machine; server clock; server-built stop evidence; keys never in responses, logs or tests; fakes only in tests, no real calls to Vobiz, OpenAI or Twilio.
- **First step before any code (Task 0): read Vobiz's own documentation** and write down the exact shapes this plan leaves open. Pages: https://www.vobiz.ai/docs/xml/stream , https://www.vobiz.ai/docs/xml/stream/initiate.md , https://vobiz.ai/docs/xml/stream/audio-formats , the Answer URL / Voice Application pages, the hangup-call API, and how Vobiz signs webhooks. Record them in `docs/superpowers/specs/2026-12-12-vobiz-notes.md`, each marked "from docs". Where the docs and this plan disagree, the docs win and the PR says so.
- Call audio is G.711 mu-law, 8 kHz, both directions. The Live session for a call is opened over WebSocket with `audio.format` `{ type: 'audio/pcmu', rate: 8000 }`. If the Live API rejects that at `session.start`, fall back to PCM16 24 kHz with a small tested resampler and mu-law codec in `apps/server/src/call/g711.ts`; say which was used.
- The operator never says "108" and never says "demo". Opening line: "Emergency line. Tell me what happened." (Hindi: "इमरजेंसी लाइन। बताइए क्या हुआ?")
- On a call the Live voice speaks everything, including the fixed lines (read-exactly mode), and counts in its own voice. `notePlayed` for a confirming question is called when the server sees the Live output audio go quiet for 600 ms after that line started (the server can see the frames).
- Privacy: the caller's phone number is stored on the incident only to send the SMS, is never written to the ledger, the leash stream, the public report or any log line, and is deleted with the incident (24 hours by default).
- Env names (values never in the repo): `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_FROM`, `CALL_LINK_TIMEOUT_MS` (default 40000), `CALL_MAX_MINUTES` (default 20). `PUBLIC_URL` (existing) is used to build the link and the stream address.
- Limits: one call per caller number at a time; at most 5 calls per caller number per hour; plan 2's `AGENT_MAX_SESSIONS` counts calls too; one SMS plus one resend per call.
- Commit identity is preset. No `Co-Authored-By`, no "Generated with". Before finishing: `npm test`, `npm run typecheck`, `npm run build`.

## File Structure

- `apps/server/src/call/vobiz.ts`: Answer XML, webhook verification, stream message codec (parse inbound events, build outbound play and clear messages), hang-up API call. Behind an interface with a fake.
- `apps/server/src/call/twilio.ts`: `sendSms(to, body)` over `fetch`, behind an interface with a fake.
- `apps/server/src/call/g711.ts`: mu-law encode/decode and frame loudness (peak) for 8 kHz mu-law; resampler only if needed.
- `apps/server/src/call/bridge.ts`: one `CallBridge` per call: Vobiz socket on one side, Live WebSocket on the other, drop-able output.
- `apps/server/src/call/routes.ts`: `/api/call/answer`, `/api/call/hangup`, `/api/call/stream`.
- Modify `apps/server/src/agent/session.ts`: split transport from session so one incident's `AgentSession` can be driven by a call transport, then by the web transport, with a single floor holder.
- Modify `apps/server/src/agent/prompts.ts`: operator instructions and the operator-only tool `send_link`.
- Modify `apps/web/src/screens/coach2/`: open from a link that carries an existing incident.
- Tests: `apps/server/test/call-*.test.ts`.

---

### Task 0: Vobiz facts
- [ ] Write `docs/superpowers/specs/2026-12-12-vobiz-notes.md` answering, from Vobiz's docs: the Answer URL request (method, fields such as From, To, CallUUID) and the exact XML to return a bidirectional mu-law 8 kHz stream that keeps the call alive; the inbound stream messages (start, media with base64 payload and its framing, stop, DTMF if any); the outbound message to play audio and the message to clear queued audio; how to end the call from the server (REST endpoint and auth); how to verify a webhook came from Vobiz; frame size and pacing expectations.
- [ ] Commit: "Phone line: Vobiz stream notes from the docs".

### Task 1: Vobiz and Twilio clients
**Produces:**
```ts
export interface VobizClient {
  answerXml(streamUrl: string): string;
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string, url: string): boolean;
  parse(msg: string): { type: 'start'; callId: string; from: string } | { type: 'media'; payload: Buffer } | { type: 'stop' } | { type: 'other' };
  play(payload: Buffer): string;      // the JSON text to send on the stream
  clear(): string;
  hangup(callId: string): Promise<void>;
}
export interface SmsClient { send(to: string, body: string): Promise<{ ok: boolean }> }
```
- [ ] Tests first: XML matches the docs' example byte for byte apart from the URL; `parse` handles each message type from the notes and never throws on garbage; `verifyWebhook` accepts a correct signature and rejects a wrong one (if Vobiz has no signing, the Answer URL is protected by a random path secret from env `CALL_WEBHOOK_SECRET` and this function checks that instead; say which); `SmsClient.send` posts form-encoded `To`, `From`, `Body` to `https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json` with basic auth from the API key SID and secret, returns `{ ok: false }` on any non-2xx, and an error never contains credentials or the phone number.
- [ ] Implement, with `fakeVobiz()` and `fakeSms()` exported for other tests. Commit.

### Task 2: one incident, one agent state, swappable transport
Refactor `AgentSession` so the per-incident state (AgentState, timers, ledger, utterances, guard) lives in an `IncidentAgent` and audio/voice I/O lives behind:
```ts
export interface AgentTransport {
  kind: 'call' | 'web';
  /** Speak a fixed line: web plays a clip, call sends read-exactly to Live. Resolves when it was heard to the end, rejects if it was not. */
  sayFixed(line: LineId, lang: Lang): Promise<void>;
  hint(text: string): void;                 // thinking.append
  mute(ms: number): void;                   // web: SSE mute; call: drop Live frames and clear Vobiz's queue
  instruct(text: string): void;             // instructions.append
  close(reason: string): Promise<void>;
}
```
`IncidentAgent.setFloor(transport)` makes that transport the only one whose caller audio, tool calls and speech count; events from a transport that does not hold the floor are ignored and ledgered as `not_floor_holder`.
- [ ] Tests first: all of plan 2's session tests still pass through the web transport unchanged in behaviour; two transports on one incident: only the floor holder's tool calls reach the gate; after `setFloor(web)` the machine phase, CPR elapsed time, ledger and confirmation state are exactly what they were (compressions keep running, `counting` stays true); a confirmation open at handover is cleared (the new transport must ask again).
- [ ] Commit: "Agent service: per-incident agent with swappable transport and a single floor holder".

### Task 3: the call bridge
`CallBridge` connects a Vobiz stream socket to a Live WebSocket session (`session.start` with operator config and the audio format above).
- [ ] Inbound: each Vobiz media frame is forwarded as `session.input_audio.append`. Outbound: each Live `session.output_audio.delta` is forwarded to Vobiz with `play` unless muted; while muted, frames are dropped and one `clear` is sent at the start of the mute.
- [ ] Speaking detection from Live output frames (peak above a threshold): exposes `spokeUntil` so `sayFixed` resolves 600 ms after the line's audio went quiet, and rejects if no audio started within 4 s.
- [ ] Echo: an utterance whose transcript `isEcho` (plan 2) is not evidence, as on the web.
- [ ] Vobiz `stop` or socket close ends the Live session and, if the call held the floor and compressions were running, leaves the incident state intact for a web join. Live socket close while the call is up: the operator falls back to the keyword path using Live's absence, speaking through... nothing is available, so the bridge plays nothing and the call stays connected for 20 s while trying to reconnect Live once; if that fails it hangs up after logging `agent_lost_on_call` in the ledger. (A call with no voice is worse than a dropped call the caller will redial.)
- [ ] `CALL_MAX_MINUTES` cap, and the per-number limits.
- [ ] Tests with `fakeVobiz` and `fakeOpenAI`: audio relays both ways; mute drops frames and clears; `sayFixed` timing; each failure path above; no exception on malformed frames.
- [ ] Commit: "Phone line: call bridge between Vobiz and GPT-Live".

### Task 4: the operator
- [ ] `prompts.ts`: `buildOperatorConfig(lang)`: Live instructions (emergency call-taker; opening line exactly as in Global Constraints; speak the caller's language, English or Hindi; work out what happened in at most two questions; if it is not a collapse say to call 108 and end; if someone has collapsed, at once ask whether someone has called 108 and record the answer, then check breathing and get hands on the chest and pushing, counting "one, two, three, four" aloud in bursts; tell them a text message with a link has been sent and to tap it and press the big Start button when they can; never tell them to stop pushing). Backend tools: everything from plan 2 plus `send_link {}` and `end_call { reason: 'not_emergency' | 'other_emergency' }`.
- [ ] `send_link`: allowed once plus one resend per call; builds `${PUBLIC_URL}/coach2?i=<incidentId>&t=<incidentToken>&lang=<lang>`; SMS body is one line in the caller's language: "Naadi CPR coach: tap, then press Start. <link>" (Hindi: "Naadi CPR सहायक: लिंक खोलें, फिर Start दबाएँ। <link>"); the outcome (sent or failed) goes back to the model and into the ledger without the phone number. If the SMS fails the tool result says so and the instructions tell the operator to keep coaching by voice.
- [ ] `end_call`: only before compressions have started; speaks the closing line and hangs up.
- [ ] Link timer: `CALL_LINK_TIMEOUT_MS` after `send_link` with no web join, the operator is hinted once to mention the message again; nothing else changes (the call is already coaching).
- [ ] Tests: tool permissions (web transport cannot call `send_link`; second resend refused; `end_call` refused during compressions); SMS text and link shape; phone number absent from ledger, stream and logs (grep the captured output in the test).
- [ ] Commit: "Phone line: operator instructions, send_link and end_call".

### Task 5: routes
- [ ] `POST /api/call/answer`: verify the webhook; create a practice incident; store caller number on it (private field); return the Answer XML with stream URL `wss://<PUBLIC_URL host>/api/call/stream?c=<incidentId>&k=<one-time key>`. Refuse (XML that hangs up, per the docs) when limits are exceeded or no OpenAI key is configured.
- [ ] `GET /api/call/stream` (WebSocket): check the one-time key; build the `CallBridge`; `IncidentAgent.setFloor(call)`.
- [ ] `POST /api/call/hangup`: verify; end the bridge.
- [ ] Handover: when the web side posts `/api/agent/:id/session` for an incident whose floor is held by a call, the server creates the web transport, waits until the browser reports its first clip or the Live voice heard (new `POST /api/agent/:id/ready`, 204), then `setFloor(web)`, has the call transport say one closing line ("The screen is taking over now. Keep pushing." / "अब स्क्रीन आपकी मदद करेगी। दबाते रहिए।") and hangs up the call. If `ready` does not arrive within 15 s the web transport is closed and the call keeps the floor.
- [ ] Tests over HTTP and WebSocket with the fakes: full path from answer to handover, asserting `counting` stays true throughout and exactly one transport holds the floor at every step; the 15 s failure path; webhook forgery refused; limits.
- [ ] README env table: the new names. Commit.

### Task 6: the web side opens from the link
- [ ] `/coach2?i=<id>&t=<token>&lang=<lang>`: the Start button joins that incident (no new incident), connects as in plan 2, and calls `POST /api/agent/:id/ready` when the Live voice element starts playing or the first clip plays. If the incident is unknown or expired, behave as a fresh `/coach2`.
- [ ] Tests with fakes. Commit.

### Task 7: finish
- [ ] `npm test && npm run typecheck && npm run build`. One PR into `agent-coach`, body "Closes #<issue>", listing every place the Vobiz docs differed from this plan, what was not verified (no real call, SMS or phone), and the exact Answer URL and Hangup URL to enter in Vobiz.

## Review Focus

1. **Forged webhook or stream connection.** Expected: refused; no incident created, no Live session opened (Tasks 1, 5).
2. **Two voices at once at handover.** Expected: never; the call keeps the floor until the web side is heard, then the call says one line and ends (Tasks 2, 5).
3. **The count stops at handover.** Expected: `counting` stays true and elapsed CPR time is continuous (Task 2).
4. **The caller's number leaks.** Expected: absent from ledger, leash, report, logs and errors (Tasks 1, 4).
5. **Someone rings the number repeatedly to burn money.** Expected: per-number and global limits answer with a hang-up, no Live session (Tasks 3, 5).
