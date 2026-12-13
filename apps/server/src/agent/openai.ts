import { WebSocket } from 'ws';

/**
 * The only place the server talks to OpenAI. Everything else depends on the `OpenAIClient` interface so
 * tests inject `fakeOpenAI()` and never touch the network.
 *
 * The key is used only in request headers. It is never logged, and no error thrown from here contains the
 * key, a header or a response body.
 */

export interface LiveSideband {
  send(ev: object): void;
  close(): void;
  onEvent(cb: (ev: any) => void): void;
  onClose(cb: () => void): void;
}

/** A Live session a phone call opened over WebSocket: the socket carries events and the call's audio both ways. */
export interface LiveCallSocket extends LiveSideband {
  /** Resolves with the session id once the session started; rejects if it could not (refused format, error, closed). */
  ready: Promise<string>;
  sendAudio(audio: Buffer): void;
  onAudio(cb: (audio: Buffer) => void): void;
}

export interface DecisionAnswer {
  name: string;
  choice: string;
  confidence: number;
}

/** One function call the reasoning model chose. */
export interface BrainCall {
  name: string;
  arguments: string;
}

export interface OpenAIClient {
  /** POST /v1/live/sessions, notes section 6. */
  createWebrtcSession(session: object, sdp: string): Promise<{ id: string; sdp: string }>;
  /** wss://api.openai.com/v1/live/sessions/{id}/attach */
  attach(sessionId: string): LiveSideband;
  /** wss://api.openai.com/v1/live/sessions: opens a Live session for a phone call and starts it with `session`. */
  connectLive(session: object): LiveCallSocket;
  /** End a paid session with a fresh sideband (used when ours was lost, or never attached). Never throws. */
  closeSession(sessionId: string): void;
  /** POST /v1/responses: one round of the reasoning model, with tools. Returns the function calls it chose (its own words are never used). */
  respond(req: { model: string; instructions: string; input: string; tools: object[] }): Promise<BrainCall[]>;
  /** POST /v1/decisions */
  decide(input: Array<{ role: 'assistant' | 'user'; content: string }>, questions: object[]): Promise<DecisionAnswer[]>;
}

export class OpenAIError extends Error {
  constructor(readonly what: string, readonly status?: number) {
    super(status ? `openai ${what} failed (${status})` : `openai ${what} failed`);
    this.name = 'OpenAIError';
  }
}

export interface RealOpenAIOptions {
  httpBase?: string;
  wsBase?: string;
}

const DECISIONS_MODEL = 'gpt-6-luna';
/** Replayed events are recognised for this many recent ids. */
const MAX_SEEN_IDS = 2000;

