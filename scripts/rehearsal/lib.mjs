// Shared helpers for the rehearsal. The OpenAI key is read only from process.env (start node with --env-file=<private env file>).
// It is never printed. redact() strips anything key-shaped, plus any extra secrets registered at run time (incident and leash tokens).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEY = process.env.OPENAI_API_KEY ?? '';
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(HERE, 'out');
const extra = new Set();
export const addSecret = (s) => { if (s && String(s).length >= 8) extra.add(String(s)); };

export function redact(s) {
  let t = String(s);
  if (KEY) t = t.replaceAll(KEY, '[KEY]');
  for (const x of extra) t = t.replaceAll(x, '[TOKEN]');
  return t
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[KEY]')
    .replace(/ek_[A-Za-z0-9_-]{8,}/g, '[TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9_.-]{12,}/g, 'Bearer [KEY]')
    .replace(/("encrypted_content":")[^"]{20,}"/g, '$1[trimmed]"');
}

/** Little-endian 16-bit mono WAV around PCM16 samples. */
export function wav(samples, rate) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
