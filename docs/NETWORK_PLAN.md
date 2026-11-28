<!-- /autoplan restore point: "/home/user/naadi/.gstack/tmp/autoplan/main-autoplan-restore-20261128-104453.md" -->
## Implementation plan
# Naadi v2: one voice, an entire rescue network (draft for gstack review)

Status: REVIEWED 28 Nov (gstack CEO review + eng/DX review, auto-decided). Build order and gates below supersede the scope table.
Deadline: Mon 30 Nov 11:59 PM IST, target 6 PM IST. About 48 working hours from Sat 4:30 PM.
User direction (28 Nov): be ambitious; switch voice and listening to ElevenLabs (user has credits); plan with gstack, then build.

## The thesis
Naadi v1 is a voice-first CPR coach with a simulated 108 console. v2 makes the same incident drive five sides at once:
the family, the 108 operator, nearby trained responders, the ambulance crew and the receiving hospital.
Voice is the way in; the shared incident is the product; the CPR beat stays a clock, not AI.

Positioning (honest): a multilingual, voice-native, low-connectivity coordination layer that plugs into 108/112,
not a replacement. GoodSAM is the international benchmark (responder alerts, AED registry); India's 112 ERSS does
intake and dispatch. Naadi's wedge: the family's own language, hands-free guidance, and one timeline everyone shares.

## What exists today (keep, don't rewrite)
- packages/core: deterministic state machine (machine.ts), intents by keyword per language, fixed lines in 8 languages, handover builder. 67 tests.
- apps/server (Fastify): incidents in an append-only JSONL store, idempotent event batches, SSE console stream, voice cache, STT socket proxy (Sarvam), report + QR.
- apps/web: Home, Coach, Console (PIN 108108), Report, SelfTest. Offline queue, wake lock, device-voice fallback.
- Deployed on Railway; each deploy wipes data/ (incidents and voice cache).

## Scope (proposed)

| # | Piece | Effort | Notes |
|---|---|---|---|
| 1 | Voices on ElevenLabs for all 8 languages | S | `eleven_v4` covers hi, ta, te, kn, ml, bn, mr, en. One Indian multilingual voice picked from the account. Same disk cache. Sarvam TTS removed from the default path. |
| 2 | Listening on ElevenLabs Scribe live | M | Server proxies `wss://api.elevenlabs.io/v1/speech-to-text/realtime` (model `scribe_v3_live`), key stays server-side, auto language detection, keyterms from the intent lexicon. Same client socket contract, so the coach doesn't change. |
| 3 | "Tell me what happened" intake | M | First utterance in free speech. Deterministic fact extraction (collapsed, not responding, not breathing, unsure) per language from the lexicon; known facts skip the matching questions. Nothing generative decides guidance. |
| 4 | Responder side `/responder` | M | Seeded trained responders (nurse, doctor, first-aid volunteer, security guard) placed around the incident. Alert -> Accept/Decline -> simulated approach with ETA -> Arrived. Family hears "A trained nurse is 3 minutes away" in their language. |
| 5 | Ambulance side `/ambulance` | M | Crew phone view: patient status, time since collapse, CPR so far, responder status, simulated route ETA. "Arrived" ends the rescue on the family phone and plays the handover. |
| 6 | Hospital side `/hospital` | M | ED board: incoming patients with pre-arrival briefing built from the event log, ETA, Acknowledge "Team ready", which shows on every other side. |
| 7 | 108 copilot in `/console` | M | Incident summary from events, suggested actions (send ambulance, alert responders, pre-alert hospital) that the operator approves. Live transcript with English under each line. |
| 8 | Judge demo `/demo` | S | Five panes on one screen, one tap runs a scripted Tamil rescue end to end; also the video's single take. |
| 9 | Deck and README rewrite | M | "One voice. An entire rescue network." CPR as the wedge, five sides, GoodSAM/112 positioning, institution business model (gated communities first), honest limits. |

### Not in scope (roadmap slide)
More emergencies (choking, stroke, bleeding), real SMS/push to real people, real 108/hospital integrations, AED registry data, native apps, accounts.

