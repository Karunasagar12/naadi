# The agent coach in Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi: what runs, and one real Tamil run

Date: 13 Dec 2026. Branch `agent-six-languages`. This note says only what the code does today and what one scripted real run showed. Nothing here is native-reviewed or clinically reviewed.

## What runs

English and Hindi stay on GPT-Live. The six other languages have **no Live session**. For each of them `/coach2` does this:

1. The page asks `POST /api/agent/:id/text-session {lang}`. The server starts an `AgentSession` in text mode: the same machine, gate, server checks, keyword fallback, timers and ledger as a Live session.
2. The browser opens the existing speech proxy (`/api/stt`, ElevenLabs Scribe), through the original coach's `SttClient`, and only sends microphone frames. **Nothing the browser hears or measures is sent to the session: there is no route to post what the caller said.** The server's own speech proxy (`text-path.ts`, `mic-gate.ts`) forwards the real microphone to Scribe all the time (nothing is silenced) and decides from Scribe's word times on one audio clock the server keeps. The clock is by sample count, never by arrival: each frame has a position (samples since the stream began) and its capture time is `anchor + position / rate`, where the anchor is the smallest (arrival time - position / rate) seen so far, so a late burst of frames lands at its true earlier time and lost frames only make speech look earlier. Scribe's word times map to positions through a per-frame table; a Scribe reconnect empties it and the words that cannot be mapped are unbound. Let Q be the period from the moment a confirming question's clip is sent until the browser reports it ended plus 700 ms (a second question inside Q extends it; if the report never comes the session gives the clip up at 15 s; backstop 20 s). An utterance can be a reply only if **all** its words are after Q; words inside Q, before it ending, or with no word times are earliest-possible (they never answer a question). If speech was heard during Q in its last 3 s, or a segment straddles Q's end, the caller may be mid-sentence: the first utterance after Q is not a reply either, the question is asked again once, and the ledger says `spoke_during_question`. The segment is committed when Q ends so segments split there. Each period is a `mic_gate` ledger row. Incidents without a text session (English, Hindi, the original coach) are untouched.
3. The server-driven start (the Decisions "situation" check) and the server-driven stop (the Decisions "reply" check after a played confirming question) run as before. The reasoning model (`AGENT_BRAIN_MODEL`, a `/v1/responses` call per utterance) chooses tools, which go through the same code path a Live delegation's calls take: stale if the caller has spoken since, refused if the keyword fallback already took the turn, every call through the gate. Its own words are discarded.
4. Speech is only the recorded clips of `lines.ts` for that language, played by the browser through the voice cache (voiced on first use). Every line, including the opening line, is a clip; nothing else speaks. After two refused stop replies the "say it again, or tap a button" line plays.
5. The stop rule is the gate's, unchanged. What is new per language is the word lists it uses (`packages/core/src/stopwords.ts`): breathing words, crew words and markers of a guess for each of the six. All six have lists, all unreviewed (docs/LANGUAGE_REVIEW.md). Echo of the confirming question is refused in every language the same way (the question's own words from `lines.ts`).

`/coach2` goes live in these languages only when `/api/config` reports `agent`, `stt` and `voices` together. Otherwise the person goes to today's coach, as before.

## What does not run

- No spoken count in these six languages: the recorded count clips exist for English and Hindi only. The count is shown on screen.
- No phone line in these languages (the operator is English and Hindi).
- The `reasoning model` cannot say anything. A medical question the caller asks gets whatever written line the machine has (or nothing); it is not answered in words.
- A text session whose own limit (30 minutes) or idle time ended cannot be revived; the buttons keep working.
- Not tested on a phone, a real speaker or a real person.

## One audio clock, and two more real runs (13 Dec, after Codex's findings on both rounds)

Round 1 found that "when was it said" came from the browser's timing. Round 2 found that the first gate (silence during the question) was fooled by a lagging microphone socket (late frames arrived after the gate reopened and were forwarded as a new segment, bound after the question) and by a sentence that began during the question and ended after it (the doubt was silenced and the tail was a clean reply). The rule is now point 2 above. Tests: `mic-gate.test.ts`, `text-path.test.ts` (late burst, lost frames, reconnect, straddle, both earlier findings as named cases), `text-stt-proxy.test.ts` (against a stand-in for Scribe, with the Live and original-coach uses untouched), and the session tests (mid-sentence rule, re-ask, flag ends with its question).

Run `ta-during-straddle-genuine` (`scripts/rehearsal/out-ta/ta-during-straddle-genuine.ta.h2.json`, one synthetic session, seconds from the Start tap). Count on at 0.1 (Start tap). **Scene 1, a reply during the question:** "he is breathing now" said 8.12; question sent 12.13, played to 18.24; the caller answered during it at 14.14; the brain's `stop_cpr` at 20.86 was refused `reply_before_question`, compressions went on, `mic_gate` row (question open 6.8 s). **Scene 2, the straddle:** report again 31.30; question sent 35.42, played to 41.53 (Q ends 42.23); "I don't know, maybe..." begun at 41.44, before the clip ended; the rest, "they are breathing", said at 43.45 after Q; the ledger at 46.67 says `spoke_during_question`, no stop, the question is asked again (sent 46.67, played to 52.77). **Scene 3:** the genuine reply said at 54.20 and `stop_cpr` accepted at 58.80 (recovery line, count off). An earlier run (`h1`, not kept as evidence) showed a bug, now fixed with a test: the mid-sentence flag from scene 1 was still set 17 s later and was held against the next report; the flag now ends with its question's window.

