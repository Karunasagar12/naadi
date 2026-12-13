# Naadi

**One voice, an entire rescue network. A hands-free CPR coach that talks a family through a cardiac arrest in their own language, and puts the 108 operator, the nearest trained responder, the ambulance crew and the receiving hospital on the same live incident.**

Someone collapses at home. Nobody in the room knows CPR, and the one time you can't hold a phone is the time you need it most. Naadi is a web app you open and put on the floor. It listens to what the family says in Hindi, Tamil, Telugu, English or four more Indian languages, keeps a steady 110-per-minute beat and talks the rescuer through compressions. The same incident drives four other sides at once:

- **108 operator:** sees the call live with the family's words, and a copilot that suggests the next step (dispatch, alert responders, pre-alert the hospital) for the operator to approve.
- **Nearest trained responder:** a nurse, doctor or first aider nearby gets the alert, accepts, and the family hears that help is coming.
- **Ambulance crew:** sees how long bystander CPR has been going and what the family just said, translated.
- **Receiving hospital:** gets a pre-alert before the patient arrives, then the handover.

Built for the Wispr x Scaler hackathon, *India Runs on Voice*, Healthcare track.

> Naadi is a demo, not a medical device. In a real emergency call 108 first. The responder, ambulance and hospital sides are simulated: no alert reaches a real person or a real 108 system.

---

## See it in two minutes

Open `/demo` on the live link; it needs no PIN. Press **Start demo**, then tap the speaker on the phone pane to turn on sound.

Five panes run one rescue end to end: the real coach on the family phone, the 108 desk, the responder, the ambulance crew and the hospital. The family's lines are a fixed Tamil script played into the real coach in place of the microphone ("Dad isn't breathing", "I'm scared", "my arms hurt", "yes, they're here"), so the run is the same every time. An operator autopilot approves the copilot's suggestions on a fixed clock; untick it to approve them by hand.

## Run it

```bash
docker compose up
```

Open http://localhost:8080. That is the whole setup.

With no keys set, Naadi still works end to end: the coach speaks with the phone or laptop's own voice, you answer with large buttons, and the console, network, report and handover all run. Add an ElevenLabs key to turn on live listening and natural voices: the server speaks each of the coach's fixed lines once per language, keeps the audio in its data folder and serves it to every phone after that, so no key ever reaches the browser.

| Page | Address | What it is |
|---|---|---|
| Coach | `/` | Start an emergency or a practice run (original coach, all 8 languages) |
| Agent coach | `/coach2` | Live agent coach in English and Hindi when `OPENAI_API_KEY` is set; otherwise falls back to today's coach |
| Presenter leash | `/leash/<token>` | Read-only stage view of one agent session's tool attempts and refusals |
| Scoreboard | `/scoreboard` | Hard-call scoreboard: wrong stops and missed stops for the agent stop checks |
| 108 console | `/console` | Live view of sessions with the copilot. The public demo PIN `108108` shows practice sessions only, view only; set a private `CONSOLE_PIN` to see live sessions and approve the copilot |
| Live demo | `/demo` | All five sides of one practice rescue on one screen, no PIN; it drives only the run it started |
| Handover report | `/r/<token>` | Opened from the QR code or share link at the end of a session |
| Self-test | `/selftest` | 40 spoken phrases in 4 languages streamed through live listening, plus an offline drill |

Try **Practice** first. It runs the same coach on a pillow, sends no real alert and shows up in the console with a PRACTICE tag.

The original coach at `/` and `/coach` is unchanged: eight languages, fixed lines, keyword listening, 110-per-minute beat. The agent web coach at `/coach2` is a second path for English and Hindi only. It uses GPT-Live for voice. Every action goes through the gate in `packages/core/src/agent.ts`; compressions stop only when that gate accepts breathing or ambulance-crew evidence, or when someone presses a stop button. The keyword fallback cannot stop compressions in an agent session.

