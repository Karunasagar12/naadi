# Language review

Naadi's spoken lines live in `packages/core/src/lines.ts`: 20 lines per language, written for each language rather than translated at run time. The words Naadi listens for live in `packages/core/src/intents.ts`, with tests in `packages/core/test/intents.test.ts`.

## How a line is checked

For each language, a native speaker reads every line aloud, as if to a frightened relative on the floor next to them, and checks:

1. **Meaning.** It says the same thing as the English line. Nothing medical is added or softened.
2. **Register.** Plain spoken language a family uses at home, not textbook or government wording. Respectful forms where the language has them.
3. **Speed.** It can be understood in one hearing. Long lines are split.
4. **Numbers and terms.** "108" and "CPR" are said the way people say them in that language.
5. **Listening.** The common ways of saying yes, no, not sure, "not breathing", "my arms hurt" and "ambulance is here", including mixed speech such as Hinglish and Tanglish, are in `intents.ts`, and a test case exists for each.

## Status

| Language | Lines | Listening words | Native read-through |
|---|---|---|---|
| English | Written | Tested | Done |
| Hindi | Written | Tested | Pending |
| Tamil | Written | Tested | Pending |
| Telugu | Written | Tested | Pending |
| Kannada | Written | Tested | Not yet |
| Malayalam | Written | Tested | Not yet |
| Bengali | Written | Tested | Not yet |
| Marathi | Written | Tested | Not yet |

Update this table when a read-through is done, with the reviewer's initials and date.

New on 28 Nov: the `SCARED` line ("You're doing the right thing. Pushing hard can't make this worse.") and its listening words ("scared", "डर लग रहा है", "பயமா இருக்கு" and so on) in all 8 languages. Written, not yet read by a native speaker in any language but English.

Also new on 28 Nov: four rescue-network lines, `RESPONDER_COMING`, `RESPONDER_HERE`, `AMBULANCE_COMING` and `HOSPITAL_READY`, spoken during CPR when a helper, the ambulance or the hospital moves. They carry no numbers on purpose (minutes show on screen only). Same status: written, not yet read by a native speaker outside English.

Changed on 28 Nov night, after two outside QA reports: `GREETING` and `ALERT` now tell the family to call 108 themselves and no longer imply Naadi sent anything; `ENCOURAGE_3` no longer says help has been called; `CONFIRM_BREATHING` and `CONFIRM_AMBULANCE` now ask for the words "breathing normally" or "they are here", because a bare yes no longer stops CPR; `ASK_BREATHING` adds "Gasping is not normal breathing." New on-screen labels: call 108, ambulance team took over, resume CPR, and the stop-session check. Written in all 8 languages, read by a native speaker in English only.

New on 12 Dec: the `NO_MATCH` line ("Sorry, I didn't catch that. Say it again, or tap a button."), spoken when speech matched nothing, and the on-screen label `listeningOff` ("Listening off. Use the buttons."), in all 8 languages. Written, not yet read by a native speaker in any language but English. No voice was generated for `NO_MATCH`; it is voiced on first use, with the phone's own voice as the fallback.

New on 29 Nov: the handover summary and the report page labels in Hindi, Tamil and Telugu (`HANDOVER_UI` and the family lines in `packages/core/src/handover.ts`). The crew still reads and hears English; the family-language lines sit beside it. Written, not yet read by a native speaker. Also on 29 Nov: the listening words for a bare "they're here" (`ARRIVED`) now only answer the "has the ambulance team taken over?" question, and arrival needs the crew named (ambulance, doctor, team) or the button.
