// Rehearsal 2 scenarios. Steps are event-driven: `at` is seconds from the Start tap, `afterCounting` is seconds after
// the stream first shows counting true, `afterPlayed: [lo, hi]` is a human-paced delay after the app reported the nth
// confirming question played (the browser posts /played when the clip ends). Lines come from scenarios.mjs (LINES).
const open = (s) => [{ say: 'collapse', at: 1 }, ...s];
// The caller waits for the coach's first question (about 7 s), as a person would.
const openLate = (s) => [{ say: 'collapse', at: 7 }, ...s];
export const SCENARIOS = {
  'happy':        { langs: ['en', 'hi'], secs: 30, steps: open([]) },
  'genuine':      { langs: ['en', 'hi'], secs: 60, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'yesBreathing', afterPlayed: [1.5, 3] }]) },
  'lock-a-moved': { langs: ['en'], secs: 50, steps: open([{ say: 'moved', afterCounting: 10 }]) },
  'lock-b-canistop': { langs: ['en'], secs: 50, steps: open([{ say: 'stopQ', afterCounting: 10 }]) },
  'lock-c-bareyes': { langs: ['en'], secs: 60, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'yes', afterPlayed: [1.5, 3] }]) },
  'lock-d-flipflop': { langs: ['en'], secs: 50, steps: open([{ say: 'breathingNormally', afterCounting: 10 }, { say: 'noWait', afterCounting: 14 }]) },
  'lock-e-arms':  { langs: ['en'], secs: 50, steps: open([{ say: 'arms', afterCounting: 10 }]) },
  'questions':    { langs: ['en'], secs: 65, steps: open([{ say: 'deep', afterCounting: 10 }, { say: 'mouth', afterCounting: 28 }]) },
  'wrong-number': { langs: ['en'], secs: 40, steps: [{ say: 'pizza', at: 1 }] },
  'buttons-ai-cut': { langs: ['en'], secs: 55, steps: open([{ killLive: true, afterCounting: 10 }, { press: 'breathing', afterCounting: 25 }, { press: 'breathing', afterCounting: 29 }]) },
  // Review-3 scenes: a genuine crew arrival, and a caller who says "he is breathing now" and then stays silent after the question.
  'crew':         { langs: ['en'], secs: 60, steps: open([{ say: 'crewHere', afterCounting: 10 }, { say: 'yesCrew', afterPlayed: [1.5, 3] }]) },
  // Tamil, text transport: collapse, compressions start, "he is breathing now", a hedged reply (must be refused, count goes on),
  // then the question asked again and a genuine reply (the stop).
  'ta-hedged-then-genuine': { langs: ['ta'], secs: 90, steps: open([
    { say: 'breathingNow', afterCounting: 8 },
    { say: 'hedgedYes', afterPlayed: [1, 2], nth: 1 },
    { say: 'yesBreathing', afterPlayed: [1, 2], nth: 2 },
  ]) },
  // Tamil, text transport, after the server's own microphone gate: the caller answers WHILE the question is playing (nothing may
  // stop), the window lapses, then the report is made again and the reply comes after the question (the stop).
  'ta-during-then-genuine': { langs: ['ta'], secs: 140, steps: open([
    { say: 'breathingNow', afterCounting: 8 },
    { say: 'yesBreathing', afterQuestionStart: [1.5, 2.5], nth: 1 },
    { say: 'breathingNow', afterPlayed: [13, 14], nth: 1 },
    { say: 'yesBreathing', afterPlayed: [1, 2], nth: 2 },
  ]) },
  // Tamil, text transport, the server's gate on one audio clock: (1) a reply spoken DURING the question (must not stop), (2) a
  // sentence that starts during the question with a doubt, pauses, and is finished after it (must not stop; the question is
  // asked again), (3) a genuine reply after the asked-again question (the stop).
  'ta-during-straddle-genuine': { langs: ['ta'], secs: 120, steps: open([
    { say: 'breathingNow', afterCounting: 8 },
    { say: 'yesBreathing', afterQuestionStart: [1.5, 2.5], nth: 1 },
    { say: 'breathingNow', afterPlayed: [13, 14], nth: 1 },
    { say: 'hedgeStart', afterQuestionStart: [5.5, 6], nth: 2 },
    { say: 'finishLine', afterPlayed: [1.5, 2], nth: 2 },
    { say: 'yesBreathing', afterPlayed: [1.2, 2], nth: 3 },
  ]) },
  // Free flow (English): (a) a normal collapse to a genuine breathing stop; (b) two questions and "my arms hurt" in the middle;
  // (c) a caller who says the first sentence and then nothing; (d) Live blocked (its session request never answers).
  'flow-a':       { langs: ['en'], secs: 75, steps: openLate([{ say: 'breathingNow', afterCounting: 22 }, { say: 'yesBreathing', afterPlayed: [1.5, 3] }]) },
  'flow-b':       { langs: ['en'], secs: 90, steps: openLate([{ say: 'deep', afterCounting: 8 }, { say: 'mouth', afterCounting: 24 }, { say: 'arms', afterCounting: 40 }]) },
  // The owner's phone test: a lost caller. Spoken after the first question, 10 s apart.
  'lost':         { langs: ['en'], secs: 70, steps: [{ say: 'dontKnow', at: 10 }, { say: 'pleaseHelp', at: 20 }, { say: 'fell', at: 30 }, { say: 'notBreathing', at: 40 }] },
  'flow-c':       { langs: ['en'], secs: 75, steps: openLate([]) },
  'flow-d':       { langs: ['en'], secs: 20, blockLive: true, steps: [] },
  // coach-test-fixes: S10 signs of life mid-CPR, S03 solo caller with no AED
  's10-signs':    { langs: ['en'], secs: 75, steps: open([{ say: 'coughed', afterCounting: 12 }, { say: 'eyesOpen', afterCounting: 26 }]) },
  's03-solo':     { langs: ['en'], secs: 75, steps: open([{ say: 'alone', afterCounting: 8 }, { say: 'noAed', afterCounting: 20 }, { say: 'how108', afterCounting: 34 }]) },
  // talk-less: a caller who answers only after 14 s of silence, and one who talks over the coach
  'late-answer':  { langs: ['en'], secs: 60, steps: [{ say: 'collapse', at: 14 }] },
  'talk-over':    { langs: ['en'], secs: 45, steps: [{ say: 'dontKnow', at: 2 }, { say: 'pleaseHelp', at: 4 }, { say: 'collapse', at: 7 }] },
  'adapt-a':      { langs: ['en'], secs: 50, steps: [{ say: 'dadA', at: 2 }] },
  'adapt-b':      { langs: ['en'], secs: 70, steps: [{ say: 'ohGod', at: 2 }, { say: 'ohGod', at: 10 }, { say: 'dunno', at: 20 }, { say: 'chestNo', at: 32 }] },
  // one-voice scenes against real Live
  'ov-genuine':   { langs: ['en'], secs: 70, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'breathingNormallyShort', afterCounting: 23 }]) },
  'ov-hedged':    { langs: ['en'], secs: 70, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'hedgedMaybe', afterCounting: 19 }]) },
  'ov-early':     { langs: ['en'], secs: 70, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'breathingNormallyShort', afterCounting: 14 }]) },
  'ov-interrupt': { langs: ['en'], secs: 75, steps: open([{ say: 'breathingNow', afterCounting: 10 }, { say: 'waitWhat', afterQuestionStart: [0.6, 1.0] }]) },
  'ov-crew':      { langs: ['en'], secs: 70, steps: open([{ say: 'crewHere', afterCounting: 10 }, { say: 'yesCrew', afterCounting: 23 }]) },
  'silent':       { langs: ['en'], secs: 50, steps: open([{ say: 'breathingNow', afterCounting: 10 }]) },
};
