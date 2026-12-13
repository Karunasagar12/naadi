import { isLang, type Lang, type Phase } from '@naadi/core';
import type { AgentAction, AgentConnection, AgentStep, ClientEvent } from './agent-client';
import type { C2LiveLabels } from './coach2-labels';
import type { PlayEvent } from './coach2-audio';

/** Pure logic for the live /coach2 screens: what the server's events mean on screen. */

export type Screen = AgentStep;

/** The same mapping the server uses for `state.step`; the leash page derives its step from ledger phases. */
export function stepOfPhase(phase: Phase): AgentStep {
  switch (phase) {
    case 'IDLE':
    case 'LISTEN':
      return 'start';
    case 'ASK_RESPONSIVE':
    case 'CONSCIOUS':
      return 'shout';
    case 'ASK_BREATHING':
      return 'breathing';
    case 'POSITION':
      return 'hands';
    case 'CPR':
    case 'CONFIRM_BREATHING':
    case 'CONFIRM_AMBULANCE':
      return 'push';
    case 'RECOVERY':
      return 'recovery';
    case 'HANDOVER':
      return 'handover';
  }
}

export interface LiveView {
  step: AgentStep;
  counting: boolean;
  /** Elapsed CPR time as the server last reported it, and the client clock when it arrived. */
  cprMs: number;
  cprAt: number;
  version: number;
  listening: 'on' | 'off' | 'agent_down';
  ended: boolean;
  /** The count was started by the Start tap on this phone and the server has not yet said compressions are running. */
  localStart: boolean;
}

export const initialView: LiveView = { step: 'start', counting: false, cprMs: 0, cprAt: 0, version: -1, listening: 'on', ended: false, localStart: false };

/**
 * Start was tapped: the push screen and the count begin now, before the Live session has connected. The server is told
 * compressions are running (`cprRunning`), and until its first counting state arrives its opening states are not shown.
 */
export function startedView(v: LiveView, nowMs: number): LiveView {
  return { ...v, step: 'push', counting: true, cprMs: 0, cprAt: nowMs, localStart: true };
}

export function reduceView(v: LiveView, ev: ClientEvent, nowMs: number): LiveView {
  switch (ev.event) {
    case 'stream_open':
      // A new stream connection: its first state is the truth even if the server restarted and counts from 0.
      return { ...v, version: -1 };
    case 'state':
      // An older state never overwrites a newer one; an equal one is the replay after a reconnect.
      if (ev.data.version < v.version) return v;
      // After a Start tap the server's opening states (it has not heard it yet) must not take the count away. A stop it shows is believed.
      if (v.localStart && !ev.data.counting && ev.data.step !== 'recovery' && ev.data.step !== 'handover') return v;
      return { ...v, step: ev.data.step, counting: ev.data.counting, cprMs: ev.data.cprMs, cprAt: nowMs, version: ev.data.version, localStart: false };
    case 'listening':
      return { ...v, listening: ev.data.status };
    case 'ended':
      return { ...v, ended: true };
    default:
      return v;
  }
}

/**
 * The session ended (or its stream was refused for good). Before compressions started, today's coach is the
 * safe place to be. Once they have started, nobody is sent back to the beginning mid-CPR: stay on this screen
 * with the local count and the buttons.
 */
export function endedAction(v: LiveView): 'fallback' | 'stay' {
  return v.step === 'push' || v.step === 'recovery' || v.step === 'handover' || v.counting ? 'stay' : 'fallback';
}

/**
 * What a button press does on this phone when the press could not be delivered (or the session is gone). The
 * stop buttons stop the local count; the others do the obvious local thing. A later `state` event from the
 * server replaces all of it: the server's state wins.
 */
export function degradedButton(v: LiveView, action: AgentAction): LiveView {
  switch (action) {
    case 'breathing':
      return { ...v, counting: false, step: 'recovery' };
    case 'crew':
      return { ...v, counting: false, step: 'handover' };
    case 'ready':
    case 'resume':
      return { ...v, counting: true, step: 'push' };
    case 'not_breathing':
      return { ...v, counting: false, step: 'hands' };
    case 'reset':
      return { ...v, counting: false, step: 'start' };
  }
}

/**
 * What a button press does. With no connected session (the first connection is pending, or failed) it acts on the local
 * count at once AND is kept for the server in case the session does connect; a failed connection can never leave it
 * unapplied. With a connected session the server decides and its state wins. After the session ended it is local only.
 */
export function pressPlan(v: Pick<LiveView, 'ended'>, connected: boolean): { local: boolean; send: boolean } {
  if (v.ended) return { local: true, send: false };
  return { local: !connected, send: true };
}