export function realOpenAI(key: string, opts: RealOpenAIOptions = {}): OpenAIClient {
  const httpBase = (opts.httpBase ?? 'https://api.openai.com').replace(/\/$/, '');
  const wsBase = (opts.wsBase ?? 'wss://api.openai.com').replace(/\/$/, '');

  /** POST JSON; throws a message that carries neither the key nor the response body. */
  async function post(what: string, path: string, body: unknown): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${httpBase}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new OpenAIError(what);
    }
    if (!res.ok) throw new OpenAIError(what, res.status);
    try {
      return await res.json();
    } catch {
      throw new OpenAIError(what, res.status);
    }
  }

  function attach(sessionId: string): LiveSideband {
    const ws = new WebSocket(`${wsBase}/v1/live/sessions/${encodeURIComponent(sessionId)}/attach`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const eventCbs: Array<(ev: any) => void> = [];
    const closeCbs: Array<() => void> = [];
    const pending: string[] = [];
    const seenIds = new Set<string>();
    let closed = false;
    let closing = false;
    const fireClose = () => {
      if (closed) return;
      closed = true;
      for (const cb of closeCbs) cb();
    };
    ws.on('open', () => {
      for (const m of pending.splice(0)) ws.send(m);
      // A close was asked for while still connecting: the queued messages (session.close) have gone out, now let go.
      if (closing) ws.close();
    });
    ws.on('message', (data) => {
      let ev: any;
      try {
        ev = JSON.parse(data.toString());
      } catch {
        return;
      }
      // Attach replays the last few seconds: an event we already delivered is dropped.
      const id = ev && typeof ev.event_id === 'string' ? ev.event_id : null;
      if (id) {
        if (seenIds.has(id)) return;
        seenIds.add(id);
        if (seenIds.size > MAX_SEEN_IDS) seenIds.delete(seenIds.values().next().value!);
      }
      for (const cb of eventCbs) cb(ev);
    });
    ws.on('close', fireClose);
    // Never log the error: it can carry the request URL and headers.
    ws.on('error', () => fireClose());
    return {
      send(ev) {
        const m = JSON.stringify(ev);
        if (ws.readyState === WebSocket.OPEN) ws.send(m);
        else if (ws.readyState === WebSocket.CONNECTING && pending.length < 50) pending.push(m);
      },
      close() {
        // Graceful: what was sent (session.close) is flushed first. A socket still connecting is closed once it
        // opens. Either way it is cut after 3 s so nothing hangs.
        closing = true;
        if (ws.readyState === WebSocket.OPEN) ws.close();
        const cut = setTimeout(() => {
          if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
        }, 3000);
        cut.unref?.();
        fireClose();
      },
      onEvent: (cb) => void eventCbs.push(cb),
      onClose: (cb) => void closeCbs.push(cb),
    };
  }

  function connectLive(session: object): LiveCallSocket {
    const ws = new WebSocket(`${wsBase}/v1/live/sessions`, { headers: { authorization: `Bearer ${key}` } });
    const eventCbs: Array<(ev: any) => void> = [];
    const audioCbs: Array<(a: Buffer) => void> = [];
    const closeCbs: Array<() => void> = [];
    const pending: string[] = [];
    let started = false;
    let closed = false;
    let closing = false;
    let settle: { ok: (id: string) => void; fail: () => void } | null = null;
    const ready = new Promise<string>((ok, fail) => (settle = { ok, fail: () => fail(new OpenAIError('live start')) }));
    ready.catch(() => {});
    const fireClose = () => {
      if (closed) return;
      closed = true;
      settle?.fail();
      for (const cb of closeCbs) cb();
    };
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'session.start', session }));
      for (const m of pending.splice(0)) ws.send(m);
      if (closing) ws.close();
    });
    ws.on('message', (data) => {
      let ev: any;
      try {
        ev = JSON.parse(data.toString());
      } catch {
        return;
      }
      const type = ev && typeof ev === 'object' ? ev.type : null;
      if (type === 'session.output_audio.delta') {
        if (typeof ev.delta === 'string') for (const cb of audioCbs) cb(Buffer.from(ev.delta, 'base64'));
        return;
      }
      if (!started && type === 'session.started') {
        started = true;
        const id = ev?.session?.id;
        if (typeof id === 'string') settle?.ok(id);
        else settle?.fail();
      }
      // An error before the session started (a format it will not take) fails `ready`. No message of ours carries its text.
      if (!started && type === 'error') settle?.fail();
      for (const cb of eventCbs) cb(ev);
    });
    ws.on('close', fireClose);
    ws.on('error', () => fireClose());
    const out = (m: string) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(m);
      else if (ws.readyState === WebSocket.CONNECTING && pending.length < 500) pending.push(m);
    };
    return {
      ready,
      send: (ev) => out(JSON.stringify(ev)),
      sendAudio: (a) => out(JSON.stringify({ type: 'session.input_audio.append', audio: a.toString('base64') })),
      close() {
        closing = true;
        if (ws.readyState === WebSocket.OPEN) ws.close();
        const cut = setTimeout(() => {
          if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
        }, 3000);
        cut.unref?.();
        fireClose();
      },
      onEvent: (cb) => void eventCbs.push(cb),
      onClose: (cb) => void closeCbs.push(cb),
      onAudio: (cb) => void audioCbs.push(cb),
    };
  }

  return {
    connectLive,
    async createWebrtcSession(session, sdp) {
      const r = await post('session create', '/v1/live/sessions', { session, transport: { type: 'webrtc', sdp } });
      const id = r?.session?.id;
      const answer = r?.transport?.sdp;
      if (typeof id !== 'string' || typeof answer !== 'string') throw new OpenAIError('session create', 200);
      return { id, sdp: answer };
    },

    attach,

    closeSession(sessionId) {
      try {
        const sb = attach(sessionId);
        sb.send({ type: 'session.close' });
        sb.close(); // goes out once the socket opens, then lets go
      } catch {
        /* nothing more to do: the session ends by itself at its own limit */
      }
    },

    async respond(req) {
      const r = await post('response', '/v1/responses', {
        model: req.model,
        instructions: req.instructions,
        input: req.input,
        tools: req.tools,
        tool_choice: 'auto',
        parallel_tool_calls: false,
        store: false,
      });
      const out: BrainCall[] = [];
      for (const it of (Array.isArray(r?.output) ? r.output : []) as Array<Record<string, unknown>>) {
        if (it && it.type === 'function_call' && typeof it.name === 'string') out.push({ name: it.name, arguments: typeof it.arguments === 'string' ? it.arguments : '{}' });
      }
      return out;
    },

    async decide(input, questions) {
      const r = await post('decision', '/v1/decisions', {
        model: DECISIONS_MODEL,
        input: input.map((m) => ({
          role: m.role,
          content: [{ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: m.content }],
        })),
        questions,
      });
      const answers: unknown[] = Array.isArray(r?.answers) ? r.answers : [];
      const out: DecisionAnswer[] = [];
      for (const a of answers as Array<Record<string, unknown>>) {
        if (a && a.type === 'choice' && typeof a.name === 'string' && typeof a.choice === 'string' && typeof a.confidence === 'number') {
          out.push({ name: a.name, choice: a.choice, confidence: a.confidence });
        }
      }
      return out;
    },
  };
}

