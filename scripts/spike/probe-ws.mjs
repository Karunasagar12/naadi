// Connectivity probe: does wss://api.openai.com/v1/live/sessions accept only Authorization? Which extra headers are required?
// Uses Node's built-in WebSocket (undici), which accepts a headers option, so there is no dependency to install.
import { KEY, redact } from './lib.mjs';
const ws = new WebSocket('wss://api.openai.com/v1/live/sessions', { headers: { Authorization: `Bearer ${KEY}` } });
ws.addEventListener('open', () => {
  console.log('open');
  ws.send(JSON.stringify({ type: 'session.start', session: { model: 'gpt-live-1.1', instructions: 'Say hi.' } }));
});
ws.addEventListener('message', (m) => console.log('msg', redact(String(m.data)).slice(0, 700)));
ws.addEventListener('error', (e) => console.log('err', redact(e.message ?? String(e))));
ws.addEventListener('close', (e) => { console.log('close', e.code, e.reason); process.exit(0); });
setTimeout(() => ws.close(), 6000);
