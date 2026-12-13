import { isLang, type Lang, type Phase } from '@naadi/core';
import type { AgentAction, AgentConnection, AgentStep, ClientEvent } from './agent-client';
import type { C2LiveLabels } from './coach2-labels';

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

/** Live only with a server agent and en/hi; `?preview=1` keeps the scripted preview; otherwise today's coach. */
export function liveRoute(cfg: { agent?: boolean }, lang: Lang, preview: boolean): Route {
  if (preview) return 'preview';
  return cfg.agent === true && (lang === 'en' || lang === 'hi') ? 'live' : 'fallback';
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
  /** True when the count is already running on this phone (Start tapped): a failed connection then carries on instead of leaving. */
  countRuns?: () => boolean;
  onCarryOn?: () => void;
}

/**
 * Start the live coach. Any failure releases the microphone and falls back to today's coach. If the screen
 * went away before the connection arrived, the connection is closed and nothing else happens.
 */
export async function runStart(d: StartDeps): Promise<void> {
  const releaseMic = () => void d.mic.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
  try {
    const inc = await d.createIncident();
    const conn = await d.connect(inc);
    if (d.isDisposed()) {
      conn.close();
      return;
    }
    d.onConnected(conn, inc);
  } catch {
    releaseMic();
    if (d.isDisposed()) return;
    if (d.countRuns?.() && d.onCarryOn) d.onCarryOn();
    else d.onFallback();
  }
}
