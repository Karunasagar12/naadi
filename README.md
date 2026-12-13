<div align="center">

# Naadi

**An AI voice agent that coaches a family through CPR until the ambulance arrives.**

[![CI](https://github.com/Karunasagar12/naadi/actions/workflows/ci.yml/badge.svg)](https://github.com/Karunasagar12/naadi/actions/workflows/ci.yml)
![Node 22](https://img.shields.io/badge/node-%E2%89%A5%2022-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/tests-2725%20passing-2f6b5b)
![Languages](https://img.shields.io/badge/languages-8-e9a45c)

[**Live app**](https://naadiserver-production.up.railway.app) &nbsp;·&nbsp; [**Agent coach /coach2**](https://naadiserver-production.up.railway.app/coach2) &nbsp;·&nbsp; [**Scoreboard**](https://naadiserver-production.up.railway.app/scoreboard) &nbsp;·&nbsp; [Quick start](#quick-start)

<br>

<img src="docs/readme/1-start.png" alt="Naadi start screen: one large Start button" width="230">
&nbsp;
<img src="docs/readme/2-question.png" alt="A question step: Look at the chest, are they breathing normally, with two large answer buttons" width="230">
&nbsp;
<img src="docs/readme/3-push.png" alt="The push step: video of hands on a manikin's chest, the count 1 2 3 4, and two stop buttons" width="230">

<sub>The agent coach on a phone (practice mode, light theme, from a local build). Start, a question, then pushing.</sub>

</div>

> [!WARNING]
> Naadi is a hackathon demo, not a medical device. In a real emergency call 108 first. Nothing here has been reviewed by a clinician. The 108 desk, responder, ambulance and hospital sides are simulated.

Built for the Scaler x Wispr Flow hackathon, *India Runs on Voice*, Healthcare track.

---

## The one rule

> [!IMPORTANT]
> **The AI can say anything. It cannot stop CPR on a guess.** Once compressions start, only a confirmed "they're breathing", a confirmed "the ambulance crew is here", or a button press stops them. Every action the agent attempts goes through a gate written as plain code in [`packages/core/src/agent.ts`](packages/core/src/agent.ts); no prompt enforces it. A randomised test runs 3,000 sessions against it.

| What the caller says during compressions | What the gate does |
|---|---|
| "he opened his eyes" | **Refused.** A different sign of life is not breathing. The agent may ask the confirming question, but it cannot stop. |
| a plain, clear "the ambulance crew is here", after the confirming question has been played in full | **Accepted.** Compressions stop and the handover begins. |

The pace is a clock, not a model: nothing generates or times the count.

## How it works

```mermaid
flowchart LR
    A[Family calls the number] --> B[AI operator on the call]
    B --> C[SMS link to the family phone]
    C --> D[Web coach on the phone]
    D --> E[Crew summary and report link]
    B -. no real 108 .-> S[Simulated: our number stands in for 108]
    D -. network events .-> N[Simulated: 108 desk, responder, ambulance, hospital]
```

1. A family member calls the number, or opens the link. An AI operator talks to them on the call and, as soon as it is clear someone has collapsed, texts a link.
2. The link opens the web coach, which asks two short questions (responding? breathing normally?), then starts compressions at 110 per minute with a spoken count.
3. At the end it gives the ambulance crew a short summary of what the family said and how long CPR ran, with a report link and QR code.

The web coach also works with no phone call at all: open `/coach2` and press Start.

On the phone line the operator opens with "Naadi emergency line, this is a demo" and, on an adult collapse, says an ambulance is being sent, as part of the demonstration: nothing is dispatched. The simulated ambulance appears in the practice incident (the same simulated 108 network, labelled simulated), and the web coach tells the caller that emergency services are on their way.

## Architecture

```mermaid
flowchart TB
    subgraph Phone[Family phone]
        W[Web coach in the browser]
    end
    subgraph Server[Naadi server, Node 22]
        SS[Session]
        G[Gate: plain code, enforces the one rule]
        M[CPR step machine and 110 per minute clock]
        V[Voice guard]
        L[Recorded lines]
    end
    subgraph AI[Rented AI services]
        LV[Live voice model]
        RM[Reasoning model]
        CL[Yes or no classifier]
        ST[Speech to text and voices]
    end
    subgraph Tel[Telephony and SMS]
        P[Voice line]
        T[Text message]
    end
    W <--> SS
    SS --> G
    G --> M
    SS --> V
    SS --> L
    SS <--> LV
    SS <--> RM
    SS <--> CL
    SS <--> ST
    P <--> SS
    SS --> T
    T --> W
```

The models talk and propose. The gate and the clock are plain TypeScript in `packages/core` and cannot be talked out of the rule. The voice guard drops unsafe speech after it is heard (a correction, not prevention). Fixed moments use hand-written lines per language, played as recorded clips.

## What is real today

| Running | Simulated | Not yet |
|---|---|---|
| The web coach at `/coach2` in eight languages: English and Hindi as a live conversation with a voice model, six more (Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi) with recorded lines and speech-to-text | The 108 desk: our own console and a copilot that only suggests, for an operator to approve | Review by a clinician |
| The gate and its randomised 3,000-session invariant test | Responder, ambulance and hospital sides (seeded responders, timed ambulance, hospital pre-alert) | Review of every language by a native speaker (only English has been read through) |
| The [scoreboard](https://naadiserver-production.up.railway.app/scoreboard) and the presenter's leash page (`/leash/<token>`) | Our phone number stands in for 108 | Children and infants: the coach is for adults |
| The original coach at `/` as the backup: eight languages, fixed lines, keyword listening | The rescue network events in `/demo` (a scripted Tamil family) | Any real caller |
| The phone line: real calls have connected and the link text has been delivered. A full rescue from call to crew has only been rehearsed | | A consent and data policy |

## Evidence

The scoreboard tests the stop check on **371 text replies** (111 held out, 20 written after the hedge rule existed) with model `gpt-6-luna`. Text only: no audio, no real callers, no speech-recognition errors. A *wrong stop* is a stop a trained call-taker would not accept. A *missed stop* is a plain genuine confirmation that did not stop.

| Whole set (wrong stops out of 232 replies that must not stop, missed out of 139 genuine ones) | Wrong stops | Missed stops |
|---|---|---|
| Keyword coach | 6 of 232 | 18 of 139 |
| AI alone | 22 of 232 | 5 of 139 |
| **Locked agent** (the gate) | **0 of 232** | 28 of 139 |

The lock trades missed genuine stops for zero wrong stops: a missed stop means the family presses a button, a wrong stop would end compressions on a guess. The live confidence bar is 0.75.

> [!CAUTION]
> **The lock's settings were chosen after looking at this test**, including one held-out reply, so the locked column is not an independent test. The keyword and AI-alone columns were not tuned. Many replies come from earlier test files, so the keyword rule had been fitted to some of them. Numbers are copied from [`apps/web/public/coach2/scoreboard.json`](apps/web/public/coach2/scoreboard.json); the page at `/scoreboard` shows the full breakdown by language.

## Known limits

- **Children and infants.** There is no child path. The phone line redirects a child to 108 or 112; the web coach does not yet.
- **AED analysis and gasping.** The coach does not handle an AED that is analysing, and gasping or hedged breathing is still a hard call.
- **Wrong starts.** Compressions can start for a caller who has not described a collapse, and a wrong-number caller can still be walked towards CPR on the web.
- **No audible count on the call.** On the phone line the operator talks; the spoken count is in the web coach.
- **A server restart drops a live session.**
- **Not tested with real callers.** Rehearsals used recorded callers and a few real test calls. Hindi lines and model-worded answers are not reviewed by a native speaker.
- **Call audio and India.** Whether call audio may leave India is an open question with the provider.

More in [`docs/decisions.md`](docs/decisions.md) and the rehearsal notes under [`docs/superpowers/specs/`](docs/superpowers/specs/).

## Quick start

```bash
docker compose up
```

Open http://localhost:8080. With no keys set, Naadi still works end to end: the coach speaks with the device's own voice, you answer with large buttons, and the console, network, report and handover all run. Try **Practice** first: it sends no real alert.

```bash
npm install
npm run dev:server        # API on :8080
npm run dev:web           # app on :5173, proxies /api to :8080
npm test                  # core, server and web tests
npm run typecheck
npm run build && npm start
```

Needs Node 22. A phone microphone needs HTTPS, so live listening on a phone works only on a deployed `https://` address.

| Page | Address | What it is |
|---|---|---|
| Coach | `/` | The original coach: start an emergency or practice, 8 languages |
| Agent coach | `/coach2` | The AI agent coach. Needs `OPENAI_API_KEY`; otherwise the person is sent to the original coach |
| Scoreboard | `/scoreboard` | Wrong stops and missed stops for the stop checks |
| Presenter leash | `/leash/<token>` | Read-only view of one agent session's tool attempts and refusals |
| 108 console | `/console` | Simulated 108 desk with copilot. The public demo PIN shows practice sessions only |
| Live demo | `/demo` | All five sides of one practice rescue on one screen, no PIN |
| Handover report | `/r/<token>` | Opened from the QR code or link at the end of a session |
| Self-test | `/selftest` | 40 spoken phrases in 4 languages through live listening |

<details>
<summary><b>Environment variables</b> (names only; every one is optional)</summary>

<br>

Copy `.env.example` to `.env` and fill in what you have. `.env` is git-ignored; keys stay on the server and never reach the browser. See `.env.example` and the code in `apps/server/src/config.ts` for what each one does and its default.

- **Server:** `PORT`, `HOST`, `PUBLIC_URL`, `WEB_DIR`, `DATA_DIR`, `RETENTION_HOURS`, `COOKIE_SECRET`, `CONSOLE_PIN`, `NET_MINUTE_MS`
- **Voices and listening:** `ELEVENLABS_API_KEY`, `ELEVENLABS_STT_URL`, `ELEVENLABS_STT_MODEL`, `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_VOICE_ID`, `SCRIBE_KEYTERMS`, `VOICE_WARM`, `STT_PROVIDER`, `SARVAM_API_KEY`, `SARVAM_STT_URL`
- **Agent coach:** `OPENAI_API_KEY`, `AGENT_BRAIN_MODEL`, `AGENT_FIXED_LINES`, `AGENT_MAX_SESSIONS`, `AGENT_MAX_SESSIONS_PER_INCIDENT`, `AGENT_SESSION_MAX_MINUTES`, `AGENT_TIMEOUT_MS`, `AGENT_CONVERSATION_LOG` (records what callers say: keep it off for real callers until there is a consent and retention policy)
- **Phone line:** `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_FROM`, `CALL_LINK_TIMEOUT_MS`, `CALL_MAX_MINUTES`, `CALL_MAX_PER_HOUR`, `SMS_MAX_PER_HOUR`
- **Rate limits:** `RATE_SESSIONS_PER_MIN`, `RATE_EVENTS_PER_MIN`, `RATE_TTS_PER_MIN`, `RATE_REPORT_PER_MIN`, `RATE_VOICE_PER_MIN`, `RATE_STT_PER_MIN`

</details>

<details>
<summary><b>Design choices that matter in an emergency</b></summary>

<br>

- **The beat is a clock, not AI.** A scheduled audio metronome keeps 110 per minute; a test on a simulated ten-minute clock with jittery ticks keeps drift under 10 ms. It has not been measured on real phones.
- **The network can't stop the beat.** Responder, ambulance and hospital events only add information.
- **The operator decides.** The copilot only suggests; every dispatch, alert and pre-alert is an explicit approval by a person.
- **It degrades instead of failing.** No keys, no microphone permission, or a dropped connection: Naadi falls back to buttons, on-screen text and a queue that syncs when the signal returns. A reload starts a new session.
- **Nothing guessed in the handover.** The report states only what the app saw: times, durations and prompts. It makes no claim about compression depth or quality.
- **Privacy.** Each session has an unguessable link. The public report never shows location. Sessions are deleted after 24 hours by default.

</details>

## Repository layout

```
packages/core     Step machine, beat clock, spoken lines, answer matching, the agent gate, handover (TypeScript, no dependencies)
apps/server       Fastify server: sessions, agent coach, phone line (Vobiz and Twilio), simulated rescue network, console, report and QR, speech proxy, voice cache
apps/web          React app: home, original coach, agent coach (/coach2), leash, scoreboard, console, demo, report, self-test
docs/             Plans, specs, rehearsal notes, decisions log, designs, README images
Dockerfile        Two-stage build; the runtime image holds only the built app and server dependencies
```

Deploy: one service from the repo's Dockerfile with health check `/api/health`, `PORT=8080`, `PUBLIC_URL` set to the https address, and a volume at `DATA_DIR` so the voice cache survives deploys.

## Docs

| Document | What is in it |
|---|---|
| [`docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md`](docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md) | The agent coach design and its rule sheet |
| [`docs/superpowers/specs/2026-12-12-rehearsal-1.md`](docs/superpowers/specs/2026-12-12-rehearsal-1.md) | First rehearsal against the real voice model |
| [`docs/decisions.md`](docs/decisions.md) | Choices made without the owner, newest first |
| [`docs/LANGUAGE_REVIEW.md`](docs/LANGUAGE_REVIEW.md) | Which languages and lines have been reviewed by a native speaker |
| [`docs/SOURCES.md`](docs/SOURCES.md) | Sources for the guidance |
| [`docs/PLAN.md`](docs/PLAN.md), [`docs/NETWORK_PLAN.md`](docs/NETWORK_PLAN.md) | The original plan and the simulated network |
| [`docs/designs/coach2/CLIPS.md`](docs/designs/coach2/CLIPS.md) | Video clip sources and licences |

## Stack

TypeScript throughout. React 19 and Vite for the app, Web Audio for the beat, Fastify 5 on Node 22 for the server with WebSockets and Server-Sent Events. A live voice model and a reasoning model from OpenAI for the agent coach; ElevenLabs for speech-to-text and voices; Vobiz for the phone line and Twilio for the text message; Leaflet with OpenStreetMap for the console map.
