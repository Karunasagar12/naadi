import type { Lang, LineId } from '@naadi/core';
import type { AgentAction, AgentConnection, AgentStreamEvent, ClientEvent, OpenStream, StreamHandle } from './agent-client';
import { SttClient, type SttAudio, type SttStatus } from './stt';

/**
 * Browser side of the text transport (Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi). There is no Live voice: the
 * microphone goes to the server's speech proxy (ElevenLabs Scribe), the same listening path the original coach uses
 * (`SttClient`), and every finished transcript is posted to the agent session as a caller utterance. The server decides
 * everything, plays nothing but recorded clips (announced on the same event stream), and stops CPR only by its own rules.
 * Nothing here decides anything about CPR.
 */

const EVENT_NAMES = new Set(['state', 'play', 'mute', 'listening', 'floor', 'ledger', 'ended']);

/** Used when the browser never saw the caller start (a transcript with no earlier partial): start earlier rather than later. */
export const DEFAULT_SPEECH_AGO_MS = 1500;
/** A reply began at least this long before its transcript arrived: the final transcript trails the speech. */
export const MIN_SPEECH_AGO_MS = 900;

export interface ListenerHandlers {
  onStatus(status: 'on' | 'off'): void;
  /** One finished transcript, and how long ago (browser time) the caller began speaking. */
  onFinal(text: string, agoMs: number): void;
}
export interface ListenerHandle {
  stop(): void;
  reconnect(): void;
}

export interface TextConnectDeps {
  incidentId: string;
  token: string;
  lang: Lang;
  /** The phone already began the count at the Start tap: the server starts with compressions running and speaks no opening line. */
  cprRunning?: boolean;
  onEvent: (e: ClientEvent) => void;
  fetch: typeof fetch;
  EventSource: OpenStream;
  /** Starts listening (the microphone to the speech proxy). Called once the session exists. */
  listen: (h: ListenerHandlers) => ListenerHandle;
  /** A press could not be delivered: the screen acts on its local count. */
  onButtonFailed?: (action: AgentAction) => void;
}

export type TextFailure = 'agent_unavailable' | 'session_live' | 'connect_failed';
export class TextConnectError extends Error {
  constructor(readonly reason: TextFailure) {
    super(reason);
    this.name = 'TextConnectError';
  }
}

/**
 * The microphone feed of the original coach, behind the listener interface. The microphone stays open while recorded clips play: a
 * frightened caller talks over the opening line, and the server already refuses what that would let through (a reply that began
 * before the confirming question ended is never evaluated; the question or a clip heard back is never a reply). `mutedWhile`
 * is there for a caller that wants the original coach's "deaf while speaking" behaviour.
 */
export function sttListener(args: {
  ctx: AudioContext;
  incident: { id: string; token: string };
  lang: Lang;
  mutedWhile?: () => boolean;
  now?: () => number;
  client?: (audio: SttAudio, h: ConstructorParameters<typeof SttClient>[3]) => Pick<SttClient, 'start' | 'stop' | 'reconnect'>;
}): (h: ListenerHandlers) => ListenerHandle {
  return (h) => {
    const now = args.now ?? (() => performance.now());
    const muted = args.mutedWhile ?? (() => false);
    const subs = new Set<(s: boolean) => void>();
    let prev = false;
    const poll = setInterval(() => {
      const v = muted();
      if (v === prev) return;
      prev = v;
      for (const f of [...subs]) f(v);
    }, 100);
    const audio: SttAudio = {
      ctx: args.ctx,
      get speaking() {
        return muted();
      },
      onSpeaking(fn) {
        subs.add(fn);
        return () => void subs.delete(fn);
      },
    };
    let startedAt: number | null = null;
    const handlers = {
      onStatus: (s: SttStatus) => h.onStatus(s === 'listening' ? 'on' : 'off'),
      onFinal: (heard: { text: string }) => {
        const ago = startedAt === null ? DEFAULT_SPEECH_AGO_MS : Math.max(now() - startedAt, MIN_SPEECH_AGO_MS);
        startedAt = null;
        h.onFinal(heard.text, Math.round(ago));
      },
      onSpeech: (talking: boolean) => {
        if (talking && startedAt === null) startedAt = now();
      },
    };
    const make = args.client ?? ((a, hh) => new SttClient(a, args.incident, args.lang, hh));
    const client = make(audio, handlers as ConstructorParameters<typeof SttClient>[3]);
    void client.start();
    return {
      stop: () => {
        clearInterval(poll);
        client.stop();
      },
      reconnect: () => client.reconnect(),
    };
  };
}

