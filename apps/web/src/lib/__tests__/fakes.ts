/**
 * Reusable fakes for testing apps/web/src/lib in plain node (no browser, no jsdom).
 * Call `installBrowser()` in beforeEach and `uninstallBrowser()` in afterEach.
 * Timers are not faked here: use `vi.useFakeTimers()` in the test; the fake `window`
 * forwards setTimeout/setInterval to the global ones at call time so they follow it.
 */
import { vi } from 'vitest';
import type { AudioEngine } from '../audio';


// ---------- window / document / navigator / location ----------

export class FakeWindow extends EventTarget {
  setTimeout = (fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms) as unknown as number;
  setInterval = (fn: () => void, ms?: number) => globalThis.setInterval(fn, ms) as unknown as number;
  clearTimeout = (id: number) => globalThis.clearTimeout(id);
  clearInterval = (id: number) => globalThis.clearInterval(id);
}

export class FakeDocument extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
}

export class FakeTrack {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

export class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
}

export interface FakeNavigator {
  mediaDevices?: { getUserMedia: ReturnType<typeof vi.fn> };
  geolocation?: unknown;
  wakeLock?: unknown;
}

/** An AudioWorkletNode whose `port.onmessage` the test can call to push microphone chunks. */
export class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  static get first(): FakeWorkletNode {
    const n = FakeWorkletNode.instances[0];
    if (!n) throw new Error('no AudioWorkletNode was created');
    return n;
  }
  port: { onmessage: ((e: { data: ArrayBuffer }) => void) | null } = { onmessage: null };
  connected = true;
  constructor(
    readonly ctx: unknown,
    readonly name: string,
  ) {
    FakeWorkletNode.instances.push(this);
  }
  connect(next: unknown) {
    return next;
  }
  disconnect() {
    this.connected = false;
  }
  /** Pretend the worklet produced one chunk of PCM. */
  chunk(bytes = 8) {
    this.port.onmessage?.({ data: new ArrayBuffer(bytes) });
  }
}

// ---------- WebSocket ----------

export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  static get last(): FakeWebSocket {
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!ws) throw new Error('no WebSocket has been opened');
    return ws;
  }

  readyState = FakeWebSocket.CONNECTING;
  binaryType = 'blob';
  sent: (string | ArrayBuffer)[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(d: string | ArrayBuffer) {
    this.sent.push(d);
  }
  /** Client-initiated close, as the real thing: the close event follows. */
  close(code = 1000) {
    this.closedWith = code;
    this.serverClose(code);
  }

  // test controls
  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  serverSend(msg: unknown) {
    this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }
  serverClose(code = 1006) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
  jsonSent() {
    return this.sent.filter((s): s is string => typeof s === 'string').map((s) => JSON.parse(s) as { type: string });
  }
  binarySent() {
    return this.sent.filter((s): s is ArrayBuffer => typeof s !== 'string');
  }
}

// ---------- fetch ----------

export interface FakeReply {
  status?: number;
  json?: unknown;
}
export type FetchHandler = (url: string, init: RequestInit | undefined) => FakeReply | Promise<FakeReply> | 'hang' | 'fail';

export interface FakeFetch {
  fn: ReturnType<typeof vi.fn>;
  /** Every call so far, in order. */
  calls: { url: string; init?: RequestInit; body?: unknown }[];
  /** Replace the handler (e.g. to go offline mid-test). */
  setHandler(h: FetchHandler): void;
}

/**
 * A fetch that answers by handler. 'fail' rejects like a dead network; 'hang' never answers
 * until the request is aborted (like the server-sent-event stream). The default handler serves
 * a working server: config with stt on, incident creation, and accepting every event batch.
 */
