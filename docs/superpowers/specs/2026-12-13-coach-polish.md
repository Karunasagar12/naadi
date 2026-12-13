# Agent coach polish: faster stop, count at Start, voice back after a stop (13 Dec)

Branch `coach-polish`, from `origin/main` after the phone line (#39). Three changes, each test first. What a run showed is in the last section; nothing here was tried on a real phone.

## 1. Faster stop

Where the time went (Rehearsal 3 logs, genuine breathing stop, English, from the caller finishing "He is breathing now" to the stop): the backend model's own `ask_stop_confirmation` about 2.6 s later, a wait of about 2 s behind a clip already playing, a confirming clip of about 8 s (English) or 10 s (Hindi), then the reply and its evaluation. About 21 s in all (Hindi 22 to 27 s).

What changed, and what did not:

- **The server asks the question itself.** During compressions, a completed caller utterance that the keyword matcher reads as breathing or as the crew (the matcher the fallback already uses; hedged sentences are skipped) makes the server call `ask_stop_confirmation` through the gate at once. Two caller utterances less than 3 s apart are read together, because Live often splits a sentence ("He is" ... "breathing now", seen in a real run). Not on a phone call. The backend model can still ask; its later ask is refused as the phase has moved on. The keyword fallback's timer for that utterance is cleared.
- **Shorter questions, new lines.** `ASK_STOP_BREATHING` and `ASK_STOP_CREW` in `packages/core/src/lines.ts`, used by the agent coach for every confirming question it plays (also one raised by a button or the network). `CONFIRM_BREATHING` and `CONFIRM_AMBULANCE` are unchanged, so the old coach and the phone line keep their wording. English and Hindi have new text; the other six languages carry the long text until a short one is written and reviewed. Hindi is not yet reviewed by a native speaker (`docs/LANGUAGE_REVIEW.md`). Lines are voiced on first use only; the cache was not warmed.
  - en: "Keep pushing. Normal breathing? Say: breathing normally." / "Keep pushing. Has help arrived? Say: ambulance is here." (clip 4.9 s; the old one was 8.1 s)
  - hi: "दबाते रहिए। क्या अब साँस ठीक चल रही है? हाँ तो कहिए: साँस ले रहे हैं।" / "दबाते रहिए। अगर बचाव दल पहुँच गया है, तो कहिए: एम्बुलेंस आ गई।" (clip about 7 s; the old one was about 10 s)
  - The wording was chosen against two measures, not by feel. The Decisions model must still answer a clear yes at 0.75 or more for natural replies (checked with `scripts/rehearsal/reply-check.mts`; a "say X if" phrasing scored 0.64 to 0.73 in Hindi and was dropped), and a natural reply must stay under the server's echo bar (half of the question's words), while the question heard back must be over it (a test in `packages/core/test/lines.confirm.test.ts`). The echo rule itself is not changed.
- **Not changed:** the gate, the evidence rules, the 12 s TTL, `echo_of_question`, the 0.75 confidence bar, "the question is always the recorded clip and counts as played only on `clip-ended`". The confirming clip still goes to the front of the queue but never interrupts a clip that is already playing.

## 2. The count and the first instruction at Start

On `/coach2`, the Start tap now switches to the push screen, starts the spoken count (the existing one; no tick, no pulse) and plays the recorded `START` instruction at once, before the Live session exists. The offer to the server carries `cprRunning: true`; the session then starts with `START` and `start_compressions` through the gate (ledger: "Start tapped: compressions were already running on the phone"), says none of the opening lines (the phone said its own), and tells the voice compressions are running. Until the server's first counting state arrives, its opening states do not take the count away from the screen; a stop it shows is believed.

If the agent never connects, the screen stays with the local count and the buttons (the existing "stay" rule once compressions have started) instead of going back to `/coach`. Before this change that case sent the caller to the start of `/coach`. A page opened from a call link does none of this: it joins a call already under way.

## 3. Voice back after a stop

Two parts. The browser's mute is now ended by the server: an accepted stop (or a button stop) sends a new `unmute` event, and `VoiceMuter.release()` ends the mute window at once (a clip still playing keeps it muted until it ends; a call link's hold stays). Tests on both sides (`agent-session.test.ts`, `voice-mute.test.ts`, `agent-client.test.ts`). A lost sideband keeps its own long mute: no `unmute` after it.

