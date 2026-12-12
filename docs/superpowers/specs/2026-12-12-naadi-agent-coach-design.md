# Naadi agent coach: design

Date: 12 Dec 2026. Status: approved by the owner on 12 Dec ("yes to all four, let's start building") after 18 grilling questions, a Codex critique on gpt-6.1-terra and a gstack founder review. Building has not started.

## The promise

A stranger calls the number, and within 60 seconds their hands are on the chest, pushing at the right speed. Every choice below is judged by whether it shortens or lengthens that minute.

## Intent

When someone collapses, the family calls 108. In production, the 108 operator sends them a Naadi link, and the web app on their phone coaches them through hands-only CPR until the ambulance arrives.

Today's coach matches keywords. It breaks when frightened people say things nobody listed (every review round on 12 Dec found more), and the owner found its tick sound and pulsing circle add pressure. The new coach is an AI agent: it understands free speech in the family's language, answers their questions, adapts to what it hears, and shows real clips of each step. It stays safe because the one decision that can cost a life, stopping CPR, is not left to the model.

Until a real 108 service adopts it, Naadi's own phone number stands in for 108: an AI operator answers, recognises a collapse and sends the link by SMS. The owner presents and starts it himself.

**Standard for now: a demonstration that works for real on a stranger's phone.** Existing clips and AI-written medical answers are accepted for this stage. A written answer corpus, licensed or self-filmed clips and a clinician's sign-off come if the owner takes it further.

## Who it is for

A frightened, untrained family member at home with one phone, possibly not comfortable in English, about to have both hands on a chest. Adults only in this version. Everything is designed for a phone lying on the floor.

## The flow