The phone line is on main: a Vobiz number answers, an AI operator talks on the call, Twilio sends an SMS link, and opening the link hands the call over to the web coach. On the call itself the coach cannot stop compressions by voice; only the web coach or a button can.

Known limits of the agent coach (from the scripted rehearsals in `docs/superpowers/specs/2026-12-12-rehearsal-1.md`): rehearsals used recorded callers only, not real people; a wrong-number caller is still walked towards CPR; Hindi lines and model-worded answers have not been reviewed by a native speaker; the guidance has not been clinically reviewed. Known limits of the phone line: no real phone call has been made end to end yet; Twilio is a trial account so SMS only reaches a verified number; our number stands in for 108 (simulated); whether call audio may leave India is an open question with the provider.

A phone microphone needs HTTPS, so live listening on a phone works only on a deployed `https://` address. On `localhost` a laptop microphone works.

## Environment variables

Copy `.env.example` to `.env` and fill in what you have. Every variable is optional. `.env` is git-ignored; never commit real keys.

| Variable | Used for | Without it |
|---|---|---|
| `PORT` | Host port for `docker compose` and local listen | 8080 |
| `HOST` | Bind address for the HTTP server | `0.0.0.0` |
| `PUBLIC_URL` | Public `https://` address used in report links and QR codes; also marks cookies secure | Links use the address the request came in on |
| `WEB_DIR` | Built web assets directory; empty string serves the API only | `./apps/web/dist` |
| `ELEVENLABS_API_KEY` | Live listening (Scribe realtime, language detected from speech) and the coach's voice in all 8 languages (`eleven_v4`, one native voice per language) | Buttons instead of listening, the device's own voice |
| `ELEVENLABS_STT_URL` | Override for the ElevenLabs Scribe websocket URL | `wss://api.elevenlabs.io/v1/speech-to-text/realtime` |
| `ELEVENLABS_STT_MODEL` | Scribe realtime model id | `scribe_v3_live` |
| `ELEVENLABS_TTS_MODEL` | ElevenLabs text-to-speech model | `eleven_v4` |
| `ELEVENLABS_VOICE_ID` | Override the English ElevenLabs voice id | Built-in Alisha voice |
| `SCRIBE_KEYTERMS` | Set to `1` to send language keyterms on the Scribe URL (costs extra) | Off |
| `VOICE_WARM` | Languages to speak ahead at start, e.g. `hi,en,ta,te`. Off by default with ElevenLabs because each line costs credits; the console's **Prepare voices** button does the same on demand | Lines are spoken the first time a phone needs them |
| `STT_PROVIDER` | Set to `sarvam` to force Sarvam as the listener (needs `SARVAM_API_KEY`) | ElevenLabs when its key is set |
| `SARVAM_API_KEY` | Optional. English translation of the family's free speech for the 108 desk (`mayura:v1`); also a stand-in voice when ElevenLabs is off | The desk shows the family's own words with the English meaning of what Naadi understood, labelled `[meaning]` |
| `SARVAM_STT_URL` | Override for the Sarvam speech-to-text websocket URL | `wss://api.sarvam.ai/speech-to-text-realtime/ws` |
| `OPENAI_API_KEY` | Live coach on `/coach2`: the server starts GPT-Live sessions (English and Hindi) and checks stop replies with the Decisions API; for Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi it runs no Live session, only the Decisions checks and the reasoning model, with `ELEVENLABS_API_KEY` listening and speaking. Held on the server only | The live coach is off (`/api/config` says `agent: false`); the person is sent to today's coach |
| `AGENT_BRAIN_MODEL` | Reasoning model behind GPT-Live for the live coach, and the brain of the text sessions in the six other languages (it only chooses tools; it never speaks) | `gpt-6.3-astra` |
| `AGENT_FIXED_LINES` | `clip` plays the fixed lines as recorded clips in the browser; `live` has the Live voice read them exactly | `clip` |
| `AGENT_MAX_SESSIONS` | Live coach sessions allowed at once across the server; beyond it a new one is refused and the person gets today's coach (a running session is never evicted) | 20 |
| `AGENT_MAX_SESSIONS_PER_INCIDENT` | Live coach sessions one incident may start over its lifetime | 3 |
| `AGENT_SESSION_MAX_MINUTES` | Hard length of one live coach session; it is closed after this (a session with no caller words and no compressions running also closes after 3 minutes) | 30 |
| `AGENT_CONVERSATION_LOG` | Debugging switch (set `1` to turn on): one INFO line per conversational event, prefixed `convo`, with the words callers and the coach said, clips played, verdicts, gate decisions and mic/mode events, in order with timings. Digit runs of 8 or more, token-like strings and key shapes are masked and each text is capped at 300 characters. **It records what callers say: keep it off for real callers until there is a consent and retention policy.** `AGENT_TRACE=1` (raw Live events) also contains transcripts and carries the same warning | off |
| `AGENT_TIMEOUT_MS` | How long the agent has to answer a caller utterance before the keyword coach takes the turn | 5000 |
| `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN` | Phone line: the Vobiz account id and auth token. The token verifies Vobiz's signed webhooks (Answer and Hangup) and ends a call through Vobiz's REST API. Held on the server only | Every call webhook is refused (`403`): the phone line is off |
| `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_FROM` | Phone line: the Twilio account, an API key pair and the sending number, for the text message with the link. Held on the server only | The text message fails and the operator coaches by voice only |
| `CALL_LINK_TIMEOUT_MS` | Phone line: after the link was texted, how long with no screen join before the operator mentions the message once more | 40000 |
| `CALL_MAX_MINUTES` | Phone line: the longest one call may last | 20 |
| `CALL_MAX_PER_HOUR` | Phone line: calls accepted an hour across all callers (a caller number is also limited to 5 an hour and one at a time; all withheld numbers share one bucket) | 30 |
| `SMS_MAX_PER_HOUR` | Phone line: text messages sent an hour across all calls. Only Indian mobile numbers are texted | 30 |
| `RATE_SESSIONS_PER_MIN` | New sessions one address may start per minute | 10 |
| `RATE_EVENTS_PER_MIN` | Session event uploads, demo script steps and console staff actions per minute per address | 240 |
| `RATE_TTS_PER_MIN` | Server text-to-speech requests per minute per address | 10 |
| `RATE_REPORT_PER_MIN` | Report data requests per minute per address | 120 |
| `RATE_VOICE_PER_MIN` | Cached voice-line fetches per minute per address | 240 |
| `RATE_STT_PER_MIN` | Live-listening sockets one address may open per minute (each is a paid speech stream) | 30 |
| `CONSOLE_PIN` | PIN for the 108 console | Public demo PIN `108108`, which sees practice sessions only and can't act on them |
| `COOKIE_SECRET` | Signs the console login cookie | A random secret each start, so console logins reset on restart |
| `NET_MINUTE_MS` | How long one simulated minute of the rescue network lasts | 10 seconds, so a demo rescue fits in two minutes |
| `DATA_DIR` | Where sessions and the voice cache live. Point it at a mounted volume so voices are paid for once, not after every deploy | `./data` |
| `RETENTION_HOURS` | How long sessions are kept | 24 hours |