export interface FakeLiveSocket {
  session: any;
  sent: any[];
  audioIn: Buffer[];
  closed: boolean;
  emit(ev: object): void;
  emitAudio(a: Buffer): void;
  /** The connection dropped. */
  drop(): void;
}

export interface FakeOpenAI extends OpenAIClient {
  /** Sockets handed out by `connectLive`, in order. */
  liveSockets: FakeLiveSocket[];
  /** Make the next N `connectLive` calls fail to start (`ready` rejects). */
  failLive: number;
  /** When set, a started Live session stays "starting" (`ready` pending) until it resolves. */
  holdLive: Promise<void> | null;
  /** Make a `connectLive` call fail only when it asks for this audio format type. */
  rejectFormat: string | null;
  sideband: { emit(ev: object): void; sent: object[] };
  /** What `decide` returns next. Push to it before the call. */
  decisions: DecisionAnswer[];
  /** Every createWebrtcSession call, for assertions. */
  created: Array<{ session: any; sdp: string }>;
  /** What `respond` returns next, one entry per call (an empty list when none is queued). */
  responses: BrainCall[][];
  /** Every respond call. */
  respondCalls: Array<{ model: string; instructions: string; input: string; tools: object[] }>;
  /** Make the next respond call throw. */
  failRespond: boolean;
  /** Every decide call. */
  decideCalls: Array<{ input: Array<{ role: string; content: string }>; questions: object[] }>;
  /** Make the next createWebrtcSession throw. */
  failCreate: boolean;
  /** Make attach throw (the session was created but could not be watched). */
  failAttach: boolean;
  /** When set, createWebrtcSession waits for it (a create request that is still outstanding). */
  holdCreate: Promise<void> | null;
  /** Session ids closed through `closeSession`. */
  closedSessions: string[];
  /** Close the sideband as if the connection dropped. */
  dropSideband(): void;
}

export function fakeOpenAI(): FakeOpenAI {
  const eventCbs: Array<(ev: any) => void> = [];
  const closeCbs: Array<() => void> = [];
  const sent: object[] = [];
  let n = 0;
  let ln = 0;
  const f: FakeOpenAI = {
    liveSockets: [],
    failLive: 0,
    holdLive: null,
    rejectFormat: null,
    connectLive(session: any) {
      const evCbs: Array<(e: any) => void> = [];
      const auCbs: Array<(a: Buffer) => void> = [];
      const clCbs: Array<() => void> = [];
      const fs: FakeLiveSocket = {
        session,
        sent: [],
        audioIn: [],
        closed: false,
        emit: (ev) => evCbs.forEach((cb) => cb(ev)),
        emitAudio: (a) => auCbs.forEach((cb) => cb(a)),
        drop() {
          if (fs.closed) return;
          fs.closed = true;
          clCbs.forEach((cb) => cb());
        },
      };
      f.liveSockets.push(fs);
      const refused = f.failLive > 0 || (f.rejectFormat !== null && session?.audio?.format?.type === f.rejectFormat);
      if (f.failLive > 0) f.failLive--;
      const id = `live_call_${++ln}`;
      const ready = refused ? Promise.reject(new OpenAIError('live start')) : f.holdLive ? f.holdLive.then(() => id) : Promise.resolve(id);
      ready.catch(() => {});
      return {
        ready,
        send: (ev) => void (fs.closed || fs.sent.push(ev)),
        sendAudio: (a) => void (fs.closed || fs.audioIn.push(a)),
        close: () => fs.drop(),
        onEvent: (cb) => void evCbs.push(cb),
        onAudio: (cb) => void auCbs.push(cb),
        onClose: (cb) => void clCbs.push(cb),
      };
    },
    sideband: {
      emit(ev) {
        for (const cb of eventCbs) cb(ev);
      },
      sent,
    },
    decisions: [],
    responses: [],
    respondCalls: [],
    failRespond: false,
    created: [],
    decideCalls: [],
    failCreate: false,
    failAttach: false,
    closedSessions: [],
    holdCreate: null,
    async createWebrtcSession(session, sdp) {
      if (f.holdCreate) await f.holdCreate;
      if (f.failCreate) throw new OpenAIError('session create', 500);
      f.created.push({ session, sdp });
      n++;
      return { id: `live_fake_${n}`, sdp: `ANSWER_${n}` };
    },
    attach() {
      if (f.failAttach) throw new OpenAIError('attach');
      return {
        send: (ev) => void sent.push(ev),
        close: () => {
          for (const cb of closeCbs) cb();
        },
        onEvent: (cb) => void eventCbs.push(cb),
        onClose: (cb) => void closeCbs.push(cb),
      };
    },
    closeSession(id) {
      f.closedSessions.push(id);
    },
    async respond(req) {
      f.respondCalls.push(req);
      if (f.failRespond) {
        f.failRespond = false;
        throw new OpenAIError('response', 500);
      }
      return f.responses.shift() ?? [];
    },
    async decide(input, questions) {
      f.decideCalls.push({ input, questions });
      return [...f.decisions];
    },
    dropSideband() {
      for (const cb of closeCbs) cb();
    },
  };
  return f;
}