## One real run, in Tamil (before the gate)

One session. Real Chromium on `/coach2?lang=ta`, caller audio from OpenAI text-to-speech (`gpt-4o-mini-tts`, voice alloy) played into the fake microphone at event-driven times (`scripts/rehearsal/run2.mjs`, scenario `ta-hedged-then-genuine`), real ElevenLabs Scribe for listening, real Decisions, real `gpt-6.3-astra`, real ElevenLabs clips. No `VOICE_WARM`, no voice cache regeneration: eleven Tamil lines were voiced on first use (1,217 characters in all). The raw redacted output is in `scripts/rehearsal/out-ta/` (`t8` is the run below, `t7` the one before it).

Times are seconds from the Start tap.

| What | t8 |
|---|---|
| Opening line (clip) starts | 0.07 |
| Caller says "my father collapsed, he is not answering, not breathing" | 1.03 to about 6.8 |
| Scribe final transcript posted | 7.68 |
| `start_compressions` accepted (the server's Decisions check) | 7.82 (0.14 s after the transcript) |
| Count shown, push step | 7.82 |
| The brain's own `start_compressions` for the same sentence | 9.54, refused `stale` (the server check had already moved the state) |
| Caller says "he is breathing now" | 15.88 to about 19.1 |
| Final transcript posted | 19.92 |
| `ask_stop_confirmation` accepted (the brain's call, 2.2 s after the transcript) | 22.09 |
| Confirming question clip starts (queued behind the 13 s position line) | 29.47 |
| Question finished playing, reported | 39.80 |
| Caller says the hedged reply "it seems he is breathing" | 41.29 |
| Final transcript | 44.60 |
| `stop_cpr` **refused**, count goes on, the question is asked again | 44.94 |
| Second question clip starts / ends | 47.25 / 57.59 |
| Caller says "he is breathing normally" | 59.59 |
| Final transcript | 63.68 |
| `stop_cpr` **accepted**, count stops, recovery line plays | 63.88 (0.2 s after the transcript) |

What it shows: the full path works with the real services in Tamil. The count started 0.14 s after the caller's first sentence was transcribed (about 6.8 s after the caller began to speak). The stop needed the question to finish playing, then a reply after it, then the Decisions check, and was accepted only on the genuine reply. Every ledger entry is in the JSON.

What it does not show, said plainly:

- **The hedged reply was refused for `low_confidence`, not `reply_is_hedged`.** Decisions said `clear_yes` at 0.7 for "it seems he is breathing", below the 0.75 bar, and that check comes first. The hedge rule in Tamil is proven by the unit tests (`packages/core/test/agent-six-languages.test.ts`, which sends hedged replies at full confidence) and by the 3,000-session invariant, not by this run.
- **The run before it (`t7`) refused the genuine reply**, also for `low_confidence`: the caller said the short "Yes, breathing" in Tamil. A later probe of Decisions on the same words gave `clear_yes` at 0.80; the in-run call scored under 0.75. The full sentence "he is breathing normally" scored 0.99 in a probe and was accepted in `t8`. So short Tamil replies sit near the bar and may need the buttons or a second try. The bar was not changed.
- **The time to the first spoken push instruction is long**: the Tamil clips are long (the opening line about 9.8 s, the position line about 13 s, the confirming question about 10 s) and they play one after another. The count is on screen at 7.8 s, but the recorded "hands on the chest" instruction starts at 16.2 s and the spoken "push hard and fast" line at 39.8 s. Stale questions waiting in the queue are dropped when compressions start (`ASK_RESPONSIVE` was in the first runs).
- (Updated after #47 merged: text sessions ask the short `ASK_STOP_*` line and use a 10 s confirm window, `TEXT_CONFIRM_MS`; the run above was before both.) The confirming question's 7 s window (`TIMINGS.confirmMs`) starts after the clip ends. Scribe finalises about 0.8 s after the caller stops, and the caller must start and finish speaking in that time. A slow, long reply can miss it (this happened with the very first, longer phrase). A real person who answers at once has about 4 s of margin.
- One spurious Scribe "speech start" (7.85 s) made the second utterance's `agoMs` 12 s, which only moves its start earlier (the safe direction). It could make a genuine reply look as if it began before the question ended and be refused; it did not here.
- It is one session with a synthetic caller, not a test of accuracy.

## Counts, for the record

- Core: 86 per-language stop tests (`agent-six-languages.test.ts`: accepted genuine, refused hedges, refused wrong thing, per language) and the randomised 3,000-session invariant now judges stops in all six, asserting at least 300 accepted stops, 100 refused hedges and 100 refused wrong words in them, with at least 100 stops judged in each language.
- Server: 54 text-session tests (six languages: start, server start, stop, hedged reply, echo of the question; the brain; the clip queue) and 9 route tests.
- Web: 15 tests for the browser side, label tables for all eight languages, and the route rule.
