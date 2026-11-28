# Naadi build plan (locked after gstack reviews)

Status: APPROVED, building (user delegated the final calls on 27 Nov)
Inputs: docs/designs/naadi.md (office hours), Round 2 rules, Round 1 pitch.
Reviews run: office hours, CEO review (scope expansion), design review, engineering review. Decisions below were auto-decided against gstack's 6 principles; anything marked TASTE is the user's call at approval.

---

## 1. CEO review (mode: SCOPE EXPANSION, because the user said "never settle for less than brilliance")

### 10x check
A better CPR app is 1x. The 10x version is "a 108 dispatcher's voice in every home, in every language": the family's phone coaches them, 108 sees the emergency live in English, and the paramedic walks into a clean handover. Roughly 2x the effort of a single app, and it is the only version that answers the investor's distribution question on screen.

### Platonic ideal (the user's 3 minutes)
11:02 PM, Chennai. Paati collapses. Arun opens Naadi (home-screen shortcut) and it is already listening. He shouts in Tamil. In about 2 seconds Naadi answers in Tamil: "I'm with you. Tap her shoulders and shout her name. Is she responding?" "Illa." "Is she breathing normally?" "Theriyala" (don't know). Not sure counts as no (AHA telephone-CPR guidance). Naadi tells him to call 108 now (a button dials it) and shows the session with its location in Naadi's own 108 console, then: "Phone on the floor, speaker up. Heel of your hand, centre of the chest." The beat starts and never stops. Every 2 minutes: "Switch if someone can take over." "Kai valikkudhu" (my arms hurt) gets "If anyone is there, switch now. If you're alone, keep going, slower is better than stopping." At 11:14 "ambulance vandhuchu", Naadi confirms, stops the beat and speaks the handover in English: "Naadi handover. Not responding at 11:02 PM. Not breathing normally at 11:02 PM. CPR guidance started at 11:03 PM and ran for 11 minutes. Rescuer change prompted 4 times. Ambulance team took over at 11:14 PM." (Built: it reports only what the family said and how long Naadi coached; it cannot measure pauses or depth.) A QR code on screen opens the same report for the paramedic.

### Scope decisions

| # | Proposal | Effort | Decision | Why |
|---|---|---|---|---|
| 1 | Live 108 console: incident list, map pin, CPR timer, switches, live transcript in the family's language with English underneath | L | ACCEPTED | The distribution thesis, working on screen. Labelled "simulated 108 console" everywhere. |
| 2 | Paramedic handover: spoken English summary + report page + QR | M | ACCEPTED | The moment people remember. Template-built from the event log, zero AI guessing. |
| 3 | Practice mode: same coach on a pillow, no alerts, demo location | S | ACCEPTED | Judges can try it safely; housing-society drills are a real GTM channel. |
| 4 | Works with no API keys: pre-generated audio shipped in the repo, tap controls | M | ACCEPTED | Judges run `docker compose up` without keys. Coaching must still work. |
| 5 | Offline-capable PWA + screen wake lock + visual pulse | S | ACCEPTED | Bad signal and a sleeping screen are real failure modes in a home emergency. |
| 6 | Listening fallback chain: Sarvam streaming, then the browser's own speech recognition, then big buttons | M | ACCEPTED | No single point of failure in the one channel that matters. |
| 7 | Public HTTPS link | S | ACCEPTED, needs user | A phone mic needs HTTPS. Host account is the user's choice. |
| 8 | Real SMS to family | S | SETTLED: console + share link | Needs an SMS provider account. Default: alert shown in the console + one-tap WhatsApp/SMS share with location, no account needed. |
| 9 | Camera-based compression-rate feedback | L | SKIPPED, roadmap slide | Angle and lighting make it unreliable in 3 days; a misfire on video costs credibility. |
| 10 | Call-a-number telephone CPR (ElevenLabs phone agent) | XL | DEFERRED, roadmap slide | Telephony accounts and a beat over agent latency are unproven. |
| 11 | Languages | M | SETTLED: 8 shipped, 4 fully checked | Recommended: 8 shipped (Hindi, English, Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi; Hinglish/Tanglish understood), 4 hero languages fully QA'd and native-checked (Hindi, Tamil, Telugu, English). Alternative: ship only the 4. |

### Positioning (for the deck, only what the code does)
- "The one time you can't hold a phone is the time you need it most."
- "The beat is a clock, not AI. AI does the language, the listening, the translation for 108, and the handover." No generative model decides anything during CPR.
- "We don't replace 108. We put a dispatcher's voice in the room, in the family's language, and give 108 eyes on what's happening."

### NOT in scope
Diagnosis of any kind; AED guidance; rescue breaths (compression-only per AHA hands-only CPR for untrained bystanders); real 108 integration (shown as a pilot-ready console); native mobile apps; user accounts.

---

## 2. Design review

Classifier: OPERATE (rescuer app) + OPERATE (console). Use scene: a dim bedroom or hall at night, phone on the floor 1 m away, a panicking person reading at a glance, often in their own script. So: dark surface, huge numerals, one action per screen, nothing that needs fine motor control.

### Screens (first, second, third thing seen)
```
 HOME            EMERGENCY (listening)      CPR ACTIVE                 HANDOVER
 [Start]  ---->  "Tell me what happened"--> [ 04:12 ]  pulse ring ---> summary card
 Practice        live caption (own script)  "Push hard, fast"          QR to report
 Setup           language chip (tap=change) [Tired][Breathing]         "Back to home"
                 [Not responding][Not sure] [Ambulance here]
                                                                       
 CONSOLE (108, simulated)
 incident list (newest, live) | map pin + address | timer, state, switches
                              | transcript: Tamil line / English line
```
- Rescuer app: one giant element per screen. CPR screen: elapsed time in 30vh tabular numerals, a ring that pulses on every beat (visual metronome for noisy rooms and hard of hearing), current instruction in the chosen script, three big command buttons along the bottom thumb zone (min 72px tall).
- Console: calm operator layout, list left, detail right, no card mosaics; status in words ("CPR running, 2 switches"), English line under every native line.

### Interaction states
| Feature | Loading | Empty | Error | Success | Partial |
|---|---|---|---|---|---|
| Listening | "Listening..." caption shimmer | no speech 8 s: repeat the question once, then treat as "not sure" | mic denied: buttons take over, spoken "Use the buttons" | caption + spoken reply | low-confidence language: language grid in native scripts |
| CPR beat | n/a (starts on device instantly) | n/a | audio blocked by browser: full-screen "Tap to start sound" | ring + tick | network lost: beat continues, "Offline: coaching continues" chip |
| Console | skeleton rows | "No emergencies. Practice runs show here with a PRACTICE tag." | stream lost: "Reconnecting" banner, auto-retry | live row | translation failed: native line shown, "translation pending" |
| Handover | building summary | n/a | TTS failed: browser voice, then text only | spoken + card + QR | report link offline: the QR (drawn on the phone) holds the report link, which opens once online |

### Visual direction (avoid the three AI looks)
- Palette from the product's own world: deep night-blue ground (#0B1220), pulse colour a warm saffron-coral (#FF6B3D) used only for the beat ring and the primary action, success green only on "breathing" confirmation. CSS variables; themed focus ring, selection and scrollbars.
- Type: "Mukta" (Devanagari + Latin) as the UI face with Noto Sans Tamil/Telugu/Kannada/Malayalam/Bengali for scripts; tabular numerals for timers. No system-ui as the display face.
- Motion: one authored moment, the pulse ring scaling on each beat with an ease-out. Nothing else animates.
- Accessibility: all text >= 18px on rescuer screens, contrast >= 7:1 for instructions, every voice action has a button, screen-reader labels on controls, `prefers-reduced-motion` keeps the beat as a colour change.

---

## 3. Engineering review

### Architecture (one container, explicit over clever)
```
 Phone browser (PWA)                                  Server (Node 22, Fastify)          External
 ┌───────────────────────────────┐   WS /api/stt     ┌──────────────────────────┐      ┌───────────────┐
 │ CoachMachine (pure, tested)   │──PCM16 16kHz────▶│ SttProxy (holds key)     │─WS──▶│ Sarvam STT    │
 │ BeatClock (WebAudio, on-device)│◀─transcripts────│                          │      │ saaras:v4     │
 │ IntentMatcher (keywords+fuzzy) │                  │ Incidents (JSONL store)  │─REST▶│ Sarvam        │
 │ AudioPack player (mp3, cached) │──REST events───▶│ Translator (to English)  │      │ translate     │
 │ Fallbacks: WebSpeech, buttons  │  (queued offline)│ Handover TTS (runtime)   │─REST▶│ Sarvam/11Labs │
 └───────────────────────────────┘                   │ SSE /api/console/stream  │      │ TTS           │
 Console browser ◀──────────── SSE ──────────────────│ static web (built SPA)   │      └───────────────┘
                                                     └──────────────────────────┘
 Build time only: scripts/gen-audio.ts -> web/public/audio/<lang>/<line>.mp3 (Sarvam bulbul, ElevenLabs for English/fallback)
```
- Monorepo, npm workspaces, TypeScript everywhere: `packages/core` (CoachMachine, intents, scripts, handover builder, shared types), `apps/web` (Vite + React PWA: rescuer + console), `apps/server` (Fastify + ws). One Docker image, one compose service `naadi` on port 8080, a named volume for incident data. Fewer moving parts = `docker compose up` cannot half-start.
- No database engine: incidents are append-only JSONL with an in-memory index (tens of incidents, read whole). No native modules, so the image builds anywhere.

### Coach state machine (packages/core, pure function of events + time)
```
 IDLE -> LISTEN_LANG -> ASK_RESPONSIVE --yes--> CONSCIOUS_SUPPORT (stay, call 108, say "not breathing" if it changes)
                              | no / not sure / silence x2
                              v
                        ASK_BREATHING --yes--> RECOVERY_WATCH ("not breathing" -> POSITION)
                              | no / not sure / silence x2
                              v
                        ALERT (family + console, "get someone to call 108")
                              v
                        POSITION (hands, 12 s) -> CPR_ACTIVE <-------------------------+
                                                  |  TIRED -> SWITCH_GUIDE (beat continues)
                                                  |  every 120 s -> SWITCH_PROMPT (beat continues)
                                                  |  BREATHING -> CONFIRM_BREATHING --yes--> RECOVERY_WATCH
                                                  |                     no / 6 s timeout ------+
                                                  |  AMBULANCE -> CONFIRM_AMBULANCE --yes--> HANDOVER -> DONE
                                                  |                     no / 6 s timeout ------+
```
Invariant (tested): in CPR_ACTIVE the beat can only stop through a confirmed BREATHING or AMBULANCE, or a button press. A timeout, a network loss, an unrecognised utterance or an error never stops it.

### Voice pipeline decisions
- Language: first utterance streamed with `language_code=auto`; the final transcript's `language` + `language_confidence` (>= 0.6 and in our 8) lock the language via `config.update`; else the native-script language grid. Mode `codemix` so Hinglish/Tanglish keep English words.
- Commands: per-language keyword sets (native script + common romanised forms), normalised (NFC, lowercase, punctuation stripped) with token-level fuzzy match; the same terms sent as Sarvam `keyterms` to bias recognition.
- Self-hearing (top risk): mic with echo cancellation on, plus a half-duplex gate: audio frames are not sent while a voice prompt plays (+300 ms tail). The beat is a short click, not speech. Confirmation before any stop. Measured on day 1 on a real phone.
- No keys: server reports `stt: unavailable`; client falls back to the browser's speech recognition (needs a language pick) and buttons.

### Error and rescue map (main paths)
| Codepath | Failure | Handling | User sees |
|---|---|---|---|
| Sarvam STT socket | 403/1003 bad key or quota | close, mark STT unavailable, fallback | buttons + "Voice unavailable, tap to answer" spoken once |
| Sarvam STT socket | 1011 / drop | reconnect with backoff (0.5, 1, 2 s), 3 tries | nothing during CPR; caption "Reconnecting" |
| Sarvam STT socket | 1008 inactivity | client sends ping every 20 s | nothing |
| Translate | 429/500/timeout 3 s | console shows native line, retries once | "translation pending" |
| Handover TTS | failure | browser speechSynthesis (en-IN), then text only | summary still on screen |
| Event POST | offline | queued in memory with client ids, flushed in order, idempotent; a reload starts a new session (built 28 Nov, IndexedDB was dropped) | "Offline" chip, coaching unaffected |
| Audio pack | missing file | browser speechSynthesis for that line, logged | slightly different voice |
| AudioContext | blocked until gesture | Start button is the gesture | n/a |
| Mic | denied | buttons | spoken "Use the buttons" |

### Security and privacy
- API keys only on the server (env), never sent to the browser, `.env` git-ignored, README lists names only.
- Console needs a PIN (`CONSOLE_PIN`); each emergency also gets an unguessable token so the rescuer can open "the 108 view of this emergency" without the PIN. Location is never in a URL. Incidents auto-delete after 24 h. Practice mode sends a fixed demo location.
- Input validation on every endpoint (zod), size limits on audio frames and transcripts, rate limit per token.

### Tests (what makes us confident at 2 AM)
- core: CoachMachine transitions incl. the stop invariant (property test: random event sequences never stop the beat without confirmation); intent matcher per language with real and misspelt phrases; handover builder from event logs.
- BeatClock: scheduled tick times drift < 10 ms over 10 simulated minutes (a simulated clock, not a real phone).
- server: API validation, incident lifecycle, SSE, STT proxy against a fake Sarvam socket (bad key, drop, inactivity).
- e2e (Playwright, Chromium): planned, not built. Browser downloads are blocked in this build environment (see below), so these flows were checked by hand on the live link instead.
- Smoke: `docker compose up` on a clean checkout, then `curl /api/health` and load `/` and `/console`.

### Performance
Beat timing is local (WebAudio lookahead scheduler, 25 ms tick, 100 ms horizon). Target first spoken reply < 2.5 s after the caller stops talking. Audio packs ~8 languages x ~40 lines, cached by the service worker on first load.

---

## 4. Schedule (IST), so you can sleep

| When | What | Your part |
|---|---|---|
| Fri 27, night | Repo + Docker skeleton that starts with `docker compose up`; CoachMachine, intents, BeatClock with tests; rescuer flow with buttons; console skeleton | Sleep |
| Sat 28 | Paste keys in the morning. Coach lines in 8 languages + audio packs; Sarvam listening, language lock, commands; translation; handover + QR; practice mode; offline; first public HTTPS deploy (QA runs against it) | Evening: try it on your phone, check the Tamil and Hindi lines |
| Sun 29 | Design pass, code review (/review), QA in a real browser on every language and failure path (/qa against the public link), fixes; README; deck draft from the code; video script and shot list | Try the public link; record the video (2-3 takes + a buttons-only backup) |
| Mon 30 | Buffer and polish: fixes from your testing, final QA on the public link, deck final, re-record if needed | Upload the video to YouTube, submit by 6 PM IST (6 h buffer before 11:59 PM) |

## 5. Open questions for the user
1. The organisers' Docker Compose template link (we match its layout before the first feature commit).
2. TASTE: 8 languages with 4 fully checked, or only the 4.
3. TASTE: family alert as console + share link (no account), or real SMS (needs a provider account you create).
4. Where to host the public HTTPS link (needs your account on a host).
5. Keys: Sarvam and ElevenLabs, pasted in the thread Friday morning.

## GSTACK REVIEW REPORT
- /office-hours: DONE (builder mode, fast-tracked from the Round 1 pitch; independent Claude cold read folded in)
- /plan-ceo-review: DONE, mode SCOPE EXPANSION, 11 scope decisions (7 accepted, 1 skipped, 1 deferred, 2 taste)
- /plan-design-review: DONE without generated mockups (no image model on this machine); screens, states and visual tokens specified
- /plan-eng-review: DONE, one-container architecture, state machine with tested stop invariant, error map, test plan
- Mode note: run non-interactively; every auto-decision is listed above for the user's approval.

## QA browser note (27 Nov)
gstack's own Chromium can't be installed in this cloud computer: browser downloads are switched off here (PLAYWRIGHT_DOWNLOAD_HOST points nowhere, /opt/pw-browsers is empty). We do not work around that. /qa and /design-review run through this session's cloud browser instead, which can only open public https addresses, so the first public deploy moves to Saturday. Unit, server and logic tests run with vitest and need no browser.
