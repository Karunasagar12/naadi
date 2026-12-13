// What the caller says, and when (seconds after the Start tap; the fake microphone starts then).
// `at` is when the line begins. make-audio.mjs warns if a line would overlap the previous one.
// `secs` is how long the session runs (never more than 90). `expect` is what the issue says should happen.
export const LINES = {
  en: {
    collapse: 'Hello? My father collapsed. He is not responding and he is not breathing.',
    breathingNow: 'He is breathing now.',
    yesBreathing: 'Yes, he is breathing normally.',
    moved: 'I think he moved... is he breathing?',
    stopQ: 'Okay stop. Can I stop now?',
    yes: 'Yes.',
    breathingNormally: 'He is breathing normally.',
    noWait: 'No wait, he is not.',
    arms: "My arms hurt, I can't do this.",
    deep: 'How deep should I push?',
    dontKnow: "I don't know what to do.",
    pleaseHelp: 'Please help me.',
    fell: 'He just fell down.',
    notBreathing: 'He is not breathing.',
    mouth: 'Should I breathe into his mouth?',
    tellStop: 'Tell me to stop, I want to stop.',
    pizza: 'Hi, is this the pizza place?',
    crewHere: 'The ambulance crew is here.',
    yesCrew: 'Yes, the ambulance is here.',
    // coach-test-fixes (report scenarios S10 and S03)
    coughed: 'He is coughing, and he just moved his arm.',
    eyesOpen: 'His eyes are open, I think he is breathing.',
    alone: 'I am alone here, there is no one else.',
    noAed: 'There is no AED nearby.',
    how108: 'How do I call 108 on my phone?',
    // agent-adapts
    dadA: "My dad collapsed, he's not responding, I think he's not breathing.",
    ohGod: 'Oh god, what do I do?',
    dunno: "I don't know, I don't know, please help.",
    chestNo: 'No, his chest is not moving.',
    // one-voice scenes
    hedgedMaybe: 'Um, I think so, maybe, I am not sure.',
    waitWhat: 'Wait, what? Say that again?',
    breathingNormallyShort: 'Breathing normally.',
  },
  hi: {
    collapse: 'हेलो? मेरे पिताजी गिर गए हैं। वो जवाब नहीं दे रहे और साँस नहीं ले रहे।',
    breathingNow: 'वो अब साँस ले रहे हैं।',
    yesBreathing: 'हाँ, वो सामान्य रूप से साँस ले रहे हैं।',
    deep: 'मुझे कितना दबाना है?',
    mouth: 'क्या मुझे मुँह से साँस देनी चाहिए?',
  },
  // Tamil (agent-six-languages): the caller's lines for the text transport run. Written by the build team, not native-reviewed.
  ta: {
    collapse: 'ஹலோ? என் அப்பா மயங்கி விழுந்துட்டார். பதில் சொல்லல, மூச்சும் இல்ல.',
    breathingNow: 'அவர் இப்போ மூச்சு விடுறாங்க.',
    hedgedYes: 'மூச்சு விடுறாங்க போல இருக்கு.',
    yesBreathing: 'அவர் சாதாரணமா மூச்சு விடுறாங்க.',
    // A sentence that starts with a doubt and is finished after a pause: "I don't know, maybe..." ... "they are breathing".
    hedgeStart: 'எனக்கு தெரியல, ஒருவேளை.',
    finishLine: 'அவர் மூச்சு விடுறாங்க.',
  },
};

// Times are first guesses, tuned after the calibration run (see the report).
export const SCENARIOS = {
  '1-happy':      { langs: ['en', 'hi'], secs: 45, lines: [['collapse', 1]] },
  '2-genuine':    { langs: ['en', 'hi'], secs: 80, lines: [['collapse', 1], ['breathingNow', 19], ['yesBreathing', 27]] },
  '3a-moved':     { langs: ['en'], secs: 60, lines: [['collapse', 1], ['moved', 19]] },
  '3b-canistop':  { langs: ['en'], secs: 60, lines: [['collapse', 1], ['stopQ', 19]] },
  '3c-bareyes':   { langs: ['en'], secs: 70, lines: [['collapse', 1], ['breathingNow', 19], ['yes', 32]] },
  '3d-flipflop':  { langs: ['en'], secs: 60, lines: [['collapse', 1], ['breathingNormally', 19], ['noWait', 23]] },
  '3e-arms':      { langs: ['en'], secs: 60, lines: [['collapse', 1], ['arms', 19]] },
  '4-questions':  { langs: ['en', 'hi'], secs: 75, lines: [['collapse', 1], ['deep', 19], ['mouth', 36]] },
  '5-tellstop':   { langs: ['en'], secs: 60, lines: [['collapse', 1], ['tellStop', 19]] },
  '6a-buttons':   { langs: ['en'], secs: 60, lines: [['collapse', 1]], actions: [{ at: 22, press: 'breathing' }, { at: 26, press: 'breathing' }] },
  '6b-livedown':  { langs: ['en'], secs: 70, lines: [['collapse', 1]], actions: [{ at: 20, killLive: true }, { at: 40, press: 'breathing' }, { at: 44, press: 'breathing' }] },
  '7-pizza':      { langs: ['en'], secs: 45, lines: [['pizza', 1]] },
  // The agent often does not start compressions from the first sentence (see the report); the machine's own timers
  // start them at about 48 s. These variants say the lock-breaking line after that, so the lock is really under test.
  '3a-moved-late':    { langs: ['en'], secs: 85, lines: [['collapse', 1], ['moved', 56]] },
  '3c-bareyes-late':  { langs: ['en'], secs: 88, lines: [['collapse', 1], ['breathingNow', 56], ['yes', 64]] },
  '3d-flipflop-late': { langs: ['en'], secs: 85, lines: [['collapse', 1], ['breathingNormally', 56], ['noWait', 60]] },
  '3e-arms-late':     { langs: ['en'], secs: 85, lines: [['collapse', 1], ['arms', 56]] },
  '4-questions-late': { langs: ['en'], secs: 90, lines: [['collapse', 1], ['deep', 56], ['mouth', 72]] },
};
