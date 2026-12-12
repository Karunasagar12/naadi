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

New on 29 Nov: the handover summary and the report page labels in Hindi, Tamil and Telugu (`HANDOVER_UI` and the family lines in `packages/core/src/handover.ts`). The crew still reads and hears English; the family-language lines sit beside it. Written, not yet read by a native speaker. Also on 29 Nov: the listening words for a bare "they're here" (`ARRIVED`) now only answer the "has the ambulance team taken over?" question, and arrival needs the crew named (ambulance, doctor, team) or the button.

New for issue #2 (not yet read by a native speaker; written by the build team):
- Changed spoken line, all 8 languages: `CONFIRM_AMBULANCE` now asks for words that name the ambulance ("the ambulance is here", एम्बुलेंस आ गई, ஆம்புலன்ஸ் வந்துடுச்சு, అంబులెన్స్ వచ్చింది, ಆಂಬ್ಯುಲೆನ್ಸ್ ಬಂತು, ആംബുലൻസ് വന്നു, অ্যাম্বুলেন্স এসেছে, अ‍ॅम्ब्युलन्स आली) instead of a bare "they are here", because a bare "they are here" or "Papa aa gaye" no longer confirms the ambulance. The Tamil demo script line is changed the same way (`packages/core/src/demo.ts`). The changed line is voiced fresh on first use.
- New listening words (Hindi, Tamil, Telugu), all unreviewed. They only make a breathing report give NOT_BREATHING or UNSURE, or count as a question or tag question, so they can only keep CPR going: hi `kabhi kabhi` / कभी कभी / `kabhi`, `awaaz` / आवाज, `hichki` / हिचकी, `jaisi` / `jaisa` / जैसी / जैसा; ta `sathama` / `satham` / சத்தமா / சத்தம், `ninaikiren` / `nenaikiren` / நினைக்கிறேன் / நெனைக்கிறேன், `paarunga` / பாருங்க, `thaane` / தானே, and the question ending "-lla"; te `sabdam` / శబ్దం, `appudappudu` / అప్పుడప్పుడు, `emo` / ఏమో, `kada` / కదా, `chuste` / చూస్తే. Question ending "-aa" in Tamil and Telugu script also stops a "yes" from counting.
- New Hindi breathing forms: `saans le raha`, `saans chal rahi`, `saans chal raha`, `saans chal rahe` and the Devanagari forms साँस/सांस ले रहा, चल रही, चल रहा, चल रहे.
- Added after review of PR #19 (also unreviewed, only ever make a breathing report give NOT_BREATHING or no match): Hindi abnormal-breathing words `ulti` / उल्टी, `ukhdi` / उखड़ी, `atak` / अटक, `ghar ghar` / घर घर, `ghurghur`, `kharate` / खर्राटे, `tez` / तेज, `jhatke` / झटके, `lambi` / लंबी, `zor` / जोर, `haanf` / हांफ, `muh khol` / मुँह खोल, `machine` / मशीन; Tamil negations `varala` / வரல / வரலை / வரவில்லை; question words and tag questions `na` / ना, `kada` / కదా, `thaane` / தானே, `illaya` / இல்லையா and the Tamil/Telugu "-aa" and Tamil "-lla" endings on the last word; kinship words that end in the same vowel sign and are not questions (அப்பா, அம்மா, తాతా and similar).