The `RATE_*_PER_MIN` limits are per client address, so many people on one venue Wi-Fi share them. Each takes a whole number of at least 1; an empty, zero, negative or non-numeric value is ignored and the default is used. The console PIN limit is fixed and not configurable. There is no upper ceiling, so a very high `RATE_STT_PER_MIN` removes the cap on paid speech streams.

API keys stay on the server. The browser streams microphone audio to Naadi's own server, which forwards it to ElevenLabs; no key is ever sent to the phone.

## What happens in a session

1. **Check.** Naadi greets in the language picked on the home screen, or on Auto in English with the language list on screen, then switches to the language the family speaks, and asks: *Tap their shoulders and shout their name. Are they responding?* Then: *Are they breathing normally?* "Not sure" counts as no, as in telephone-CPR guidance. If nobody answers, Naadi asks again and then assumes the worst rather than waiting.
2. **Alert.** When the person is unresponsive and not breathing normally, Naadi tells the rescuer to call 108 now (a button on screen dials it) and shows the session, with the phone's location rounded to about a metre, in Naadi's own 108 console. Naadi does not call or message 108 itself.
3. **Position.** *Phone on the floor, speaker up. Heel of your hand on the centre of the chest.*
4. **Push.** The beat starts at 110 per minute and does not stop until a confirmed "they're breathing" or "the ambulance is here". The orb on screen pulses with every beat for noisy rooms and for people who are hard of hearing. Every 18 seconds Naadi encourages, every 2 minutes it suggests switching rescuers, and "my arms hurt" gets *switch now if someone can, otherwise keep going*, and "I'm scared" gets *you're doing the right thing; pushing hard can't make this worse*. Naadi's voice lowers the beat while it talks but never pauses it.
5. **Handover.** "Ambulance is here" is confirmed, the beat stops, and Naadi reads a short English summary for the paramedic, and on screen shows the same summary in Hindi, Tamil or Telugu when the family used one of those: when the person was found not responding and not breathing normally, when CPR guidance started and how long it ran, how often a rescuer change was prompted, and when normal breathing was reported or the ambulance team took over. These are what the family told Naadi and how long it coached, not a measure of the CPR itself. The same report opens from a QR code drawn on the phone or a share link. If the person stops breathing again, one tap restarts CPR.