export const screenFor = (v: LiveView): Screen => v.step;

export interface StepActions {
  /** The two large stop buttons ("They're breathing", "Ambulance crew is here"). */
  stops: boolean;
  primary: { label: keyof C2LiveLabels; action: AgentAction } | null;
}

export function actionsFor(step: AgentStep): StepActions {
  switch (step) {
    case 'start':
      return { stops: false, primary: null };
    case 'hands':
      return { stops: true, primary: { label: 'handsReady', action: 'ready' } };
    case 'recovery':
      return { stops: false, primary: { label: 'notBreathing', action: 'not_breathing' } };
    case 'handover':
      return { stops: false, primary: { label: 'resume', action: 'resume' } };
    default:
      return { stops: true, primary: null };
  }
}

export type Route = 'live' | 'preview' | 'fallback';

/** The six languages that reach the agent as text (the speech proxy listens, recorded clips speak); English and Hindi use GPT-Live. */
export const TEXT_LANGS: readonly Lang[] = ['ta', 'te', 'kn', 'ml', 'bn', 'mr'];
export const isTextLang = (l: Lang): boolean => TEXT_LANGS.includes(l);

/**
 * Live with a server agent: English and Hindi on GPT-Live, and the six other languages when the server can also listen for them
 * (`stt`: the speech proxy) and speak for them (`voices`: the recorded clips; without them a confirming question is silent and no stop could ever be accepted). `?preview=1` keeps the scripted preview; in every other case today's coach.
 */
export function liveRoute(cfg: { agent?: boolean; stt?: boolean; voices?: boolean }, lang: Lang, preview: boolean): Route {
  if (preview) return 'preview';
  if (cfg.agent !== true) return 'fallback';
  if (lang === 'en' || lang === 'hi') return 'live';
  return isTextLang(lang) && cfg.stt === true && cfg.voices === true ? 'live' : 'fallback';
}

export function fallbackPath(lang: Lang): string {
  return `/coach?mode=practice&lang=${lang}`;
}

export function leashTokenOf(reportUrl: string): string {
  return reportUrl.split('/').filter(Boolean).pop() ?? '';
}

export interface PracticeIncident {
  id: string;
  token: string;
  leashToken: string;
}

export async function createPracticeIncident(fetchImpl: typeof fetch, lang: Lang): Promise<PracticeIncident> {
  const res = await fetchImpl('/api/incidents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'practice', lang }) });
  if (!res.ok) throw new Error(`incident ${res.status}`);
  const h = (await res.json()) as { id: string; token: string; reportUrl: string };
  return { id: h.id, token: h.token, leashToken: leashTokenOf(h.reportUrl) };
}

/** An incident a link from the phone line names: `/coach2?i=<id>&t=<token>&lang=<lang>`. */
export interface JoinLink {
  id: string;
  token: string;
}

const LINK_PART = /^[A-Za-z0-9_-]{1,64}$/;

/** The incident the link names, or null for a plain /coach2 (or anything that does not look like one of our links). */
export function joinFromParams(p: URLSearchParams): JoinLink | null {
  const id = p.get('i');
  const token = p.get('t');
  return id && token && LINK_PART.test(id) && LINK_PART.test(token) ? { id, token } : null;
}

export interface AddressEnv {
  hash: string;
  pathname: string;
  search: string;
  /** `history.state` of this entry. */
  state: unknown;
  replace: (state: unknown, url: string) => void;
}

/**
 * The link from the phone line carries the incident and its token in the fragment, which never reaches a server log
 * or a referrer. It is read once, then removed from the address bar; the join is kept in this history entry's state,
 * so a reload mid-push still joins the same incident instead of starting a second coach.
 */
export function takeJoinFromAddress(env: AddressEnv): { join: JoinLink | null; lang: string | null } {
  const fromHash = new URLSearchParams(env.hash.replace(/^#/, ''));
  const join = joinFromParams(fromHash);
  if (join) {
    const lang = fromHash.get('lang');
    env.replace({ naadiJoin: { ...join, lang } }, env.pathname + env.search);
    return { join, lang };
  }
  const kept = (env.state as { naadiJoin?: { id?: unknown; token?: unknown; lang?: unknown } } | null)?.naadiJoin;
  if (kept && typeof kept.id === 'string' && typeof kept.token === 'string' && LINK_PART.test(kept.id) && LINK_PART.test(kept.token)) {
    return { join: { id: kept.id, token: kept.token }, lang: typeof kept.lang === 'string' ? kept.lang : null };
  }
  return { join: null, lang: null };
}

export interface JoinOptions {
  sleep?: (ms: number) => Promise<void>;
  /** The screen went away: stop retrying. */
  stopped?: () => boolean;
  /** Called once, the first time the server could not be asked: the screen shows one calm "Connecting..." line. */
  onWaiting?: () => void;
}

/**
 * The incident the Start button works on. With a link from the phone line it is that incident, never a new one,
 * while a call may still be coaching. Only a 404 or 410 (the incident is gone) behaves as a fresh /coach2; any other
 * failure is retried every 2 s, so a hiccup cannot start a second voice beside the call.
 */
export async function incidentForStart(fetchImpl: typeof fetch, lang: Lang, join: JoinLink | null, opts: JoinOptions = {}): Promise<PracticeIncident> {
  if (!join) return createPracticeIncident(fetchImpl, lang);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let told = false;
  for (;;) {
    if (opts.stopped?.()) throw new Error('screen gone');
    let status = 0;
    const ctl = new AbortController();
    try {
      // The server's stream answers 404 for an incident or token it does not know. Only its status is read.
      const res = await fetchImpl(`/api/agent/${encodeURIComponent(join.id)}/stream`, { headers: { 'x-incident-token': join.token }, signal: ctl.signal });
      status = res.status;
      void res.body?.cancel?.().catch(() => undefined);
    } catch {
      status = 0;
    }
    ctl.abort();
    if (status === 200) return { id: join.id, token: join.token, leashToken: '' };
    if (status === 404 || status === 410) return createPracticeIncident(fetchImpl, lang);
    if (!told) {
      told = true;
      opts.onWaiting?.();
    }
    await sleep(2000);
  }
}

export function langParam(v: string | null, saved: Lang | null): Lang {
  return isLang(v) ? v : (saved ?? 'en');
}

/** Resolves with `fallback` if `p` has not settled within `ms`. */
export function withTimeout<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      },
    );
  });
}