export async function connectTextAgent(d: TextConnectDeps): Promise<AgentConnection> {
  const base = `/api/agent/${encodeURIComponent(d.incidentId)}`;
  const headers = { 'content-type': 'application/json', 'x-incident-token': d.token };
  let closed = false;
  let listener: ListenerHandle | null = null;
  let stream: StreamHandle | null = null;

  const send = (path: string, body: unknown) => d.fetch(`${base}/${path}`, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true });
  type Sent = { kind: 'ok' } | { kind: 'retry' } | { kind: 'final' };
  const attempt = (path: string, body: unknown): Promise<Sent> =>
    send(path, body).then(
      (r): Sent => (r.ok ? { kind: 'ok' } : r.status >= 500 || r.status === 408 || r.status === 425 || r.status === 429 ? { kind: 'retry' } : { kind: 'final' }),
      (): Sent => ({ kind: 'retry' }),
    );
  /** Fire and forget with one retry. */
  const post = (path: string, body: unknown) => {
    void attempt(path, body).then((r) => {
      if (r.kind === 'retry') setTimeout(() => (closed ? undefined : void attempt(path, body)), 500);
    });
  };

  // A button press is kept until delivered; after the second failed try the screen acts on its local count.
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
        if (r.kind === 'final' || tries >= 60) return fail();
        if (tries >= 2) fail();
        setTimeout(run, tries === 1 ? 500 : 2000);
      });
    };
    run();
  };

  const res = await d.fetch(`${base}/text-session`, { method: 'POST', headers, body: JSON.stringify({ lang: d.lang, ...(d.cprRunning ? { cprRunning: true } : {}) }) }).catch(() => null);
  if (!res) throw new TextConnectError('connect_failed');
  if (res.status === 409) throw new TextConnectError('session_live');
  if (!res.ok) throw new TextConnectError(res.status === 503 ? 'agent_unavailable' : 'connect_failed');

  // The session exists: if anything below fails, ask the server to end it, so it does not hold a slot until its time limit.
  const endSession = () => {
    try {
      void d.fetch(`${base}/end`, { method: 'POST', headers, body: '{}' }).catch(() => undefined);
    } catch {
      /* best effort; the local screen carries on regardless */
    }
  };
  try {
    return await wire();
  } catch (err) {
    closed = true;
    (listener as ListenerHandle | null)?.stop();
    (stream as StreamHandle | null)?.close();
    endSession();
    throw err instanceof TextConnectError ? err : new TextConnectError('connect_failed');
  }

  async function wire(): Promise<AgentConnection> {
  // Subscribe before listening: the first events (state, the opening lines) must not be missed.
  stream = d.EventSource(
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
      d.onEvent({ event: name, data: parsed } as AgentStreamEvent);
    },
    {
      onOpen: () => d.onEvent({ event: 'stream_open' }),
      onFatal: (status) => d.onEvent({ event: 'ended', data: { reason: `stream_${status}` } }),
    },
  );

  listener = d.listen({
    onStatus: (status) => d.onEvent({ event: 'listening', data: { status } }),
    onFinal: (text, agoMs) => {
      const t = text.trim().slice(0, 500);
      if (t) post('utterance', { text: t, agoMs });
    },
  });

  return {
    played: (confirmationId) => post('played', { confirmationId }),
    clipEnded: (line: LineId) => post('clip-ended', { line }),
    button: press,
    muteVoice: () => undefined, // there is no Live voice to mute
    close: () => {
      closed = true;
      listener?.stop();
      stream?.close();
    },
  };
  }
}
