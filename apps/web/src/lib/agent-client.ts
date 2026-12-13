import type { LedgerEntry, Lang, LineId, Phase } from '@naadi/core';
import { readSse } from './net';
import { VoiceMuter, type MuterLike } from './voice-mute';

/**
 * Browser side of the live coach. Follows scripts/spike/webrtc-notes.md: the mic and a data channel
 * named "oai-events" go into one RTCPeerConnection, the offer goes to OUR server (which holds the key),
 * the answer comes back. No OpenAI credential ever reaches the browser. Everything the browser needs to
 * know afterwards arrives on the server's SSE stream. Nothing here decides anything about CPR.
 */

export type AgentStep = 'start' | 'shout' | 'breathing' | 'hands' | 'push' | 'recovery' | 'handover';
export type AgentAction = 'breathing' | 'crew' | 'not_breathing' | 'ready' | 'resume' | 'reset' | 'yes' | 'no';

export type AgentStreamEvent =
  | { event: 'state'; data: { phase: Phase; step: AgentStep; counting: boolean; version: number; cprMs: number } }
  | { event: 'play'; data: { line: LineId; lang: Lang; confirmationId?: number } }
  | { event: 'voice_ask'; data: { confirmationId: number } }
  | { event: 'mute'; data: { ms: number } }
  /** The server accepted a stop: the voice may speak again at once (the mute window is released). */
  | { event: 'unmute'; data: Record<string, never> }
  | { event: 'listening'; data: { status: 'on' | 'off' | 'agent_down' } }
  | { event: 'floor'; data: { holder: 'call' | 'web' } }
  | { event: 'ledger'; data: LedgerEntry & { summary: string } }
  | { event: 'ended'; data: { reason: string } };

/** What `onEvent` receives: the server's events plus one the client adds when a stream (re)connects. */
export type ClientEvent = AgentStreamEvent | { event: 'stream_open' };

const EVENT_NAMES = new Set(['state', 'play', 'voice_ask', 'mute', 'unmute', 'listening', 'floor', 'ledger', 'ended']);

/** A page opened from a call link has this long, after it connects, to be handed the floor; then it closes and stays silent. */
export const FLOOR_WAIT_MS = 20_000;

export type AgentFailure = 'agent_unavailable' | 'session_live' | 'mic_denied' | 'connect_failed';

export class AgentConnectError extends Error {
  constructor(readonly reason: AgentFailure) {
    super(reason);
    this.name = 'AgentConnectError';
  }
}

export interface AgentConnection {
  played(confirmationId: number): void;
  clipEnded(line: LineId): void;
  /** The Live voice was audible and then silent for 400 ms after the server said which confirming question it asked. */
  voiceEnded(confirmationId: number): void;
  /** The level (0 to 1) of the Live voice arriving on the peer connection, from its own receiver statistics (works where WebAudio on a remote stream does not). */
  audioLevel?(): Promise<number>;
  button(action: AgentAction): void;
  muteVoice(ms: number): void;
  close(): void;
}

export interface StreamHandle {
  close(): void;
}
export interface StreamHooks {
  /** A connection (or reconnection) succeeded: the server's first `state` on it is the truth, whatever its version. */
  onOpen?: () => void;
  /** The server refused the stream for good (401, 403, 404): retrying will not help. */
  onFatal?: (status: number) => void;
}
/** Opens the server's SSE stream. A function, not `EventSource`, because the token must travel in a header. */
export type OpenStream = (url: string, init: { headers: Record<string, string> }, on: (event: string, data: string) => void, hooks?: StreamHooks) => StreamHandle;