The language is picked up from what the rescuer says. Answers are understood in eight languages, including mixed speech such as Hinglish and Tanglish.

### What the 108 console shows

- Every live and recent session on a dark map, with a pin per location
- Status in words (*Checking breathing*, *CPR running*), the CPR timer and switch count
- The family's words in their own script, with English under each line: a translation when a translation key is set, otherwise the meaning Naadi understood, labelled as such
- Location with accuracy and an *Open in Maps* link
- A warning when a phone stops checking in for 45 seconds, so the dispatcher knows to call back
- **Copilot:** once CPR is running it suggests dispatching the ambulance, alerting trained responders nearby and pre-alerting the hospital, each with its reason. Nothing happens until the operator presses Approve.
- The rescue network in the timeline: which responder accepted or declined, the ambulance's ETA, when the hospital is ready

The console is a simulation of what a 108 dispatcher could see. It is not connected to any real 108 system.

### The rescue network

When the operator approves, the network side runs on the server and every screen reads it from the same incident:

- **Responders.** Four seeded trained responders around the incident get the alert. One declines, one nurse accepts with an ETA and later arrives. The family phone shows who is coming, and Naadi says so in the family's language during CPR, as a fixed line with no numbers (minutes show on screen only).
- **Ambulance.** A unit is dispatched with a 6 to 9 minute ETA that counts down. When it reaches the scene, Naadi asks the family to confirm the crew is there; the beat stops only on that confirmation.
- **Hospital.** The receiving emergency department gets a pre-alert built from the timeline, marks itself ready, and receives the handover summary.

All of this is simulated. In a real deployment the same events would come from 108/112 dispatch, a responder app and the hospital's own system.

## Design choices that matter in an emergency

