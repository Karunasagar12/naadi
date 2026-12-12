import { isLang, type Lang, type Phase } from '@naadi/core';
import type { AgentAction, AgentStep, AgentStreamEvent } from './agent-client';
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
}

export const initialView: LiveView = { step: 'start', counting: false, cprMs: 0, cprAt: 0, version: -1, listening: 'on', ended: false };

export function reduceView(v: LiveView, ev: AgentStreamEvent, nowMs: number): LiveView {
  switch (ev.event) {
    case 'state':
      // An older state never overwrites a newer one; an equal one is the replay after a reconnect.
      if (ev.data.version < v.version) return v;
      return { ...v, step: ev.data.step, counting: ev.data.counting, cprMs: ev.data.cprMs, cprAt: nowMs, version: ev.data.version };
    case 'listening':
      return { ...v, listening: ev.data.status };
    case 'ended':
      return { ...v, ended: true };
    default:
      return v;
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