export interface ConnectDeps {
  incidentId: string;
  token: string;
  lang: Lang;
  onEvent: (e: ClientEvent) => void;
  audioEl: HTMLAudioElement;
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  RTCPeerConnection: typeof RTCPeerConnection;
  fetch: typeof fetch;
  EventSource: OpenStream;
  /** Called when the browser refuses to play the Live voice (needs a tap). */
  onAudioBlocked?: () => void;
  /** A button press failed twice (it keeps retrying in the background): the screen acts on its local count. */
  onButtonFailed?: (action: AgentAction) => void;
  /** The single owner of the Live element's `muted`. Pass the same one to the clip player. */
  muter?: MuterLike;
  /** The phone already began the count and the first instruction (Start was tapped): the server starts with compressions running. */
  cprRunning?: boolean;
  /** The phone already played the calm opening line at the Start tap: the server does not say it again. */
  opened?: boolean;
  /** The server asked the Live voice to say a confirming question: start watching the voice for its end. */
  onVoiceAsk?: (confirmationId: number) => void;
  /** How long a failed or disconnected media path is tolerated before the screen is told the agent is down (default 5 s). */
  downAfterMs?: number;
  /**
   * What the media path is doing, for the start machine (coach2-mode.ts): the peer connection's state right now, the remote audio
   * really playing (its clock advanced, or a `playing` event), and playback blocked or refused.
   */
  onSignal?: (s: { kind: 'pc'; state: string } | { kind: 'playing' } | { kind: 'blocked' }) => void;
  /** The page was opened from a call link: the Live voice starts muted and is unmuted only by `floor` with holder `web`. */
  fromCall?: boolean;
  /** (fromCall) The floor was not handed over (ready refused, or no floor in time): the connection is closed, the page is silent. */
  onFloorFailed?: () => void;
}

const ICE_TIMEOUT_MS = 10_000;

/**
 * SSE over fetch, like NetClient: the token is sent in a header, and a dropped stream (a phone that locks
 * its screen) reconnects quietly. The server sends the current `state` first on every connection.
 */
