// Shared helpers for the API spike. The key is read only from process.env (start node with --env-file).
// Nothing here prints headers or the key; redact() strips anything that looks like a key from saved output.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEY = process.env.OPENAI_API_KEY;
if (!KEY) { console.error('OPENAI_API_KEY missing: run with node --env-file=<path to private env file>'); process.exit(1); }

export const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
fs.mkdirSync(OUT, { recursive: true });

export function redact(s) {
  return String(s)
    .replaceAll(KEY, '[REDACTED_KEY]')
    .replace(/sk-[A-Za-z0-9_\-]{8,}/g, '[REDACTED_KEY]')
    .replace(/ek_[A-Za-z0-9_\-]{8,}/g, '[REDACTED_TOKEN]')
    .replace(/"encrypted_content":"[^"]{20,}"/g, '"encrypted_content":"[trimmed]"')
    .replace(/Bearer\s+[A-Za-z0-9_\-\.]{12,}/g, 'Bearer [REDACTED]');
}
export function writeOut(name, content) {
  fs.writeFileSync(path.join(OUT, name), redact(typeof content === 'string' ? content : JSON.stringify(content, null, 2)) + '\n');
}
export async function api(method, url, body, extraHeaders = {}) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - t0);
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  // only non-secret rate-limit headers are returned
  const rl = {};
  for (const [k, v] of res.headers) if (/^(x-ratelimit|retry-after|openai-processing-ms|x-request-id)/i.test(k)) rl[k] = v;
  return { status: res.status, ms, json, text: redact(text), rl };
}