- **The beat is a clock, not AI.** A scheduled audio metronome keeps 110 per minute; a test on a simulated ten-minute clock with jittery ticks keeps drift under 10 ms. It has not been measured on real phones. No model decides anything during CPR. AI handles listening and language.
- **The network can't stop the beat.** Responder, ambulance and hospital events only add information. The beat stops on a confirmed "they're breathing" or "the ambulance is here" from the rescuer, nothing else; the state machine tests check that a network event never does.
- **The operator decides.** The copilot only suggests. Every dispatch, alert and pre-alert is an explicit approval by a person.
- **The flow is a small state machine.** Every step, timer and spoken line comes from a pure function in `packages/core`. A randomised test runs 3,000 sessions and checks that once compressions start, the beat only stops on a confirmed "breathing" or "ambulance".
- **It degrades instead of failing.** No keys, no microphone permission, no voice for a language on the device, or a dropped connection: Naadi falls back to buttons, on-screen text and an in-memory event queue that syncs when the signal returns, and listening reconnects on its own. A reload starts a new session; it does not restore the old one. The screen stays awake during a session.
- **Nothing guessed in the handover.** The report states only what the app saw: times, durations and prompts. It makes no claim about compression depth or quality.
- **Privacy.** Each session has an unguessable link. The public report never shows location. Sessions are deleted after 24 hours by default.

## Languages

Naadi speaks and understands Hindi, English, Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi. Every spoken line is written per language in `packages/core/src/lines.ts`, not machine-translated at run time. Hindi, English, Tamil and Telugu are the hero languages. Every line is written, and the listening words are tested, but only English has been read through by a native speaker so far; `docs/LANGUAGE_REVIEW.md` tracks the rest. The lines and the guidance have not been clinically reviewed.

On the live link, the self-test streams 40 recorded phrases in Hindi, Tamil, Telugu and English through live listening, including auto-detected language and background noise. Two runs on 28 Nov each passed 39 of 40. The first miss, a Telugu spelling of "ambulance", is now added and passes. The second was a short Hindi "पता नहीं" (not sure) heard as a different phrase; the coach took it as "no", which leads to the same next step as "not sure". A test with real families, in real rooms, is the next step and has not been done.

## Project layout

```
packages/core     Coaching state machine, beat clock, spoken lines, answer matching, agent gate, handover (TypeScript, no dependencies)
apps/server       Fastify server: sessions, console with live stream, simulated rescue network, report and QR, speech proxy (ElevenLabs Scribe), voice cache, live agent coach, phone line (Vobiz + Twilio)
apps/web          React PWA: home, coach, agent coach (/coach2), leash, scoreboard, 108 console with copilot, five-pane demo, report, self-test
Dockerfile        Two-stage build; the runtime image holds only the built app and server dependencies
docker-compose.yml
```

## Deploy

The repo is one service: the Dockerfile builds the app and the server together. On Railway, deploy the repo root as a single service with the Dockerfile builder and health check path `/api/health`. Set `PORT=8080`, generate a domain on port 8080 and set `PUBLIC_URL` to that https address. Attach a volume and set `DATA_DIR` to its mount path so the voice cache survives deploys. Any host that runs a Dockerfile and allows WebSockets works the same way.

## Develop

Needs Node 22.

```bash
npm install
npm run dev:server        # API on :8080
npm run dev:web           # app on :5173, proxies /api to :8080
npm test                  # core and server tests
npm run typecheck
npm run build && npm start
npm run voices            # optional: record static voice packs into the app (older path; needs SARVAM_API_KEY)
```

Voice packs are optional. `npm run voices` records every line into `apps/web/public/audio`, and the app then plays those files before asking the server, so a build with packs speaks naturally with no keys at all. A language is used only when all its lines are recorded. If a line takes more than about two seconds to arrive, the phone's own voice reads it so the rescuer is never kept waiting.

## Stack

TypeScript throughout. React 19 and Vite 7 for the app, Web Audio for the beat, an AudioWorklet for microphone capture, Leaflet with OpenStreetMap tiles (no key needed) for the console map. Fastify 5 on Node 22 for the server, with WebSockets for speech streaming and Server-Sent Events for the live console and the rescue network. ElevenLabs for listening (Scribe realtime) and voice (`eleven_v4`) in all 8 languages; Sarvam AI optionally for English translation.