/** Calls made before the connection exists (a clip that ends early) wait here and are sent, in order, once it does. */
export class Outbox {
  private conn: AgentConnection | null = null;
  private queue: Array<(c: AgentConnection) => void> = [];

  private run(fn: (c: AgentConnection) => void) {
    if (this.conn) fn(this.conn);
    else this.queue.push(fn);
  }
  played(id: number) {
    this.run((c) => c.played(id));
  }
  clipEnded(line: Parameters<AgentConnection['clipEnded']>[0]) {
    this.run((c) => c.clipEnded(line));
  }
  button(action: AgentAction) {
    this.run((c) => c.button(action));
  }
  attach(c: AgentConnection) {
    this.conn = c;
    const q = this.queue;
    this.queue = [];
    q.forEach((fn) => fn(c));
  }
}

export interface StartDeps {
  /** Requested inside the tap, before any await, so the browser keeps the gesture. */
  mic: Promise<MediaStream>;
  createIncident: () => Promise<PracticeIncident>;
  connect: (inc: PracticeIncident) => Promise<AgentConnection>;
  isDisposed: () => boolean;
  onConnected: (conn: AgentConnection, inc: PracticeIncident) => void;
  onFallback: () => void;
  /**
   * True when a connection that fails (or is too slow) leaves the caller on this screen with the recorded first instruction, the
   * local count and the buttons: nobody is sent back to the start. False (a page opened from a call link): today's coach.
   */
  carryOn?: () => boolean;
  onCarryOn?: () => void;
  /** Live has this long, from the moment the microphone is ready, to connect; then the local fallback takes over. */
  connectTimeoutMs?: number;
  /** Never longer than this from the tap (an unanswered permission prompt does not hold the caller in silence for ever). */
  maxWaitMs?: number;
  /** A connection that arrived after the fallback took over: the server session it holds must be ended. */
  onLate?: (conn: AgentConnection, inc: PracticeIncident) => void;
}

export const CONNECT_TIMEOUT_MS = 4000;
export const CONNECT_MAX_WAIT_MS = 15_000;

/**
 * Start the live coach. Any failure releases the microphone and falls back (on /coach2: carry on locally; from a call link: today's
 * coach). If Live has not connected within `connectTimeoutMs` of the microphone being ready, the same fallback runs, and a
 * connection that arrives later is handed to `onLate` to be ended. If the screen went away before the connection arrived, the
 * connection is closed and nothing else happens.
 */
