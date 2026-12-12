# Browser joins a GPT-Live session by WebRTC: minimal server and browser (spike notes)

Marks: **[run]** proven by `webrtc-server-half.mjs` from Node; **[docs]** from `guides/voice-webrtc?api=live` and `guides/voice-server-controls?api=live`, not run (no browser in this spike).

## Shape of the exchange

```
browser                          our server (holds the key)                 OpenAI
  | 1. getUserMedia, RTCPeerConnection, data channel "oai-events"            |
  | 2. createOffer, setLocalDescription, wait for ICE gathering              |
  | 3. POST /api/live/session {sdp} ->                                       |
  |                                   4. POST /v1/live/sessions              |
  |                                      { session:{...}, transport:{type:"webrtc", sdp} }  ->
  |                                   <- 201 { session:{id}, transport:{type:"webrtc", sdp:<answer>} }  [run]
  | <- 5. 201 { sessionId, sdp }                                             |
  | 6. setRemoteDescription({type:"answer", sdp})                            |
  | 7. mic track flows up, speech track flows down, JSON events on the data channel
  |                                   8. (optional) wss://api.openai.com/v1/live/sessions/{id}/attach   [run]
```

- **No ephemeral token.** The browser never talks to OpenAI with a credential; our server turns the SDP offer into an answer. Do not send `session.start` on the data channel: the HTTP request starts the session [docs].
- Session configuration (instructions, delegation, tools, voice) is chosen by **our server** in step 4, so the browser cannot change prompt or tools. `audio.format` is omitted for WebRTC (negotiated in SDP) [docs].
- Creating the session bills 15 s of voice time up front, credited against the running time [docs].
- Real response of step 4 from the spike (SDP trimmed): `201`, 192 ms, `{"session":{"id":"live_u0_..."},"transport":{"type":"webrtc","sdp":"v=0\r\n..."}}` [run]. The offer used there was hand-written (audio plus data-channel m-lines, dummy ICE and DTLS values), enough to get an answer, not enough to carry media.

## Server handler (pseudocode, Node/Express style)

```js
app.post('/api/live/session', express.json(), async (req, res) => {
  const { sdp, incidentId } = req.body;              // validate: string, size limit, known incident
  const session = buildSessionConfig(incidentId);     // model, instructions, delegation, tools, from the case file
  const r = await fetch('https://api.openai.com/v1/live/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session, transport: { type: 'webrtc', sdp } }),
  });
  if (!r.ok) return res.status(502).json({ error: 'live_create_failed' });   // never forward OpenAI's body or headers
  const { session: { id }, transport } = await r.json();
  registerSession(incidentId, id);                    // keep id next to the case file
  attachSideband(id);                                 // below
  res.status(201).json({ sessionId: id, sdp: transport.sdp });
});

function attachSideband(id) {                         // [run: attach, replay of session.started, close]
  const ws = new WebSocket(`wss://api.openai.com/v1/live/sessions/${id}/attach`,
                           { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
  ws.onmessage = (m) => handleLiveEvent(JSON.parse(m.data));   // dedupe by event_id: attach replays the last 3 s [docs]
  // do NOT send session.start. Send commands here: session.instructions.append, session.thinking.append,
  // session.commentary.append, response.item.create (+ response.create), session.input_audio.mute, session.close.
}
```

Ownership rule from the docs: if both the browser data channel and the sideband receive a function-call event, execute it **once**, on the server [docs].

## Browser code (pseudocode)

```js
const pc = new RTCPeerConnection();
pc.ontrack = (e) => { audioEl.srcObject = new MediaStream([e.track]); audioEl.play().catch(showTapToResume); };
const mic = await navigator.mediaDevices.getUserMedia({ audio: true });     // from a user tap
mic.getAudioTracks().forEach((t) => pc.addTrack(t, mic));
const events = pc.createDataChannel('oai-events');                           // BEFORE the offer
events.onmessage = ({ data }) => {
  const ev = JSON.parse(data);
  if (ev.type === 'session.started') ready();                                // only now send commands
  else if (ev.type === 'session.closed') cleanup(ev.usage);
  else handle(ev);                                                           // transcripts, response.event, errors
};
await pc.setLocalDescription(await pc.createOffer());
await waitForIceGatheringComplete(pc);                                       // 10 s timeout
const r = await fetch('/api/live/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                             body: JSON.stringify({ sdp: pc.localDescription.sdp }) });
const { sessionId, sdp } = await r.json();
await pc.setRemoteDescription({ type: 'answer', sdp });
// stop: events.send(JSON.stringify({ type: 'session.close' })); keep everything open until session.closed [docs]
```

## Things the browser can and cannot do for Naadi

- **Mute the voice instantly:** set `audioEl.muted = true` (or `audioEl.volume`). This is the only immediate silencer; there is no server cancel event [run, see notes section 5]. A sideband alone does not control playback [docs].
- **Stop the model hearing the caller:** `session.input_audio.mute` over the data channel or the sideband [run on WebSocket, docs for WebRTC].
- **Know when the model stops talking:** WebRTC audio is a media track with no done event. The sideband receives reflected output audio with `start_ms`/`end_ms` [docs, not run]; otherwise use output transcript gaps.
- **iOS and screen lock:** audio blocked by a call banner or lock needs the tap-to-resume prompt (`audioEl.play()` rejection above).
- **Standby on WebRTC:** `session.wake_policy` and `session.idle_timeout_s` exist for waiting for speech at the lower $0.02 per minute rate [docs, not run]. Not wanted during CPR.
- Large `response.event` payloads (images, files) can exceed the data-channel message limit; use the sideband for those [docs].

## Not proven here

A real browser, real ICE, real media; `session.update` over the data channel; the data-channel event filter ("event settings") the docs mention for limiting what reaches the browser; an iPhone.