export const fetchSseStream: (
  url: string,
  init: { headers: Record<string, string> },
  on: (event: string, data: string) => void,
  hooks?: StreamHooks,
  fetchImpl?: typeof fetch,
) => StreamHandle = (url, init, on, hooks, fetchImpl = (...a) => fetch(...a)) => {
  const ctl = new AbortController();
  let backoff = 1000;
  void (async () => {
    while (!ctl.signal.aborted) {
      try {
        const res = await fetchImpl(url, { headers: init.headers, signal: ctl.signal });
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          hooks?.onFatal?.(res.status);
          return;
        }
        if (res.ok && res.body) {
          backoff = 1000;
          hooks?.onOpen?.();
          await readSse(res.body, on);
        }
      } catch {
        /* dropped: retry below */
      }
      if (ctl.signal.aborted) return;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 10_000);
    }
  })();
  return { close: () => ctl.abort() };
};

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, ICE_TIMEOUT_MS);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export async function connectAgent(d: ConnectDeps): Promise<AgentConnection> {
  const base = `/api/agent/${encodeURIComponent(d.incidentId)}`;
  const headers = { 'content-type': 'application/json', 'x-incident-token': d.token };
  const send = () => (path: string, body: unknown) => d.fetch(`${base}/${path}`, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true });
  let closed = false;

  type Sent = { kind: 'ok' } | { kind: 'retry'; afterMs: number } | { kind: 'final' };
  const attempt = (path: string, body: unknown): Promise<Sent> =>
    send()(path, body).then(
      (r): Sent => {
        if (r.ok) return { kind: 'ok' };
        // 5xx, 408, 425 and 429 can get better; every other 4xx is a final refusal.
        if (r.status >= 500 || r.status === 408 || r.status === 425 || r.status === 429) {
          const ra = Number(r.headers?.get?.('retry-after'));
          return { kind: 'retry', afterMs: Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 2000) : 500 };
        }
        return { kind: 'final' };
      },
      (): Sent => ({ kind: 'retry', afterMs: 500 }),
    );

  /** Fire and forget with one retry (a dropped request, 5xx, 408, 425 or 429). */
  const post = (path: string, body: unknown) => {
    void attempt(path, body).then((r) => {
      if (r.kind !== 'retry') return;
      setTimeout(() => {
        if (!closed) void attempt(path, body);
      }, r.afterMs);
    });
  };

  /**
   * A button press is kept until it is delivered. After the second failed try (or a final refusal) `onButtonFailed`
   * is called once so the screen can act on its local count; the press keeps being retried every 2 s, up to 60
   * attempts, until it is delivered, the session ends, or a newer press replaces it.
   */
  let pressSeq = 0;
  const press = (action: AgentAction) => {
    const mine = ++pressSeq;
    let tries = 0;
    let reported = false;
    const fail = () => {
      if (reported) return;
      reported = true;
      d.onButtonFailed?.(action);
    };
    const run = () => {
      if (closed || mine !== pressSeq) return;
      tries++;
      void attempt('button', { action }).then((r) => {
        if (r.kind === 'ok') return;
        if (r.kind === 'final') return fail();
        if (tries >= 60) return fail();
        if (tries === 1) {
          setTimeout(run, r.afterMs);
          return;
        }
        fail();
        setTimeout(run, 2000);
      });
    };
    run();
  };

  /**
   * Tells the server the screen can speak and hear: the Live voice element is playing, or a clip has played. When a
   * phone call holds the incident this is what hands the floor to the screen; otherwise the server ignores it.
   */
  let readySent = false;
  let mediaTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * `ready` means media is really flowing, not that play() resolved: the element's own clock must have moved at
   * least 300 ms. (The Live voice is silent while a call holds the floor, so this watches flow, not loudness.)
   */
  const watchMedia = () => {
    if (mediaTimer !== undefined || readySent) return;
    const t0 = Number(d.audioEl.currentTime) || 0;
    const started = Date.now();
    mediaTimer = setInterval(() => {
      if (closed || Date.now() - started > 30_000) return void clearInterval(mediaTimer);
      if ((Number(d.audioEl.currentTime) || 0) - t0 >= 0.3) {
        clearInterval(mediaTimer);
        ready();
      }
    }, 100);
  };
  /** Reports once that the remote audio is actually playing: the element's own clock moved at least 300 ms, or it fired `playing`. */
  let playingSignalled = false;
  const signalPlaying = () => {
    if (playingSignalled || closed) return;
    playingSignalled = true;
    d.onSignal?.({ kind: 'playing' });
  };
  const watchPlaying = () => {
    if (!d.onSignal || playingSignalled) return;
    try {
      (d.audioEl as { addEventListener?: (n: string, f: () => void) => void }).addEventListener?.('playing', signalPlaying);
    } catch {
      /* no events: the clock check below still works */
    }
    const t0 = Number(d.audioEl.currentTime) || 0;
    const started = Date.now();
    const iv = setInterval(() => {
      if (closed || playingSignalled || Date.now() - started > 30_000) return void clearInterval(iv);
      if ((Number(d.audioEl.currentTime) || 0) - t0 >= 0.3) {
        clearInterval(iv);
        signalPlaying();
      }
    }, 100);
  };
  let floorTimer: ReturnType<typeof setTimeout> | undefined;
  let floorFailed = false;
  /** The floor was handed to this page. It can arrive before the answer is applied, so it is state, not a timer's business. */
  let floorGranted = false;
  /** The id the server returned with the prepared session: `ready` carries it, so a stale page cannot take the floor. */
  let handoverId: string | undefined;
  const failFloor = () => {
    if (floorFailed || floorGranted || closed) return;
    floorFailed = true;
    release(); // closes the stream, the media path and the microphone; the voice stays muted: the call goes on
    d.onFloorFailed?.();
  };
  const ready = () => {
    if (readySent || closed) return;
    readySent = true;
    const body = handoverId ? { handoverId } : {};
    if (!d.fromCall) return post('ready', body);
    // From a call link, a refused ready (the server did not take the screen) means this page must stay silent.
    void attempt('ready', body).then((r) => {
      if (r.kind === 'ok') return;
      if (r.kind === 'final') return failFloor();
      setTimeout(() => {
        if (!closed) void attempt('ready', body).then((r2) => r2.kind === 'final' && failFloor());
      }, r.afterMs);
    });
  };

  const muteVoice = (ms: number) => muter.muteFor(ms);

  let sessionCreated = false;
  let mic: MediaStream;
  try {
    mic = await d.getUserMedia({ audio: true });
  } catch {
    throw new AgentConnectError('mic_denied');
  }

  const pc = new d.RTCPeerConnection();
  let stream: StreamHandle | null = null;
  const muter = d.muter ?? new VoiceMuter(d.audioEl);
  // A page opened from a call link is silent from the first moment: the call is still coaching.
  if (d.fromCall) muter.hold?.(true);
  let downTimer: ReturnType<typeof setTimeout> | undefined;
  let reportedDown = false;
  let channel: RTCDataChannel | null = null;
  const release = () => {
    stream?.close();
    closed = true;
    clearTimeout(downTimer);
    clearTimeout(floorTimer);
    clearInterval(mediaTimer);
    muter.dispose();
    mic.getTracks().forEach((t) => t.stop());
    channel?.close();
    pc.close();
  };

  try {
    pc.ontrack = (e) => {
      d.audioEl.srcObject = e.streams?.[0] ?? new MediaStream([e.track]);
      d.audioEl.play().then(watchMedia, () => {
        d.onAudioBlocked?.();
        d.onSignal?.({ kind: 'blocked' });
      });
      watchPlaying();
    };
    // Order matters: tracks and the data channel exist before the offer is made.
    mic.getAudioTracks().forEach((t) => pc.addTrack(t, mic));
    channel = pc.createDataChannel('oai-events');
    // A dropped media path is the agent being down: the screen, the count and the buttons carry on.
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      d.onSignal?.({ kind: 'pc', state: st });
      if (st === 'failed' || st === 'disconnected') {
        if (downTimer === undefined && !reportedDown) {
          downTimer = setTimeout(() => {
            downTimer = undefined;
            reportedDown = true;
            d.onEvent({ event: 'listening', data: { status: 'agent_down' } });
          }, d.downAfterMs ?? 5000);
        }
      } else if (st === 'connected') {
        clearTimeout(downTimer);
        downTimer = undefined;
        if (reportedDown) {
          reportedDown = false;
          d.onEvent({ event: 'listening', data: { status: 'on' } });
        }
      }
    };
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc);

    const res = await d.fetch(`${base}/session`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sdp: pc.localDescription?.sdp ?? '', lang: d.lang, ...(d.cprRunning ? { cprRunning: true } : {}), ...(d.opened ? { opened: true } : {}) }),
    });
    if (res.status === 409) throw new AgentConnectError('session_live');
    if (!res.ok) throw new AgentConnectError(res.status === 503 ? 'agent_unavailable' : 'connect_failed');
    sessionCreated = true;
    const answer = (await res.json()) as { sdp: string; handoverId?: unknown };
    const sdp = answer.sdp;
    if (typeof answer.handoverId === 'string') handoverId = answer.handoverId;
    // Subscribe before the answer is applied: the stream's first events (the floor, and the mute while the screen
    // waits) must not be missed, and the media path cannot make sound before it has the answer.
    stream = openStream();
    await pc.setRemoteDescription({ type: 'answer', sdp });
  } catch (err) {
    // The server may already hold a session (and may have started CPR) for a client that is giving up: end it, so it does
    // not hold a session slot until the time limit. Best effort; the local screen carries on regardless.
    if (sessionCreated) {
      try {
        void d.fetch(`${base}/end`, { method: 'POST', headers, body: '{}' }).catch(() => undefined);
      } catch {
        /* nothing more to do */
      }
    }
    release();
    throw err instanceof AgentConnectError ? err : new AgentConnectError('connect_failed');
  }
  if (d.fromCall && !floorGranted) floorTimer = setTimeout(failFloor, FLOOR_WAIT_MS);

  return {
    played: (confirmationId) => post('played', { confirmationId }),
    voiceEnded: (confirmationId) => post('voice-ended', { confirmationId }),
    audioLevel: async () => {
      try {
        const st = await pc.getStats();
        let lvl = 0;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        st.forEach((r: any) => {
          if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio') && typeof r.audioLevel === 'number') lvl = Math.max(lvl, r.audioLevel);
        });
        return lvl;
      } catch {
        return 0;
      }
    },
    clipEnded: (line) => {
      post('clip-ended', { line });
      ready();
    },
    button: press,
    muteVoice,
    close: release,
  };

  function openStream(): StreamHandle {
    return d.EventSource(
    `${base}/stream`,
    { headers: { 'x-incident-token': d.token } },
    (name, data) => {
    if (!EVENT_NAMES.has(name)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const ev = { event: name, data: parsed } as AgentStreamEvent;
    if (ev.event === 'mute' && typeof ev.data?.ms === 'number') muteVoice(ev.data.ms); // at once, before any screen work
    if (ev.event === 'unmute') muter.release();
    if (ev.event === 'voice_ask' && typeof ev.data?.confirmationId === 'number') d.onVoiceAsk?.(ev.data.confirmationId);
    if (ev.event === 'floor' && ev.data?.holder === 'web') {
      floorGranted = true;
      clearTimeout(floorTimer);
      muter.hold?.(false); // the only thing that lifts a call link's silence
    }
    d.onEvent(ev);
    },
    {
      onOpen: () => d.onEvent({ event: 'stream_open' }),
      onFatal: (status) => d.onEvent({ event: 'ended', data: { reason: `stream_${status}` } }),
    },
  );
  }
}