export async function runStart(d: StartDeps): Promise<void> {
  const releaseMic = () => void d.mic.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
  const fallBack = () => {
    releaseMic();
    if (d.isDisposed()) return;
    if (d.carryOn?.() && d.onCarryOn) d.onCarryOn();
    else d.onFallback();
  };
  let incident: PracticeIncident | null = null;
  const flow = (async () => {
    const inc = await d.createIncident();
    incident = inc;
    return { inc, conn: await d.connect(inc) };
  })();
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const late = new Promise<'late'>((resolve) => {
    if (!d.connectTimeoutMs) return;
    const cap = setTimeout(() => resolve('late'), d.maxWaitMs ?? CONNECT_MAX_WAIT_MS);
    timers.push(cap);
    d.mic.then(
      () => {
        clearTimeout(cap);
        timers.push(setTimeout(() => resolve('late'), d.connectTimeoutMs));
      },
      () => undefined,
    );
  });
  flow.catch(() => undefined);
  try {
    const first = await Promise.race([flow, late]);
    if (first === 'late') {
      // Too slow: carry on locally now. Whatever Live does later is ended, not used.
      fallBack();
      void flow.then(
        ({ inc, conn }) => {
          if (d.onLate) d.onLate(conn, inc);
          else conn.close();
        },
        () => undefined,
      );
      return;
    }
    const { inc, conn } = first;
    if (d.isDisposed()) {
      conn.close();
      return;
    }
    d.onConnected(conn, inc);
  } catch {
    void incident;
    fallBack();
  } finally {
    timers.forEach(clearTimeout);
  }
}

/** Recorded lines one after the other, each when the previous has ended (the player plays one at a time). */
export async function playInOrder(
  player: { playing: boolean; play: (ev: PlayEvent) => Promise<void> },
  lang: Lang,
  lines: Array<PlayEvent['line']>,
  opts: { sleep?: (ms: number) => Promise<void>; stopped?: () => boolean } = {},
): Promise<void> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const line of lines) {
    if (opts.stopped?.()) return;
    void player.play({ line, lang });
    await sleep(60); // `playing` is set as the clip starts
    while (player.playing && !opts.stopped?.()) await sleep(120);
  }
}

/** Resolves when the player is not playing (or after `capMs`, or when the screen is gone): a clip that is playing is not cut off. */
export async function whenIdle(
  player: { playing: boolean } | null,
  stopped: () => boolean = () => false,
  opts: { sleep?: (ms: number) => Promise<void>; capMs?: number } = {},
): Promise<void> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cap = opts.capMs ?? 6000;
  for (let waited = 0; player?.playing && waited < cap && !stopped(); waited += 100) await sleep(100);
}

/** How the Start tap behaves for one kind of page. English and Hindi on a plain /coach2 open Live at once with a 4 s limit; nothing else does. */
export function startPolicy(a: { text: boolean; join: boolean }): { liveLimit: boolean; openingAtTap: boolean; countAtTap: boolean } {
  return { liveLimit: !a.text && !a.join, openingAtTap: !a.text && !a.join, countAtTap: a.text && !a.join };
}

/** The count's own clock: English and Hindi (Live) are one unbroken count; the six text languages are exactly as on main. */
export function countClock(lang: Lang): { continuous: boolean } {
  return { continuous: !isTextLang(lang) };
}

/**
 * The fallback takes over (Live was too slow or failed): does it start the local count? Not once the caller has pressed a stop
 * button (a press is final), and not when the count is already running or the screen is past the opening.
 */
export function carryOnStartsCount(v: LiveView, stopPressed: boolean, join: boolean): boolean {
  if (join || stopPressed || v.counting || v.ended) return false;
  return v.step === 'start' || v.step === 'shout' || v.step === 'breathing' || v.step === 'hands';
}

/** The media path dropped (the page reported the agent down) before compressions started, on a page with the 4 s limit: fall back. */
export function dropFallsBack(v: LiveView, liveLimit: boolean, stopPressed: boolean): boolean {
  return liveLimit && !stopPressed && !v.counting && !v.ended && (v.step === 'start' || v.step === 'shout' || v.step === 'breathing' || v.step === 'hands');
}

/**
 * Exactly one source of state at any time: Live's events, until the local fallback takes over; then only the local count.
 * After `takeOver`, every event from the Live session (a late `counting: false`, a late `play`) is dropped.
 */
export class SingleSource {
  private fallback = false;
  get tookOver(): boolean {
    return this.fallback;
  }
  /** True the first time only: the caller of `takeOver` then starts the fallback. */
  takeOver(): boolean {
    if (this.fallback) return false;
    this.fallback = true;
    return true;
  }
  reset(): void {
    this.fallback = false;
  }
  /** Should an event from the Live session be applied? */
  accepts(): boolean {
    return !this.fallback;
  }
}
