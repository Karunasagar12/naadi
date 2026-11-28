# Naadi

**A hands-free CPR coach that talks a family through a cardiac arrest at home, in their own language, and gives 108 eyes on what is happening.**

Someone collapses. Nobody in the room knows CPR, and the one time you can't hold a phone is the time you need it most. Naadi is a web app you open and put on the floor. It asks two questions out loud, listens to the answer in Hindi, Tamil, Telugu, English or four more Indian languages, then keeps a steady 110-per-minute beat and talks the rescuer through compressions until the ambulance arrives. At the same time a 108 console sees the emergency live, with location and the family's words translated into English, and the paramedic walks in to a ready handover.

Built for the Wispr x Scaler hackathon, *India Runs on Voice*, Healthcare track.

> Naadi is a demo, not a medical device. In a real emergency call 108 first.

---

## Run it

```bash
docker compose up
```

Open http://localhost:8080. That is the whole setup.

With no keys set, Naadi still works end to end: the coach speaks with the phone or laptop's own voice, you answer with large buttons, and the console, report and handover all run. Add the keys below to turn on live listening and natural voices: the server speaks each of the coach's fixed lines once per language, keeps the audio in its data folder and serves it to every phone after that, so no key ever reaches the browser.

| Page | Address | What it is |
|---|---|---|
| Coach | `/` | Start an emergency or a practice run |
| 108 console | `/console` | Live view of every session. Demo PIN `108108` unless `CONSOLE_PIN` is set |
| Handover report | `/r/<token>` | Opened from the QR code or share link at the end of a session |

Try **Practice** first. It runs the same coach on a pillow, sends no real alert and shows up in the console with a PRACTICE tag.

A phone microphone needs HTTPS, so live listening on a phone works only on a deployed `https://` address. On `localhost` a laptop microphone works.

## Environment variables

Copy `.env.example` to `.env` and fill in what you have. Every variable is optional. `.env` is git-ignored; never commit real keys.

| Variable | Used for | Without it |
|---|---|---|
| `SARVAM_API_KEY` | Live speech recognition (Sarvam `saaras:v4` streaming), Indian-language voice (`bulbul:v3`), and translation of the family's words into English for the console (`mayura:v1`) | Buttons instead of listening, the device's own voice, no English line in the console |
| `ELEVENLABS_API_KEY` | English voice for the coach's lines, on the server and in voice packs (`npm run voices`) | English uses Sarvam |
| `CONSOLE_PIN` | PIN for the 108 console | Demo PIN `108108`, shown on the login screen |
| `COOKIE_SECRET` | Signs the console login cookie | A random secret each start, so console logins reset on restart |
| `PUBLIC_URL` | Public `https://` address used in report links and QR codes; also marks cookies secure | Links use the address the request came in on |
| `RETENTION_HOURS` | How long sessions are kept | 24 hours |
| `PORT` | Host port for `docker compose` | 8080 |

API keys stay on the server. The browser streams microphone audio to Naadi's own server, which forwards it to Sarvam; no key is ever sent to the phone.

## What happens in a session

1. **Check.** Naadi greets in Hindi and English, or in the language picked on the home screen, and asks: *Tap their shoulders and shout their name. Are they responding?* Then: *Are they breathing normally?* "Not sure" counts as no, as in telephone-CPR guidance. If nobody answers, Naadi asks again and then assumes the worst rather than waiting.
2. **Alert.** When the person is unresponsive and not breathing normally, Naadi raises the alert with the phone's location (rounded to about a metre) and tells the rescuer to get someone to call 108.
3. **Position.** *Phone on the floor, speaker up. Heel of your hand on the centre of the chest.*
4. **Push.** The beat starts at 110 per minute and does not stop until a confirmed "they're breathing" or "the ambulance is here". The orb on screen pulses with every beat for noisy rooms and for people who are hard of hearing. Every 18 seconds Naadi encourages, every 2 minutes it suggests switching rescuers, and "my arms hurt" gets *switch now if someone can, otherwise keep going*. Naadi's voice lowers the beat while it talks but never pauses it.
5. **Handover.** "Ambulance is here" is confirmed, the beat stops, and Naadi reads a short English summary for the paramedic: when the person was found unresponsive and not breathing, when compressions started, total CPR time, how often a rescuer change was prompted, and when breathing returned or the crew arrived. The same report opens from a QR code on screen or a one-tap share link.