## Verified on 28 Nov (live, through the user's ElevenLabs account)
- `eleven_v4` spoke the Tamil START line with library voice "Nila" (native Tamil, female) in 7.4 s and the Telugu ASK_BREATHING line with "Madhavi" (native Telugu, female) in 7.0 s. About 90 to 100 credits per line.
- Scribe transcribed both clips back word for word (batch `eleven_scribe_v1`). Live `scribe_v3_live` on a real phone mic is not yet tested.
- So: a native voice per language (voice id per language in config), not one multilingual voice.
- Docs (models page, read 28 Nov): `eleven_v4` lists all 8 languages; Scribe v3 Live is at `wss://api.elevenlabs.io/v1/speech-to-text/realtime` with `model_id` as a query parameter, auto language detection, keyterms; "Scribe does not translate".

## Open questions for the user
- Translation of free speech for 108/hospital: ElevenLabs does not translate text. Options: Sarvam (needs credit), or a key the user has (OpenAI/Anthropic/Google). Fallback: show the native line plus the English meaning of the matched intent, "translation pending" otherwise.

## Risks
- Scribe live message protocol differs from Sarvam's; read the API reference before coding the proxy.
- New spoken lines (responder/hospital updates) need 8 translations; hero four checked, others flagged.
- Railway wipes the voice cache each deploy: warm hero languages after deploy, and ElevenLabs characters are the user's credits (fixed lines only, about 30 lines x 8 languages).
- Demo with five live panes must not depend on WebSockets for the staff views (SSE only), and must stay usable with no mic.
## Reviewed build order (28 Nov, supersedes the table where they differ)

Decisions:
- Voice: a native ElevenLabs voice per language on eleven_v4 (done, 25dbbf3). Warm-up is opt-in because Railway wipes the cache each deploy; ask the user for a Railway volume at the data dir so lines are paid for once.
- Translation: no new vendor. The 108 and hospital views show the family's own words plus a deterministic English gloss of the matched intent or fact, labelled as such. Sarvam translation is used only if its key works.
- Safety: no network event stops the beat. Crew "Arrived" goes through the existing CONFIRM_AMBULANCE step. New spoken network lines are fixed phrases with no numbers; minutes show on screen only.
- Copilot: deterministic rules plus operator Approve. No model decides anything.
- /demo is the video's single take: one page, one SSE stream, five pane components, a server-side Tamil scenario runner. Built second, not last.
- Intake shrinks to a fact extractor (core/intake.ts) feeding an INTAKE event that can only skip toward CPR.

Gates:
- G0 (Sat night): Scribe v3 realtime proxy (apps/server/src/scribe.ts) behind the same client socket contract; Tamil voice in and voice out on the founder's phone.
- G1 (Sun morning): network spine. Server-only event kinds intake/responder/ambulance/hospital/copilot, core/network.ts reducer, staff SSE stream and act route, family SSE downlink, sim + copilot rules, fixed network lines. Property test: no event sequence stops the beat without confirmation.
- G2 (Sun evening): /demo five panes, scenario runner; one-tap Tamil run works 3 times in a row on the deployed link.
- G3 (Sun night): intake; standalone /responder, /ambulance, /hospital routes wrapping the same panes.
- G4 (Mon midday): deck and README checked against code; record; deploy freeze while recording.

Drop first if late: standalone routes, hospital as its own pane, intake, responder decoys, copilot suggestions (become plain buttons). Never dropped: G0, G2, deck.

## Review record
- CEO review (subagent, plan-ceo-review criteria): accepted the five-sided premise; challenged runtime TTS warm-up, remote Arrived stopping CPR, /demo built last, spoken numbers. All four adopted above.
- Eng/DX review (subagent, plan-eng-review criteria): Scribe protocol read from the API reference (input_audio_chunk base64 JSON, session_started, partial_transcript, committed_transcript(_with_timestamps), error types; xi-api-key header; commit_strategy=vad). Proxy design, data model, tests and env vars adopted above.
- Design review skipped by the scanner (uiRequired=false); the existing pulse-instrument design system carries over to new panes.
- Codex outside voice not run (not available here).