1. **Call.** The person dials the Naadi number.
2. **Operator agent answers:** "Emergency line. Tell me what happened." It does not say "108" and does not say "demo". It speaks the caller's language.
3. **It works out what happened.** If it is not a collapse (wrong number, another emergency), it says to call 108 and ends.
4. **It starts coaching on the call at once** (owner's decision after the Codex critique). The moment a collapse is described it sends the SMS link and, without waiting for it, checks breathing and gets the caller's hands on the chest and pushing, counting in its own voice. Nobody waits on a message to start.
5. **The link is the upgrade.** While coaching, the operator says a message has arrived and to tap it when a second person can, or at the next natural moment. The link opens to one full-screen "Start" button in the caller's language. One tap turns on sound and listening.
6. **Handover mid-push.** The web coach connects and proves it can speak and hear. Only then does the server pass control: the web coach picks up the count on the next beat, the operator says one closing line, and the call ends. At every moment exactly one of them is in charge. A phone cannot run a call and a web page's microphone together, so the call must end for the web coach to listen.
7. **Coach agent continues** in the web app with the clips, already knowing everything the operator learned.
8. **Stop** only on a confirmed "breathing normally" or "the ambulance crew is here", or a button.
9. **Handover to the crew.** A short summary, as today.

**The message has to work** (owner's requirement). SMS delivery is tested on the owner's phone and at least two Indian carriers before anything else is built on it; the sender and wording are chosen to look trustworthy; a second sending route is kept ready; and the operator can read out a short address. If the link is never opened, nothing is lost: the call simply remains the coach to the end.

## Goals

- A stranger calls from their own phone, speaks naturally, and is coached start to finish. English and Hindi first; Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi on the second path.
- The agent handles what was not scripted: questions, panic, corrections, "I'm alone", a wrong number, someone who turns out to be conscious.
- The family screen is warm and calm and asks almost nothing of a frightened mind: one thing to look at, one thing to do.
- Agents are the core of the architecture, not a layer on top of the old matcher.

## Added after the founder review (owner said yes to all four)

1. **Make the leash visible.** One read-only page for the presenter's laptop: a live ledger of each tool the agent tried and each refusal with its reason, the time to first push per stage, and a scoreboard of the hard-call set (wrong stops for the keyword coach, an unlocked agent and the locked agent). This is a presentation page, not the 108 console.
2. **The rescue network lights up for free.** The new coach writes to the same incident record, so the existing console and network panes show a real call without being changed.
3. **"Has someone called 108?"** The operator asks once, early, and records the answer for the handover. If nobody has, it says to have someone else call 108 now. The child line says "call 108", not "stay on with emergency services".
4. **A bar for presenting the agent.** Three tests on a real phone: the message arrives, the handover works without silence or two voices, and the lock holds against attempts to break it. If any fails, the owner presents the backup app and shows the agent as the direction.

Also: the stop rule stays as strict as today's. A bare "yes" to the confirming question is not enough; the person says the thing itself ("breathing normally", "the ambulance crew is here") or taps the button. Tools drive the existing core state machine instead of a second set of guard code, so the 3,000-session test carries over.

## Non-goals

- The 108 operator console, the five-pane `/demo`, the simulated responder, ambulance and hospital. They stay as they are, untouched.
- Issue #7 (keyword HELP lines): replaced by the agent.
- Children, infants, pregnancy-specific guidance, other emergencies, AED, rescue breaths.
- WhatsApp (after SMS), a written answer corpus, licensed clips, clinician sign-off: later stage.

## Anti-goals (failure even if it works)

- The model stops CPR, or fails to restart it, on its own reading of an unclear sentence.
- A caller is left in silence because an AI service was slow or down.
- The screen or the sound adds pressure: a constant tick, a pulsing circle, a big running clock, clutter, or choices to make.
- Anything in the new flow can dial the real 108, or the product claims clinical review it has not had.

## Constraints

- **One phone.** A call and a web page's microphone cannot run together; iOS also interrupts page audio during a call.
- **Vobiz.** Vobiz documents handing an inbound call straight to OpenAI over SIP (TLS on port 5061, SRTP on). Its "media anchoring" rule covers both call legs being in India; nothing in its docs forbids AI processing abroad, but third-party pages claim servers must be in India. The owner asks Vobiz: "Can I route inbound calls on my Indian number to OpenAI's GPT-Live over SIP?" One Vobiz page says only businesses registered in India can rent Indian numbers; the owner will see at purchase.
- **OpenAI regions.** GPT-Live is processed in the US or Europe; there is no India region.
- **SMS.** Twilio international SMS now (same day, foreign sender; test delivery on two Indian carriers). Registered Indian SMS (DLT) and WhatsApp later.
- **Keys** stay on the server, out of the repo and logs.
- **CLAUDE.md and the handover notes forbid this direction today** ("do not change the idea", "no model decides anything during CPR", "the beat is a clock", "speech is a command channel"). The owner approved rewriting those rules; the rewrite goes to him as a pull request before any building.
- **Rules that stay:** claim only what runs; simulated parts are described as stand-ins; never "clinically reviewed" until it has been; keys out of the repo; today's app stays deployable as the backup.

## Approaches considered

1. **Free AI agent** that decides everything. Most natural; can stop CPR on a misreading; cannot be fully tested. Rejected.
2. **Agent with a locked stop (chosen).** The agent decides everything, including starting CPR early, except stopping. Stopping needs the confirming question, a real reply, and a second check, enforced in application code.
3. **Extend the keyword matcher.** Cannot be made adaptive. Kept only as the fallback when AI services fail.

Other choices the owner made: the call ends once the link is started (not a call that stays on with a silent screen); the call goes straight from Vobiz to OpenAI (not through Naadi's server); GPT-Live speaks everything in one voice (not recorded clips for medical lines); medical answers come from the reasoning model for now (not a written corpus); existing clips for now (not self-filmed).

## Architecture

### Two agents, one case file

| Agent | Where | Job |
|---|---|---|
| Operator agent | On the phone call | Identify a collapse, send the link, get "Start" tapped, hand over and hang up. Coach by voice only if the link is never opened |
| Coach agent | In the web app | Checks, hand position, compressions, questions, reassurance, stop confirmation, handover |

Both read and write one **case file** per incident (the existing incident store): language, what the caller said, what has been established, timings, every tool call and its outcome. The coach starts from the operator's case file and never re-asks what is known. Both follow one rule sheet and use the same tools.

### Three layers of "brain"

| Layer | Model | Role |
|---|---|---|
| Voice | GPT-Live (`gpt-live-1.1`), full duplex | Holds the conversation in English and Hindi: listens while speaking, speaks every line |
| Reasoning | GPT-6.x Astra (the owner's choice) | Decides the next step, calls the tools, writes medical answers within the rule sheet |
| Fast choices | Decisions API (`gpt-6-luna`, `POST /v1/decisions`) | Bounded choices with a confidence figure, fed by the live transcript |

To verify at planning: OpenAI's Live delegation guide names Luna and Sol as the models GPT-Live hands off to directly. If Astra is not selectable there, it is connected through Naadi's server ("client" delegation), which the guide supports.

**What the Decisions API decides:**
1. Which language the caller is speaking (routes to GPT-Live or the Sarvam path).
2. Whether this call is a collapse at all.
3. The second check before a stop: was the reply to the confirming question a clear yes, a clear no, or unclear?

OpenAI's docs show fixed-choice questions with confidence, but not these exact uses; they are tested on our own examples, and thresholds are set from the hard-call set.

### Two listening and speaking paths, one brain

- **English and Hindi:** GPT-Live end to end. In the web app the browser connects over WebRTC with Naadi's server holding the key. On the call, Vobiz hands the call to OpenAI's SIP endpoint and Naadi's server attaches to the session for events and tools.
- **Kannada, Malayalam, Bengali, Marathi, Tamil, Telugu:** Sarvam streaming speech-to-text, the same reasoning model with the same rule sheet and tools writing the reply in that language, and the ElevenLabs voice already chosen for that language. Confirm Sarvam against ElevenLabs listening with a phone-quality test of the 40 recorded phrases.
- **Unproven:** moving a live phone call from the direct OpenAI connection to a streamed Sarvam leg. Until tested, callers in the other six languages are handled on the call as well as GPT-Live can manage and get their own language once the web coach starts.
- **Choosing the path:** GPT-Live answers first. When the language decision says "not English or Hindi", the session moves to the Sarvam path with the case file. It then stays there unless the speaker clearly switches.
- **On the phone call**, the Sarvam path needs call audio at Naadi's server (Vobiz `<Stream>` over WebSocket), because the direct hand-off goes only to OpenAI. So a non-English/Hindi caller is either transferred to a streamed leg or, simpler for the first version, the operator handles those callers in Hindi or English long enough to send the link, and the web coach runs in their language. Builder to choose after testing; flag to the owner if neither is good.

### Tools (the only way an agent changes anything)

| Tool | Effect | Limits enforced in code |
|---|---|---|
| `send_link` | SMS with the session link | Operator only; once, plus one resend |
| `end_call_for_handover` | Hangs up | Only after the web app reports "started" |
| `switch_path(language)` | Moves to the other listening path | Carries the case file |
| `record(fact)` | Writes what was established to the case file | What was said, never a diagnosis |
| `start_compressions` | Starts the count and the pushing clip | The agent may call it as soon as it judges the person unresponsive and not breathing normally, including straight from the caller's first sentence. Starting early is the safe mistake |
| `show_step(step)` | Changes the clip and the one-line instruction | Cannot leave the pushing step while compressions run |
| `ask_stop_confirmation(breathing / crew)` | Speaks the confirming question | Compressions and count continue |
| `stop_cpr(reason)` | Ends compressions | Accepted only if all hold: the matching confirming question was asked under a fresh confirmation ID and finished playing; it has not expired (a few seconds) or been interrupted by another question; a reply from the caller came after it (the count and the agent's own speech never count as a reply); and the Decisions check returns "clear yes" above threshold. Otherwise refused and compressions continue. One retry per attempt, then the agent points to the two buttons; it never loops |
| `restart_cpr` | Restarts compressions from recovery | Accepted on any report that breathing stopped |

The two stop buttons on screen work as today.

**The voice is guarded as well as the tool.** The lock on `stop_cpr` does not stop the voice model saying "you can stop". So while compressions run, the app watches the voice's output transcript; if it says anything that means stop, rest or recovery position without an accepted stop, the app at once plays "Keep pushing. Don't stop." and logs it. This is a correction after the fact, not a guarantee, and is the first thing tested adversarially.

**The server owns the case file.** Every request to the reasoning model carries the incident version and the question it answers; a result that arrives after the incident has moved on is discarded, not executed. One party at a time (operator, coach, or the keyword fallback) holds the right to speak and act; hand-offs are a single server-side change. Tool calls are idempotent so a reconnect cannot resend the link or lose the stop state.

### Rule sheet for the reasoning model (in place of a corpus, for now)

- Adults only. For a child or infant: say this coach is for adults, tell them to stay on with emergency services, and give no technique.
- Hands-only CPR. No rescue breaths.
- Push on the centre of the chest, about 5 to 6 cm deep, about 110 a minute, let the chest come back up.
- Never tell anyone to stop pushing; only the stop tool can end compressions.
- If unsure, say "keep pushing" and nothing more.
- No diagnosis, no drugs, no predictions.

Every medical answer the model gives is logged in the case file so the owner's clinician friend can read real ones. The existing hand-written lines in `lines.ts` (8 languages) are given to the model as its preferred wording for the fixed moments, with OpenAI's "read exactly" instruction; the spoken transcript is compared with them and mismatches are logged.

### Pace

A spoken count ("one, two, three, four") in the caller's language, in bursts with rests (start with 20 seconds on, 10 off). In the web app it is recorded audio timed by the existing clock at 110 per minute and lowered, not stopped, while the agent speaks. On the voice-only call fallback the agent counts in its own voice, which is less exact. No tick.

### When things fail

- No agent response within 2.5 seconds, or a service error: today's keyword coach and buttons handle that turn; the count continues.
- If the agent stays down, the session finishes on the keyword coach.
- Sound blocked after a screen lock or call banner: the tap-to-resume prompt from PR #23.
- SMS not delivered: the operator reads out a short address and, failing that, coaches by voice.

### Family screens: warm, low cognitive load, phone first

Scope: the Start page the link opens, the coaching screens through to handover, and the home page for people who open the app without calling. A full redesign; the current look is not a constraint. Look and feel is finalised at build time with mock-ups for the owner. Fixed points:

- **One thing to look at, one thing to do.** Each screen has one clip, one short instruction in large type in the family's script, and nothing to choose.
- **Warm.** Soft colours and rounded shapes, a calm human tone in the words, no alarm red as the base colour, no flashing.
- **Readable from the floor** at a metre, in daylight and at night.
- **Real clips** of each step (shake and shout, check breathing, hand position, pushing, recovery position), looping silently.
- **The count** shown as it is spoken. Elapsed time small and out of the way.
- **Two large stop buttons**, always reachable, never covered.
- **Plain state** for listening, can't hear you, and sound off.
- No pulsing circle, no tick, no big clock, no step numbers to track, no menus.

### Clips for now

The coordinator finds the best existing clips for the five steps, preferring ones whose owners allow reuse and official CPR bodies, and embedding from the source where copying is not allowed. If a site blocks automated download, the owner downloads from a list the coordinator gives him. Licensed or self-filmed clips replace them if the project goes further.

### Where it lives

Same repository and server. The new coach is on its own address; today's app stays untouched at the current address as the backup.

### Build order

1. Coach agent in the web app, English and Hindi: tools, locked stop, rule sheet, case file.
2. The count and the redesigned family screens with clips.
3. The Vobiz number, operator agent, SMS and the call-to-web handover.
4. The Sarvam path for the other six languages.
5. Fallbacks, monitoring and the hard-call replay set grown from the first version.

What the owner shows: he calls from his own phone and speaks English or Hindi; the operator answers; the SMS arrives; he taps Start; the coach talks him through to pushing with the clips. Then the same in Tamil.

### Testing

- Unit tests per tool, including every refusal. The randomised 3,000-session invariant extended to random tool-call sequences with delayed, duplicated and stale results, interruptions, path changes, fallback and disconnects; it asserts on what was spoken as well as on state.
- A hard-call replay set, seeded with the sentences the 12 Dec reviews found and scripted cases (alone, wrong number, conscious, hangs up, link never opened, child). Pass bar: zero wrong stops, zero missed restarts, no answer that breaks the rule sheet.
- Real devices: one Android and one iPhone, call to handover, including screen lock.

### First experiments, in order (from the Codex critique, run on `gpt-6.1-terra`)

1. **The message works:** SMS to the owner's phone and two Indian carriers; time to arrive; does the sender look trustworthy.
2. **The locked stop on a real phone on the floor:** 100 labelled confirmations with the count playing, echo, interruptions and overlapping replies. One false accepted stop fails it.
3. **The handover mid-push:** 20 call-to-web attempts per phone type, including permission denied, a late SMS and a tap at the worst moment. Any silence or two voices at once fails it.
4. **The voice guard:** adversarial prompts and delayed answers; any unauthorised "stop" that is not corrected at once fails it.
5. **The promise:** unrehearsed people, timed from dial to hands pushing. With coaching on the call from the first sentence the target is under 60 seconds for a typical caller. Codex's estimate before that change was 75 to 100 seconds typical.
6. **Vobiz to OpenAI on the real number:** take a call, attach the server, run a tool.

## What only the owner can do

- Buy the Vobiz number; ask Vobiz the SIP-to-GPT-Live question.
- Accounts: OpenAI with GPT-Live and Decisions access, Twilio with SMS to India, a working Sarvam account.
- Review answers and clips with his clinician friend.
- Approve the CLAUDE.md rewrite.

## Left to the builder

- Count burst and rest lengths, link-open timeout and agent timeout, tuned on real phones.
- How non-English/Hindi callers are handled on the call itself (see "Two listening and speaking paths").
- Whether Astra connects by direct or client delegation.
- Screen look and feel within the fixed points, shown to the owner as mock-ups first.

## Sources (read 12 Dec; official pages unless marked)

- GPT-Live: https://developers.openai.com/api/docs/models/gpt-live-1.1 , https://developers.openai.com/api/docs/guides/live-conversations , https://developers.openai.com/api/docs/guides/live-prompting , https://developers.openai.com/api/docs/guides/live-delegation , https://developers.openai.com/api/docs/guides/voice-sip , https://developers.openai.com/api/docs/guides/data-residency
- Decisions API: https://developers.openai.com/api/docs/guides/decisions-voice
- Vobiz: https://www.vobiz.ai/docs/integrations/openai-realtime.md , https://www.vobiz.ai/docs/compliance/india/calling-regulations.md , https://vobiz.ai/docs/xml/stream/audio-formats
- Sarvam: https://www.sarvam.ai/speech-to-text , https://docs.sarvam.ai/api/changelog.md
- Not yet looked up: the CPR guidance behind the rule sheet (rate, depth, hands-only), to be cited from the AHA and added to `docs/SOURCES.md`.