The language is picked up from what the rescuer says. Answers are understood in eight languages, including mixed speech such as Hinglish and Tanglish.

### What the 108 console shows

- Every live and recent session on a dark map, with a pin per location
- Status in words (*Checking breathing*, *CPR running*), the CPR timer and switch count
- The family's words in their own script, with the English translation under each line
- Location with accuracy and an *Open in Maps* link
- A warning when a phone stops checking in for 45 seconds, so the dispatcher knows to call back

The console is a simulation of what a 108 dispatcher could see. It is not connected to any real 108 system.

## Design choices that matter in an emergency

- **The beat is a clock, not AI.** A scheduled audio metronome keeps 110 per minute with under 10 ms of drift over ten minutes, tested. No model decides anything during CPR. AI handles listening, language and translation.
- **The flow is a small state machine.** Every step, timer and spoken line comes from a pure function in `packages/core`. A randomised test runs 3,000 sessions and checks that once compressions start, the beat only stops on a confirmed "breathing" or "ambulance".
- **It degrades instead of failing.** No keys, no microphone permission, no voice for a language on the device, or a dropped connection: Naadi falls back to buttons, on-screen text and a local event queue that syncs when the signal returns. The screen stays awake during a session.
- **Nothing guessed in the handover.** The report states only what the app saw: times, durations and prompts. It makes no claim about compression depth or quality.
- **Privacy.** Each session has an unguessable link. The public report never shows location. Sessions are deleted after 24 hours by default.

## Languages

Naadi speaks and understands Hindi, English, Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi. Every spoken line is written per language in `packages/core/src/lines.ts`, not machine-translated at run time. Hindi, English, Tamil and Telugu are the hero languages, checked line by line for the demo; see `docs/LANGUAGE_REVIEW.md`.

## Project layout

```
packages/core     Coaching state machine, beat clock, spoken lines, answer matching, handover (TypeScript, no dependencies)
apps/server       Fastify server: sessions, console with live stream, report and QR, Sarvam speech proxy and translation
apps/web          React PWA: home, coach, 108 console, report
Dockerfile        Two-stage build; the runtime image holds only the built app and server dependencies
docker-compose.yml
```

## Deploy

The repo is one service: the Dockerfile builds the app and the server together. On Railway, deploy the repo root as a single service with the Dockerfile builder and health check path `/api/health`. Set `PORT=8080`, generate a domain on port 8080 and set `PUBLIC_URL` to that https address. Any host that runs a Dockerfile and allows WebSockets works the same way.

## Develop

Needs Node 22.

```bash
npm install
npm run dev:server        # API on :8080
npm run dev:web           # app on :5173, proxies /api to :8080
npm test                  # core and server tests
npm run typecheck
npm run build && npm start
npm run voices            # regenerate the recorded voice packs (needs SARVAM_API_KEY; ELEVENLABS_API_KEY for English)
```

Voice packs are optional. `npm run voices` records every line into `apps/web/public/audio`, and the app then plays those files before asking the server, so a build with packs speaks naturally with no keys at all. A language is used only when all its lines are recorded. If a line takes more than about two seconds to arrive, the phone's own voice reads it so the rescuer is never kept waiting.

## Stack

TypeScript throughout. React 19 and Vite 7 for the app, Web Audio for the beat, an AudioWorklet for microphone capture, Leaflet with OpenStreetMap tiles (no key needed) for the console map. Fastify 5 on Node 22 for the server, with WebSockets for speech streaming and Server-Sent Events for the live console. Sarvam AI for speech recognition, Indian-language voices and translation; ElevenLabs for English voice.
