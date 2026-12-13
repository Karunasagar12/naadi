# Vobiz: what its documentation says (Task 0 of the phone line plan)

Date: 12 Dec 2026. Every fact below is **[from docs]**: read from Vobiz's own pages on 12 Dec 2026. Nothing here was run against Vobiz: no account, call, key or number was used. **[not documented]** marks what the docs leave open, so nobody assumes it.

Pages read: `www.vobiz.ai/docs/xml/stream`, `/docs/xml/stream/initiate.md`, `/docs/xml/stream/audio-formats`, `/docs/xml/stream/play-audio`, `/docs/xml/stream/clear-audio`, `/docs/xml/stream/stream-events`, `/docs/xml/stream/dtmf`, `/docs/xml/hangup`, `/docs/applications`, `/docs/concepts/callbacks`, `/docs/concepts/validating-callbacks`, `/docs/call/hangup-call`, `/docs/api-reference/authentication`.

## 1. The Answer URL request [from docs]

- Vobiz sends `POST` with `Content-Type: application/x-www-form-urlencoded`.
- Fields shown: `CallUUID`, `From`, `To`, `Direction`, `CallStatus`. Also on every callback: `Event`, `timestamp`, `auth_id`. The callbacks page says the event sent to the Answer URL is `Event=StartApp` (not `Answer`). The full field list is **[not documented]**.
- The reply is XML (`<Response>…</Response>`).
- Time limit: the applications page says 10 seconds; the callbacks page says HTTP 200 within 3 seconds. The server plans for 3.

## 2. The XML that streams the call both ways [from docs]

`<Stream>` attributes: `bidirectional` (true lets us send audio back), `keepCallAlive` (default false; needs `bidirectional="true"`; without it the call ends when the XML ends), `contentType` (inbound audio only: `audio/x-l16;rate=8000`, `audio/x-l16;rate=16000` or `audio/x-mulaw;rate=8000`), `audioTrack` (default `inbound`; with `bidirectional` do not use `outbound` or `both`), `streamTimeout` (default 86400 s), `statusCallbackUrl`, `extraHeaders`.

The docs show a bidirectional example with `x-l16;rate=16000`. The mu-law combination below is composed from the documented attributes; the docs do not print it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">wss://HOST/api/call/stream?c=ID&amp;k=KEY</Stream>
</Response>
```

**To refuse a call** (limits, no key): `<Response><Hangup reason="rejected"/></Response>`. `reason` is `rejected` or `busy`; as the first element with no reason the call is rejected too. Elements after `Hangup` are not processed. The page's intro says `reason` is required, its notes say optional; we send it.

## 3. Messages Vobiz sends on the WebSocket [from docs]

- `start`, once, right after the socket opens: `{"sequenceNumber":0,"event":"start","start":{"callId":"…","streamId":"…","accountId":"…","tracks":["inbound"],"mediaFormat":{"encoding":"audio/x-l16","sampleRate":16000}},"extra_headers":"{}"}`. `callId` equals the REST `CallUUID`. `streamId` goes on every message we send back. `mediaFormat` is the inbound format; frames do not repeat it. The caller's number is **not** in `start`.
- `media`, one every 20 ms (about 50 a second): `{"sequenceNumber":2,"streamId":"…","event":"media","media":{"track":"inbound","timestamp":"…","chunk":2,"payload":"<base64>"},"extra_headers":"{}"}`. The payload is raw audio. Bytes per frame are **[not documented]**; at mu-law 8 kHz, 20 ms is 160 bytes.
- `dtmf`: `{"event":"dtmf","sequenceNumber":12,"streamId":"…","dtmf":{"track":"inbound","digit":"5","timestamp":"…"},"extra_headers":"…"}`.
- `playedStream` (`{"event":"playedStream","name":"…"}`), `clearedAudio` (`{"event":"clearedAudio","streamId":"…"}`), `incorrectPayload` (sent for the first invalid command only).
- **There is no inbound `stop` message.** The stream ends when the WebSocket closes. The authoritative end of the call is the Hangup callback (section 6).

## 4. Messages we send [from docs]

- Play audio: `{"event":"playAudio","streamId":"…","media":{"contentType":"audio/x-mulaw","sampleRate":8000,"payload":"<base64 raw mu-law>"}}`. Mono, raw, no container header. Chunks of "approximately 20 to 60 ms" are recommended (a recommendation, not a rule). Faster-than-real-time sending, an outbound queue limit and pacing are **[not documented]**.
- Clear queued audio: `{"event":"clearAudio","streamId":"…"}`. Vobiz drops audio not yet played and answers `clearedAudio`. The page says to wait for `clearedAudio` before sending new `playAudio`.
- `checkpoint`/`playedStream` exist; the phone line does not use them (it times speech from the Live audio instead).
- `stop` (server to Vobiz): ends the stream; with nothing after `<Stream>` the call hangs up with code 4010.

## 5. Audio formats [from docs]

Inbound (`contentType`): L16 8 or 16 kHz, mu-law 8 kHz. Outbound (`playAudio`): L16 8, 16, 24 kHz, mu-law 8 kHz. So mu-law 8 kHz works in both directions, which is what the plan wanted (OpenAI lists `audio/pcmu` 8 kHz as a supported Live format, notes section 2 **[docs, not run]**). No resampler is needed unless the Live API rejects `audio/pcmu` at `session.start`.

## 6. Ending the call and the Hangup URL [from docs]

- End from the server: `DELETE https://api.vobiz.ai/api/v1/Account/{auth_id}/Call/{call_uuid}/` with headers `X-Auth-ID` and `X-Auth-Token`; success is `204`, no body.
- Hangup URL: `POST`, form-encoded, `Event=Hangup`, `CallUUID`, `From`, `To`, `Duration`, `HangupCause`, `HangupCauseCode`, `HangupSource`. Vobiz retries up to 3 times on a non-200 answer.
- REST authentication: base `https://api.vobiz.ai/api/v1`, headers `X-Auth-ID` (looks like `MA_XXXXXXXX`) and `X-Auth-Token`.

## 7. How a webhook is verified [from docs]

Vobiz signs voice callbacks (the Answer and Hangup requests), with the account **Auth Token** as the HMAC key. No separate secret exists.

| Header | Algorithm | Signed message |
|---|---|---|
| `X-Vobiz-Signature` (V1) | HMAC-SHA1, base64 | base URL + the form fields sorted by name, as `k=v` joined with `&` |
| `X-Vobiz-Signature-V2` + `X-Vobiz-Signature-V2-Nonce` | HMAC-SHA256, base64 | base URL + nonce |
| `X-Vobiz-Signature-V3` + `X-Vobiz-Signature-V3-Nonce` | HMAC-SHA256, base64 | base URL + "." + nonce |

The base URL is the callback URL with the query string removed. Missing or invalid signature: reject with 403. Nonces are random per request; the docs suggest remembering them for about 5 minutes. Sub-accounts also send `-MA-V2`/`-MA-V3` headers signed with the parent account's token. How duplicate or empty form fields are handled is **[not documented]**.

**The WebSocket handshake is not signed.** The docs recommend putting a secret token in the stream URL's query string and rejecting the upgrade if it is wrong, and optionally allow-listing Vobiz's streaming IPs. The phone line uses a one-time key in the stream URL (created per call by the Answer route).

## 8. Not verified by anyone yet

No real call, number, signature or stream has been tried. The exact bytes of Vobiz's own signature on a real request (for example whether the value includes a trailing slash in the base URL) are checked only against the docs' formula.
