// node --env-file=<private env file> --import tsx scripts/rehearsal/live-first.mts
// Which client event makes GPT-Live speak first? Opens a real Live session over WebSocket (mu-law 8 kHz), sends one variant, and reports
// whether any audio/transcript came back within 4 s and how long it took. The key is never printed.
import { realOpenAI } from '../../apps/server/src/agent/openai.js';
import { buildSessionConfig } from '../../apps/server/src/agent/prompts.js';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY missing: run with node --env-file=<private env file>');
const ai = realOpenAI(key);
const Q = 'Ask the caller, in one short sentence: are they responding?';
const variants: Record<string, (send: (e: object) => void) => void> = {
  thinking_only: (s) => s({ type: 'session.thinking.append', delegation_id: null, content: Q }),
  response_create: (s) => s({ type: 'response.create' }),
  thinking_then_response_create: (s) => { s({ type: 'session.thinking.append', delegation_id: null, content: Q }); s({ type: 'response.create' }); },
  user_text_item: (s) => { s({ type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello? Please start.' }] } }); s({ type: 'response.create' }); },
  user_text_item_only: (s) => s({ type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello? Please start.' }] } }),
  instructions_then_user_text: (s) => { s({ type: 'session.instructions.append', delegation_id: null, content: Q }); s({ type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello?' }] } }); s({ type: 'response.create' }); },
  silent_audio: (s) => { for (let i = 0; i < 25; i++) s({ type: 'session.input_audio.append', audio: Buffer.alloc(160, 0xff).toString('base64') }); s({ type: 'session.thinking.append', delegation_id: null, content: Q }); },
};
const only = process.argv[2];
for (const [name, go] of Object.entries(variants)) {
  if (only && only !== name) continue;
  const cfg: any = buildSessionConfig('en', 'gpt-6-luna');
  cfg.audio = { format: { type: 'audio/pcmu', rate: 8000 } };
  const sock = ai.connectLive(cfg);
  let id: string;
  try { id = await sock.ready; } catch { console.log(name, 'session failed'); continue; }
  let firstAudio: number | null = null; let said = '';
  const t0 = Date.now();
  sock.onAudio((b: Buffer) => { if (firstAudio === null && b.some((x) => x !== 0xff && x !== 0x7f)) firstAudio = Date.now() - t0; });
  sock.onEvent((ev: any) => { if (ev?.type === 'session.output_transcript.delta' && typeof ev.delta === 'string') said += ev.delta; });
  const send = (e: object) => sock.send(e as any);
  go(send);
  await new Promise((r) => setTimeout(r, 4500));
  console.log(JSON.stringify({ variant: name, firstAudioMs: firstAudio, said: said.slice(0, 80) }));
  try { sock.send({ type: 'session.close' } as any); sock.close(); } catch { /* done */ }
  void id;
}
process.exit(0);
