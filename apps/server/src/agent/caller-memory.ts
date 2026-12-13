/**
 * What THIS caller has told us in THIS conversation, read from their own words by plain keyword matching (English and Hindi; the
 * Hindi lists are not yet reviewed by a native speaker). Server-built, never invented by the model, kept only for the life of the
 * session: this is adaptation within one conversation, not learning across callers, and nothing here is stored to train on.
 */
export interface Memory {
  collapsed: boolean;
  responsive: 'yes' | 'no' | null;
  breathing: 'normal' | 'not' | 'gasping' | 'unsure' | null;
  relation: string | null;
  done: string[];
  capable: boolean;
  mood: 'calm' | 'panicking' | 'crying' | 'silent';
}

export const emptyMemory = (): Memory => ({ collapsed: false, responsive: null, breathing: null, relation: null, done: [], capable: false, mood: 'calm' });

const norm = (t: string) => t.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

const COLLAPSED = /collaps|fell down|fainted|passed out|unconscious|गिर|बेहोश/;
const NOT_RESPONDING = /not respond|unrespons|won't wake|not waking|doesn't (answer|respond|wake)|not answering|no response|isn't (responding|answering|waking)|बेहोश|जवाब नहीं|नहीं उठ|उठ नहीं|होश में नहीं|होश नहीं|nahi uth|jawab nahi/;
const RESPONDING = /\b(is|he's|she's) (awake|talking|responding|answering)\b|होश में है|जवाब दे रहे/;
const NOT_BREATHING = /not breathing|isn't breathing|no breathing|stopped breathing|no pulse|pulseless|cardiac arrest|साँस नहीं|सांस नहीं|saans nahi/;
const GASPING = /gasp|snor|हाँफ|हांफ|खर्राटे/;
const BREATHING_OK = /\bbreathing (normally|fine|now|again)\b|\b(is|he's|she's) breathing\b|साँस ले रहे|सांस ले रहे/;
const UNSURE = /not sure|don't know if|\bi think\b.*breath|breath.*\bi think\b|पता नहीं|पक्का नहीं/;
const RELATION = /\bmy (dad|father|mother|mom|mum|brother|sister|wife|husband|son|daughter|friend|grandfather|grandmother|grandpa|grandma|colleague|neighbou?r|uncle|aunt)\b|मेरे? (पिताजी|पापा|माँ|मां|भाई|बहन|पत्नी|पति|दोस्त)/;
const CAPABLE = /i'?m an? (nurse|doctor|paramedic|nurse)|i am an? (nurse|doctor|paramedic)|i know cpr|trained in cpr|first aid|नर्स|डॉक्टर/;
const PANIC = /oh god|oh my god|please help|help me|what do i do|what should i do|हे भगवान|प्लीज़|मदद|क्या करूँ|क्या करूं/;
const CRYING = /sobb|crying|रो रहा|रो रही/;
const DONE: Array<[RegExp, string]> = [
  [/i (already )?(tapped|shook|shouted)|tapped (his|her|their) shoulders/, 'tapped the shoulders and shouted'],
  [/i (already )?(called|rang) (108|an ambulance|the ambulance)|ambulance is (coming|on the way)/, 'called 108'],
  [/i (already )?(started|am doing|am pushing) (cpr|compressions|pushing)/, 'started pushing'],
  [/i checked (his|her|their)? ?(pulse|breathing)/, 'checked breathing or pulse'],
];

/** Read one caller utterance (and the few before it, for repetition) into the memory. Pure. */
export function noteMemory(m: Memory, text: string, recent: readonly string[]): Memory {
  const t = norm(text);
  const n: Memory = { ...m, done: [...m.done] };
  if (COLLAPSED.test(t)) n.collapsed = true;
  if (NOT_RESPONDING.test(t)) {
    n.responsive = 'no';
    n.collapsed = true;
  } else if (RESPONDING.test(t)) n.responsive = 'yes';
  if (NOT_BREATHING.test(t)) n.breathing = 'not';
  else if (GASPING.test(t)) n.breathing = 'gasping';
  else if (UNSURE.test(t)) n.breathing = 'unsure';
  else if (BREATHING_OK.test(t)) n.breathing = 'normal';
  const rel = RELATION.exec(t);
  if (rel) n.relation = (rel[1] ?? rel[2] ?? rel[0]).trim();
  if (CAPABLE.test(t)) n.capable = true;
  for (const [re, what] of DONE) if (re.test(t) && !n.done.includes(what)) n.done.push(what);
  const repeated = recent.some((r) => norm(r) === t && t.length > 3);
  if (CRYING.test(t)) n.mood = 'crying';
  else if (PANIC.test(t) || repeated || (text.match(/!/g)?.length ?? 0) >= 2) n.mood = 'panicking';
  else if (t.split(' ').length >= 6) n.mood = 'calm';
  return n;
}

/** The fields that changed, as a small record for the log. */
export function memoryDiff(a: Memory, b: Memory): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  for (const k of Object.keys(b) as Array<keyof Memory>) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) d[k] = b[k];
  return d;
}

/** Known / not yet known, as plain sentences for the agent. */
export function describeMemory(m: Memory, extra: { alone: boolean | null; called108: boolean | null }): { known: string[]; unknown: string[] } {
  const known: string[] = [];
  const unknown: string[] = [];
  (m.collapsed ? known : unknown).push(m.collapsed ? 'the person has collapsed' : 'what happened');
  if (m.responsive === 'no') known.push('the person does NOT respond');
  else if (m.responsive === 'yes') known.push('the person is responding');
  else unknown.push('whether the person responds');
  if (m.breathing === 'not') known.push('the person is NOT breathing');
  else if (m.breathing === 'gasping') known.push('the person is gasping or snoring (not normal breathing)');
  else if (m.breathing === 'normal') known.push('the caller says they are breathing');
  else if (m.breathing === 'unsure') known.push('the caller is not sure about the breathing');
  else unknown.push('whether the person is breathing normally');
  if (m.relation) known.push(`the person is their ${m.relation}`);
  if (extra.alone === true) known.push('the caller is alone');
  else if (extra.alone === false) known.push('someone else is there');
  if (extra.called108 === true) known.push('108 has been called');
  for (const d of m.done) known.push(`the caller already ${d}`);
  if (m.capable) known.push('the caller says they have training: skip the basics');
  if (m.mood !== 'calm') known.push(`the caller sounds ${m.mood}`);
  return { known, unknown };
}