Found while measuring: the silence was sized for a 4 s question from the clip's start, so it ended before the reply window did when the clip was longer (the Hindi voice spoke in the middle of the window in one run and its words tripped the voice guard). The mute is now extended from the clip's real end over the 7 s confirm window, so the contract still only extends.

## Rehearsal (3 scenes, real Live, real Chromium)

Same harness as Rehearsal 2 and 3 (`run2.mjs`), event-driven caller, caller replies 1.5 to 3 s after the question ends. Third pass, final build. Times are seconds on the run's clock (Start tap = 0). "Say" is the recorded caller line; the recording has about 0.3 s of lead-in and trailing silence, so "say end" is a little late and "from say end" is a slight under-estimate of the time from the caller's last word.

| Scene | Count at | Live audio at | Say start / end | Question asked | Question ended | Reply starts | Stop | From say start | From say end |
|---|---|---|---|---|---|---|---|---|---|
| breathing stop, en | 0.4 | 3.1 | 10.4 / 13.3 | 14.9 | 19.8 | 22.5 | 26.2 | 15.8 s | 12.9 s |
| crew stop, en | 0.4 | 2.6 | 10.4 / 13.3 | 14.9 | 20.0 | 22.8 | 26.6 | 16.2 s | 13.3 s |
| silent caller, en | 0.7 | 3.0 | 10.7 / 13.6 | 15.1 | 20.0 | none | none: keep-going clip at 27.0, still counting | | |
| breathing stop, hi (extra) | 0.4 | 4.9 | 10.4 / 13.4 | 14.9 | 22.0 | 24.2 | 29.8 | 19.3 s | 16.3 s |

An earlier pass (second pass, same build apart from the mute extension) gave 15.0 s and 14.9 s from say start for the two English stops. The first two English stops of the session, on the build before the short lines were voiced, took 15.8 s and 15.6 s; before any of this the same measure was 21 to 26 s (Rehearsal 3).

- **The target of under 10 s was not reached.** The saving is 6 to 9 s, but 12 to 13 s from the end of "he is breathing now" remains. Where it goes now (breathing, en): 1.5 s from the end of the sentence to the question (Live's transcript lag plus the 0.7 s quiet that closes an utterance), 4.9 s of clip, 2.5 s for the caller to begin (the harness's human pace), 3.7 s from the reply's start to the stop (the reply itself is 2 s, then the 0.7 s quiet and one Decisions call). The voice speaks about two words a second, so each word cut from the question is about half a second, and the echo bar and the "say the thing" rule set how few words are left. Not done, each with its own risk: asking from the open utterance after about 0.3 s of quiet (about 0.4 s), judging the reply before its utterance closes (about 0.7 s), a shorter or faster voice for the question (a voice-setting change for every clip).
- **Count before Live:** the count started 0.4 to 0.7 s after the tap, 2.2 to 4.5 s before the first Live audio, and the first instruction played at 0.1 s.
- **Silent caller:** the question was asked at 15.1, nothing was said, the window closed 7 s after it ended and the keep-going clip played at 27.0. No stop.
- **The mute release:** in both English stops the `unmute` event is at the stop's own second (26.2 and 26.6), 0.6 to 0.8 s before the 7.2 s window would have ended. At this reply pace the gain is under a second; it is larger when the caller replies early in the window. In the Hindi run the stop came after the window, so there was nothing to release.
- Console and page errors: 0 in all four sessions. Wrong stops: none. No keys, tokens or audio are in the repo; digests are not committed this time (the numbers above are from `scripts/rehearsal/stop-times.py`).
- A run that was cut short by the server being stopped (second pass, Hindi and the tail of the silent scene) was repeated; its numbers are not used.

## Left

- Under 10 s needs one of the three things above, or a faster-speaking voice for the two questions.
- The new Hindi lines need a native speaker. The other six languages still ask the long question.
- The wrong-number behaviour is untouched (owner decision pending).
- Nothing was tried on a real phone. The new first-use voice fetch (about 2 s the first time a line is played after a deploy) is not in these numbers.