export function makeFetch(handler: FetchHandler = defaultServer()): FakeFetch {
  let h = handler;
  const calls: FakeFetch['calls'] = [];
  const fn = vi.fn((input: string, init?: RequestInit) => {
    const url = String(input);
    let body: unknown;
    try {
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      body = undefined;
    }
    calls.push({ url, init, body });
    const r = h(url, init);
    if (r === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
    if (r === 'hang')
      return new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    return Promise.resolve(r).then((x) => ({
      ok: (x.status ?? 200) >= 200 && (x.status ?? 200) < 300,
      status: x.status ?? 200,
      body: null,
      json: () => Promise.resolve(x.json),
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    }));
  });
  return { fn, calls, setHandler: (n) => (h = n) };
}

export const INCIDENT = { id: 'inc1', token: 'tok1', reportUrl: '/r/inc1' };

export function defaultServer(over: { stt?: boolean } = {}): FetchHandler {
  return (url) => {
    if (url === '/api/config') return { json: { stt: over.stt ?? true, translate: false, tts: false } };
    if (url === '/api/incidents') return { json: INCIDENT };
    if (url.endsWith('/net')) return 'hang';
    return { json: {} };
  };
}

/** Event batches the client posted to /events, flattened. */
export function postedEvents(f: FakeFetch) {
  return f.calls.filter((c) => c.url.endsWith('/events')).flatMap((c) => ((c.body as { events?: { kind: string }[] })?.events ?? []));
}

// ---------- AudioEngine ----------

/** The slice of AudioEngine the runtime and SttClient use. Speech resolves at once unless `holdSpeech` is set. */
export class FakeAudio {
  speaking = false;
  voiceOk = true;
  beating = false;
  holdSpeech = false;
  /** Model a queue: lines wait (and can be cancelled) until `startQueued()`. */
  holdStart = false;
  private queued: { lang: string; line: string; onStart?: (ms: number) => void; resolve: () => void }[] = [];
  said: { lang: string; line: string }[] = [];
  private speakers = new Set<(s: boolean) => void>();
  private pending: (() => void)[] = [];
  worklet = { addModule: vi.fn(() => Promise.resolve()) };
  /** Set true to simulate iOS refusing to resume without a tap. */
  resumeBlocked = false;
  private ctxListeners = new Set<() => void>();
  /** Pretend the context changed state on its own (e.g. the phone call ended). */
  setCtxState(state: 'running' | 'suspended' | 'interrupted' | 'closed') {
    this.ctx.state = state;
    for (const f of this.ctxListeners) f();
  }
  ctx = {
    state: 'running' as 'running' | 'suspended' | 'interrupted' | 'closed',
    resume: vi.fn((): Promise<void> => {
      if (!this.resumeBlocked) this.setCtxState('running'); // like the real context, which fires statechange
      return Promise.resolve();
    }),
    addEventListener: vi.fn((t: string, fn: () => void) => void this.ctxListeners.add(fn)),
    removeEventListener: vi.fn((t: string, fn: () => void) => void this.ctxListeners.delete(fn)),
    audioWorklet: this.worklet,
    destination: {},
    createMediaStreamSource: () => ({ connect: (n: unknown) => n, disconnect: () => undefined }),
    createGain: () => ({ gain: { value: 1 }, connect: (n: unknown) => n }),
  };

  preload = vi.fn();
  startBeat = vi.fn(() => void (this.beating = true));
  stopBeat = vi.fn(() => void (this.beating = false));
  cancelSpeech = vi.fn(() => {
    for (const q of this.queued.splice(0)) q.resolve(); // dropped without ever starting
    for (const r of this.pending.splice(0)) r(); // a line playing is cut off
  });
  sayText = vi.fn(() => Promise.resolve());
  beatPhase = () => 0;
  get running() {
    return this.ctx.state === 'running';
  }
  /** A tap: resumes (unless blocked). */
  unlock = vi.fn(() => (this.running ? Promise.resolve() : this.ctx.resume()));

  say = vi.fn((lang: string, line: string, onStart?: (ms: number) => void) => {
    if (this.holdStart) return new Promise<void>((resolve) => this.queued.push({ lang, line, onStart, resolve }));
    this.said.push({ lang, line });
    onStart?.(1000);
    if (!this.holdSpeech) return Promise.resolve();
    return new Promise<void>((res) => this.pending.push(res));
  });
  idle() {
    return Promise.resolve();
  }
  onSpeaking(fn: (s: boolean) => void) {
    this.speakers.add(fn);
    return () => this.speakers.delete(fn);
  }

  // test controls
  setSpeaking(v: boolean) {
    this.speaking = v;
    for (const f of this.speakers) f(v);
  }
  startQueued() {
    for (const q of this.queued.splice(0)) {
      this.said.push({ lang: q.lang, line: q.line });
      q.onStart?.(1000);
      q.resolve();
    }
  }
  finishSpeech() {
    for (const r of this.pending.splice(0)) r();
  }
  asEngine() {
    return this as unknown as AudioEngine;
  }
}

// ---------- install ----------

const KEYS = ['window', 'document', 'navigator', 'location', 'WebSocket', 'AudioWorkletNode', 'fetch'] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

export interface Browser {
  window: FakeWindow;
  document: FakeDocument;
  navigator: FakeNavigator;
  fetch: FakeFetch;
  stream: FakeStream;
}

function setGlobal(k: string, v: unknown) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

export function installBrowser(opts: { handler?: FetchHandler; mic?: 'ok' | 'denied' | 'missing' } = {}): Browser {
  for (const k of KEYS) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  const stream = new FakeStream();
  const window = new FakeWindow();
  const document = new FakeDocument();
  const navigator: FakeNavigator = {};
  if (opts.mic !== 'missing')
    navigator.mediaDevices = {
      getUserMedia: vi.fn(() => (opts.mic === 'denied' ? Promise.reject(new DOMException('no', 'NotAllowedError')) : Promise.resolve(stream))),
    };
  const f = makeFetch(opts.handler);
  FakeWebSocket.instances = [];
  FakeWorkletNode.instances = [];
  setGlobal('window', window);
  setGlobal('document', document);
  setGlobal('navigator', navigator);
  setGlobal('location', { protocol: 'https:', host: 'naadi.test' });
  setGlobal('WebSocket', FakeWebSocket);
  setGlobal('AudioWorkletNode', FakeWorkletNode);
  setGlobal('fetch', f.fn);
  return { window, document, navigator, fetch: f, stream };
}

export function uninstallBrowser() {
  for (const k of KEYS) {
    const d = saved.get(k);
    if (d) Object.defineProperty(globalThis, k, d);
    else delete (globalThis as Record<string, unknown>)[k];
  }
  saved.clear();
}

