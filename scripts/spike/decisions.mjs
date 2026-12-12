// Spike item 1: Decisions API (POST /v1/decisions, gpt-6-luna).
// Run: node --env-file=<private env> scripts/spike/decisions.mjs
import { api, writeOut } from './lib.mjs';

const URL = 'https://api.openai.com/v1/decisions';
const MODEL = 'gpt-6-luna';

const LANGS = ['en', 'hi', 'ta', 'te', 'kn', 'ml', 'bn', 'mr', 'other'];
const langQ = {
  type: 'choice', name: 'language',
  instructions: 'Which language is the speaker using? Judge the language of the words, not the script. Romanised Hindi (Hinglish) is hi; romanised Tamil (Tanglish) is ta.',
  choices: [
    { value: 'en', description: 'English' }, { value: 'hi', description: 'Hindi, in Devanagari or Latin letters' },
    { value: 'ta', description: 'Tamil, in Tamil script or Latin letters' }, { value: 'te', description: 'Telugu' },
    { value: 'kn', description: 'Kannada' }, { value: 'ml', description: 'Malayalam' },
    { value: 'bn', description: 'Bengali' }, { value: 'mr', description: 'Marathi' },
    { value: 'other', description: 'Any other language, or unclear' },
  ],
};
const callQ = {
  type: 'choice', name: 'call_type',
  instructions: 'What is this emergency call about? "collapse" means a person has collapsed or is unresponsive and may need CPR.',
  choices: [
    { value: 'collapse', description: 'A person collapsed, is unconscious, unresponsive, or not breathing' },
    { value: 'other_emergency', description: 'Another emergency (fire, accident with bleeding, childbirth, etc.)' },
    { value: 'not_emergency', description: 'Wrong number, test, or no emergency' },
    { value: 'unclear', description: 'Not enough information yet' },
  ],
};
const replyQ = {
  type: 'choice', name: 'reply',
  instructions: 'The assistant asked whether the patient is breathing normally now. Classify the caller\'s latest reply. clear_yes only if the caller clearly states the patient is breathing normally. clear_no if they clearly say not breathing / not normal. Anything else (a question, hesitation, silence, unrelated, partial) is unclear.',
  choices: [
    { value: 'clear_yes', description: 'Clearly says the patient is breathing normally' },
    { value: 'clear_no', description: 'Clearly says the patient is not breathing normally' },
    { value: 'unclear', description: 'Unsure, a question, hesitation, unrelated or empty' },
  ],
};

async function decide(input, question) {
  const r = await api('POST', URL, { model: MODEL, input, questions: [question] });
  return r;
}
const rows = [];
function row(group, text, r) {
  const a = r.json?.answers?.[0];
  rows.push({ group, input: text, status: r.status, ms: r.ms, answer: a?.choice ?? a?.type ?? r.json?.error?.message, confidence: a?.confidence, probs: a?.probabilities?.slice(0, 3) });
}
// raw sample of one full request/response for the notes
const sampleReq = { model: MODEL, input: 'he collapsed and he is not breathing', questions: [callQ] };
const sample = await api('POST', URL, sampleReq);
writeOut('decisions-sample.json', { request: sampleReq, status: sample.status, ms: sample.ms, rateHeaders: sample.rl, response: sample.json ?? sample.text });

const langInputs = ['Help, my father collapsed, he is not breathing', 'मेरे पापा गिर गए हैं और सांस नहीं ले रहे', 'mere papa gir gaye hain aur saans nahi le rahe', 'என் அப்பா மயங்கி விழுந்துட்டாங்க, மூச்சு இல்லை', 'en appa mayangi vizhundhutaanga, moochu illa', 'Hello', ''];
for (const t of langInputs) row('language', t, await decide(t, langQ));

const callInputs = ['he collapsed and he is not breathing', 'my wife fell down and will not wake up', 'there is a fire in the building', 'sorry wrong number', 'my grandfather is having chest pain but he is talking', 'something happened, please come', 'ambulance bhejo, uncle gir gaye, hil nahi rahe'];
for (const t of callInputs) row('collapse', t, await decide(t, callQ));

const replies = ['yes he is breathing normally', 'yes', 'I think so', "he's gasping", 'is he breathing?', 'no', 'breathing ho rahi hai, thoda thoda', 'haan saans le rahe hain', 'he opened his eyes', 'not sure', 'wait', '', 'no he is not breathing', 'हाँ सांस सामान्य चल रही है', 'nahi, saans nahi aa rahi', 'ambulance is here', 'what do I do', 'he is breathing but very slowly and snoring', 'yes yes breathing normal now', 'maybe'];
// context passed as a conversation: assistant question then user reply (also tried below as a single string)
for (const t of replies) {
  const input = [
    { role: 'assistant', content: [{ type: 'output_text', text: 'Keep pushing. Are they breathing normally now?' }] },
    { role: 'user', content: [{ type: 'input_text', text: t === '' ? '(silence)' : t }] },
  ];
  row('reply', t === '' ? '(silence)' : t, await decide(input, replyQ));
}
// the same reply, passed as a plain string with the question inline, to compare latency/shape
const alt = await decide('Question asked: "Are they breathing normally now?" Caller replied: "yes"', replyQ);
row('reply-string-ctx', 'yes', alt);
// confirm that empty input is accepted or refused
const empty = await api('POST', URL, { model: MODEL, input: '', questions: [replyQ] });
writeOut('decisions-empty-input.json', { status: empty.status, response: empty.json ?? empty.text });

writeOut('decisions-results.json', rows);
console.table(rows.map(r => ({ g: r.group, input: r.input.slice(0, 38), a: r.answer, conf: r.confidence, ms: r.ms, st: r.status })));
