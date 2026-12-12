import fs from 'node:fs';
import path from 'node:path';
import { realOpenAI } from '../../apps/server/src/agent/openai';
import { replyQuestion } from '../../apps/server/src/agent/prompts';
import { askedLine, buildScoreboard, splitOf, type DecisionRecord, type Decisions, type HardReply } from './score';

/**
 * Runner for the hard-call scoreboard (started by run.mjs, which bundles this file). It asks the real Decisions API
 * once per reply, with the exact question wording the server uses, caches the raw answers, and writes the scoreboard.
 *
 * The key is read from the environment only to build the client. It is never printed or written: the cache holds the
 * question asked, the reply and the answer, nothing else.
 */

const root = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(root, 'packages/core/test/fixtures/hard-replies.json');
const CACHE = path.join(root, 'scripts/scoreboard/out/decisions.json');
const OUTPUT = path.join(root, 'apps/web/public/coach2/scoreboard.json');
const OPENAI_SRC = path.join(root, 'apps/server/src/agent/openai.ts');

const offline = process.argv.includes('--offline');

interface CacheFile { model: string; recordedAt: string; answers: Decisions }

function loadReplies(): HardReply[] {
  const file = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { replies: HardReply[] };
  const seen = new Set<string>();
  for (const r of file.replies) {
    if (seen.has(r.id)) throw new Error(`duplicate id ${r.id}`);
    seen.add(r.id);
    if (r.split !== splitOf(r.id)) throw new Error(`${r.id}: split ${r.split} does not follow the fixed id rule`);
    if (!['en', 'hi'].includes(r.lang) || !['breathing', 'crew'].includes(r.question) || !['stop', 'keep_going'].includes(r.truth)) throw new Error(`${r.id}: bad field`);
  }
  return file.replies;
}

/** The model the client calls: read from the client's own source so this cannot drift from it. */
function decisionsModel(): string {
  const m = /const DECISIONS_MODEL = '([^']+)'/.exec(fs.readFileSync(OPENAI_SRC, 'utf8'));
  if (!m) throw new Error('could not read DECISIONS_MODEL from openai.ts');
  return m[1]!;
}

const usable = (rec: DecisionRecord | undefined, asked: string, text: string): boolean =>
  !!rec && !rec.error && rec.asked === asked && rec.text === text && typeof rec.choice === 'string' && typeof rec.confidence === 'number';

async function pool<T>(items: T[], size: number, work: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

async function main(): Promise<void> {
  const replies = loadReplies();
  const model = decisionsModel();
  const cache: CacheFile = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : { model, recordedAt: '', answers: {} };
  if (cache.model !== model) cache.answers = {}; // answers from another model are not this model's

  const todo = replies.filter((r) => !usable(cache.answers[r.id], askedLine(r), r.text));
  if (todo.length && offline) throw new Error(`${todo.length} replies have no cached answer and --offline was given`);
  if (todo.length) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error('OPENAI_API_KEY is missing: run with node --env-file=<path to the private env file> scripts/scoreboard/run.mjs');
    const client = realOpenAI(key);
    let done = 0;
    await pool(todo, 6, async (r) => {
      const asked = askedLine(r);
      let rec: DecisionRecord = { asked, text: r.text, error: true };
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const res = await client.decide([{ role: 'assistant', content: asked }, { role: 'user', content: r.text }], [replyQuestion()]);
          const got = res.find((x) => x.name === 'reply');
          if (got) { rec = { asked, text: r.text, choice: got.choice, confidence: got.confidence }; break; }
        } catch {
          /* retry below; the client's errors carry no key or body */
        }
        await new Promise((ok) => setTimeout(ok, 500 * 2 ** attempt));
      }
      cache.answers[r.id] = rec;
      if (++done % 50 === 0) console.log(`  ${done}/${todo.length} answered`);
    });
    cache.model = model;
    cache.recordedAt = new Date().toISOString().slice(0, 10);
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify(cache, null, 1) + '\n');
    console.log(`Decisions calls made: ${todo.length}`);
  } else {
    console.log('All answers cached: no Decisions calls made.');
  }

  const failed = replies.filter((r) => !usable(cache.answers[r.id], askedLine(r), r.text));
  if (failed.length) console.warn(`WARNING: ${failed.length} replies have no usable Decisions answer (counted as "no answer"): ${failed.map((r) => r.id).join(', ')}`);

  // The date is when the answers were recorded, so an offline re-run writes the identical file.
  const sb = buildScoreboard(replies, cache.answers, { date: cache.recordedAt, model: cache.model });
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(sb, null, 1) + '\n');

  console.log(`\nHard-call scoreboard, ${sb.date}, ${sb.model}, ${sb.replies} replies (${sb.heldOutReplies} held out) + ${sb.addedAfterRuleReplies} added after the hedge rule, shown separately`);
  for (const c of sb.caveats) console.log(`  caveat: ${c}`);
  for (const a of sb.approaches) {
    for (const [name, g] of [['held-out', a.heldOut], ['whole set', a.whole], ['added after rule', a.addedAfterRule]] as const) {
      const c = g.all;
      console.log(`${a.label.padEnd(14)} ${name.padEnd(16)} wrong stops ${c.wrongStops.n} of ${c.wrongStops.of}   missed stops ${c.missedStops.n} of ${c.missedStops.of}`);
    }
  }
  const sw = sb.sweep;
  if (sw) {
    const f = (c: { n: number; of: number }) => `${c.n}/${c.of}`;
    console.log('\nSweep of the lock\'s confidence bar (locked agent; everything else in the gate unchanged). wrong stops / missed stops');
    for (const lang of ['all', 'en', 'hi'] as const) {
      console.log(`  [${lang}]  bar    held-out        tune            whole set`);
      for (const t of sw.thresholds) {
        const cols = [t.heldOut, t.tune, t.whole].map((g) => `${f(g[lang].wrongStops)} / ${f(g[lang].missedStops)}`.padEnd(15));
        console.log(`         ${t.threshold.toFixed(2)}${t.threshold === sw.defaultThreshold ? '*' : ' '}  ${cols.join(' ')}`);
      }
    }
    console.log(`\nGenuine confirmations refused at ${sw.defaultThreshold}: ${sw.refusedAtDefault.total}`);
    for (const [reason, c] of Object.entries(sw.refusedAtDefault.byReason)) {
      console.log(`  ${reason}: ${c.all} (English ${c.en}, Hindi ${c.hi})`);
      for (const e of c.examples) console.log(`      - ${e}`);
    }
    console.log('\nWrong stops that appear at a lower bar:');
    for (const w of sw.wrongStopsBelowDefault) console.log(`  ${w.id} [${w.lang}/${w.question}/${w.split}] "${w.text}" label=${w.truth} answer=${w.choice} ${w.confidence} stops at ${w.thresholds.join(', ')}`);
    if (!sw.wrongStopsBelowDefault.length) console.log('  none');
    console.log(`\n${sw.zeroWrongBothSplits.statement}`);
  }
  console.log(`\nWrote ${path.relative(root, OUTPUT)}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : 'failed');
  process.exit(1);
});
