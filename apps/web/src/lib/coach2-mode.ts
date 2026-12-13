/**
 * The browser's start logic as one explicit state machine (English and Hindi on a plain /coach2). One mode, one owner of state.
 *
 *   connecting -> live    only when ALL hold, right now: the peer connection is connected (not "was once"), the server said
 *                         listening-on, the remote audio has actually started playing, and the connection object has arrived.
 *   connecting -> local   on the 4 s timeout, agent_down, a connect error, or blocked playback. `local` is final for this page load:
 *                         a connection that completes afterwards is closed at once and its server session ended.
 *   live       -> local   if the agent goes down (the peer connection failed or disconnected for 3 s) before compressions start.
 *   any mode   -> ended   on a stop button. `ended` is terminal; only an explicit new Start (`tap`) leaves it.
 *
 * Server events are applied only in `live` (or in `ended` that began in `live`, where the press was delivered to the server and its
 * state is the truth), and only from the current connection attempt: every event carries the attempt id and anything else is dropped.
 * Pure: the component runs the effects.
 */
export type Mode = 'connecting' | 'live' | 'local' | 'ended';

export interface StartMachine {
  mode: Mode;
  /** The current connection attempt. Events and connections from any other id are stale. */
  attempt: number;
  pc: boolean;
  listening: boolean;
  playing: boolean;
  /** The connection object has been handed over (connectAgent resolved). */
  resolved: boolean;
  /** The server has said compressions are running. */
  counting: boolean;
  /** The mode a stop button interrupted. */
  endedFrom: Mode | null;
}

export type StartEvent =
  | { t: 'tap' }
  | { t: 'pc'; id: number; state: string }
  | { t: 'listening'; id: number; status: 'on' | 'off' | 'agent_down' }
  | { t: 'playing'; id: number }
  | { t: 'blocked'; id: number }
  | { t: 'resolved'; id: number }
  | { t: 'error'; id: number }
  | { t: 'timeout'; id: number }
  | { t: 'counting'; id: number; counting: boolean }
  | { t: 'stop' };

/** What the component must do: take Live on, start the local fallback, or close a connection and end its server session. */
export type StartEffect = 'goLive' | 'goLocal' | 'closeAndEnd';

export const initialMachine = (): StartMachine => ({ mode: 'connecting', attempt: 0, pc: false, listening: false, playing: false, resolved: false, counting: false, endedFrom: null });

export interface Step {
  state: StartMachine;
  effects: StartEffect[];
}

const none = (state: StartMachine): Step => ({ state, effects: [] });

/** The three conditions that make Live: only checked while connecting. */
function settle(s: StartMachine): Step {
  if (s.mode === 'connecting' && s.pc && s.listening && s.playing && s.resolved) return { state: { ...s, mode: 'live' }, effects: ['goLive'] };
  return none(s);
}

/** Give up on Live: the local fallback starts, and a connection that already arrived is ended. */
function toLocal(s: StartMachine): Step {
  return { state: { ...s, mode: 'local' }, effects: s.resolved ? ['goLocal', 'closeAndEnd'] : ['goLocal'] };
}

export function reduceStart(s: StartMachine, ev: StartEvent): Step {
  if (ev.t === 'tap') return { state: { ...initialMachine(), attempt: s.attempt + 1 }, effects: [] };
  if (ev.t === 'stop') {
    if (s.mode === 'ended') return none(s);
    return { state: { ...s, mode: 'ended', endedFrom: s.mode }, effects: [] };
  }
  if (ev.id !== s.attempt) {
    // A connection from an attempt that is no longer current arrives: it is never attached, only ended.
    return ev.t === 'resolved' ? { state: s, effects: ['closeAndEnd'] } : none(s);
  }
  switch (ev.t) {
    case 'resolved': {
      if (s.mode !== 'connecting' && s.mode !== 'live') return { state: s, effects: ['closeAndEnd'] }; // local/ended: closed at once
      return settle({ ...s, resolved: true });
    }
    case 'pc':
      return settle({ ...s, pc: ev.state === 'connected' }); // right now, not "was once"
    case 'listening':
      if (ev.status === 'agent_down') {
        if (s.mode === 'connecting') return toLocal(s);
        if (s.mode === 'live' && !s.counting) return toLocal(s);
        return none(s); // compressions are running: the screen carries on and shows the status
      }
      return settle({ ...s, listening: ev.status === 'on' });
    case 'playing':
      return settle({ ...s, playing: true });
    case 'blocked':
      return s.mode === 'connecting' ? toLocal(s) : none(s);
    case 'error':
    case 'timeout':
      return s.mode === 'connecting' ? toLocal(s) : none(s);
    case 'counting':
      return none({ ...s, counting: ev.counting });
  }
}

/** Should a server event from attempt `id` be applied to the screen? */
export function applies(s: StartMachine, id: number): boolean {
  if (id !== s.attempt) return false;
  return s.mode === 'live' || (s.mode === 'ended' && s.endedFrom === 'live');
}
