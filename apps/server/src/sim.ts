import { createHash } from 'node:crypto';
import { networkOf, type CopilotAction, type NetEvent, type NetworkState, type ResponderSeed } from '@naadi/core';
import type { Incident, Store } from './store.js';

/**
 * Simulated rescue network for the prototype. Nobody real is alerted: responders, the
 * ambulance and the hospital are played by timers that write the same events a real
 * integration would. One simulated minute lasts `minuteMs` (10 s by default) so a demo
 * fits in a few minutes.
 */

export type StaffAction =
  | CopilotAction
  | 'ambulance_arrived'
  | 'hospital_ready'
  | 'responder_accept'
  | 'responder_decline'
  | 'responder_arrived';

/** Used when the phone shares no location: central Chennai, where the demo story is set. */
const DEFAULT_SPOT = { lat: 13.0827, lng: 80.2707 };

const PEOPLE: Array<Omit<ResponderSeed, 'id' | 'lat' | 'lng' | 'distanceM'> & { bearing: number; metres: number }> = [
  { name: 'Arun K.', role: 'security', bearing: 40, metres: 120 },
  { name: 'Priya S.', role: 'nurse', bearing: 200, metres: 380 },
  { name: 'Dr. Farhan Ali', role: 'doctor', bearing: 300, metres: 900 },
  { name: 'Meena R.', role: 'first_aider', bearing: 110, metres: 650 },
];

const HOSPITALS = ['Government General Hospital', 'Rajiv Gandhi Government General Hospital', 'City Heart Institute'];

function offset(lat: number, lng: number, bearingDeg: number, metres: number) {
  const b = (bearingDeg * Math.PI) / 180;
  const dLat = (metres * Math.cos(b)) / 111_320;
  const dLng = (metres * Math.sin(b)) / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lng: lng + dLng };
}

/** Small per-incident variation so two runs don't look copied, but the same incident always looks the same. */
function jitter(id: string, n: number): number {
  return createHash('sha256').update(`${id}:${n}`).digest()[0]! / 255;
}

export function seedResponders(inc: Incident): ResponderSeed[] {
  const spot = inc.location ?? DEFAULT_SPOT;
  return PEOPLE.map((p, i) => {
    const metres = Math.round(p.metres * (0.8 + 0.4 * jitter(inc.id, i)));
    const at = offset(spot.lat, spot.lng, p.bearing, metres);
    return { id: `r${i + 1}`, name: p.name, role: p.role, distanceM: metres, lat: at.lat, lng: at.lng };
  });
}

export function netState(inc: Incident): NetworkState {
  return networkOf(inc.events.flatMap((e) => (e.kind === 'net' ? [{ at: e.at, ev: e.ev }] : [])));
}

export class NetworkSim {
  private timers = new Map<string, Set<NodeJS.Timeout>>();
  private seq = 0;

  constructor(
    private readonly store: Store,
    private readonly minuteMs: number,
    private readonly now: () => number = Date.now,
  ) {
    store.onChange((inc, ev) => {
      if (ev?.kind === 'ended') this.stop(inc.id);
    });
  }

  private write(inc: Incident, ev: NetEvent) {
    if (inc.ended) return;
    this.store.append(inc.id, { kind: 'net', ev }, this.now(), `s:net:${++this.seq}:${this.now()}`);
  }

  private later(inc: Incident, minutes: number, fn: () => void) {
    let set = this.timers.get(inc.id);
    if (!set) this.timers.set(inc.id, (set = new Set()));
    const t = setTimeout(() => {
      set!.delete(t);
      const live = this.store.get(inc.id);
      if (live && !live.ended) fn();
    }, Math.max(0, minutes * this.minuteMs));
    t.unref?.();
    set.add(t);
  }

  stop(id: string) {
    for (const t of this.timers.get(id) ?? []) clearTimeout(t);
    this.timers.delete(id);
  }

  stopAll() {
    for (const id of [...this.timers.keys()]) this.stop(id);
  }

  /**
   * Carry out a staff action. Returns false when it no longer applies (already done, or the
   * incident ended), so a double tap is harmless.
   */
  act(inc: Incident, action: StaffAction, responderId?: string, etaMin?: number): boolean {
    if (inc.ended) return false;
    const s = netState(inc);
    switch (action) {
      case 'alert_responders': {
        if (s.responders.length) return false;
        this.write(inc, { net: 'copilot', action, by: 'operator' });
        const seeds = seedResponders(inc);
        this.write(inc, { net: 'responders_alerted', responders: seeds });
        // The nearest is on a shift and can't leave; the nurse takes it.
        const eta = 3;
        this.later(inc, 0.5, () => this.act(this.store.get(inc.id)!, 'responder_decline', seeds[0]!.id));
        this.later(inc, 0.8, () => this.act(this.store.get(inc.id)!, 'responder_accept', seeds[1]!.id, eta));
        this.later(inc, 0.8 + eta, () => this.act(this.store.get(inc.id)!, 'responder_arrived', seeds[1]!.id));
        return true;
      }
      case 'dispatch_ambulance': {
        if (s.ambulance.status !== 'none') return false;
        this.write(inc, { net: 'copilot', action, by: 'operator' });
        const eta = 6 + Math.round(jitter(inc.id, 9) * 3);
        const unit = `TN-108-${10 + Math.round(jitter(inc.id, 8) * 80)}`;
        this.write(inc, { net: 'ambulance', status: 'dispatched', unit, etaMin: eta });
        const still = () => netState(this.store.get(inc.id)!).ambulance.status === 'dispatched';
        for (let m = 1; m < eta; m++) this.later(inc, m, () => still() && this.write(inc, { net: 'ambulance_eta', etaMin: eta - m }));
        this.later(inc, eta, () => this.act(this.store.get(inc.id)!, 'ambulance_arrived'));
        return true;
      }
      case 'prealert_hospital': {
        if (s.hospital.status !== 'none') return false;
        this.write(inc, { net: 'copilot', action, by: 'operator' });
        this.write(inc, { net: 'hospital', status: 'prealerted', name: HOSPITALS[Math.floor(jitter(inc.id, 7) * HOSPITALS.length) % HOSPITALS.length] });
        // If nobody acknowledges on the hospital side, the ED charge nurse "does" after a while.
        this.later(inc, 1.5, () => this.act(this.store.get(inc.id)!, 'hospital_ready'));
        return true;
      }
      case 'hospital_ready':
        if (s.hospital.status !== 'prealerted') return false;
        this.write(inc, { net: 'hospital', status: 'ready' });
        return true;
      case 'ambulance_arrived':
        if (s.ambulance.status !== 'dispatched') return false;
        this.write(inc, { net: 'ambulance', status: 'arrived' });
        return true;
      case 'responder_accept':
      case 'responder_decline':
      case 'responder_arrived': {
        const r = s.responders.find((x) => x.id === responderId);
        if (!r) return false;
        const status = action === 'responder_accept' ? 'accepted' : action === 'responder_decline' ? 'declined' : 'arrived';
        if (status === 'accepted' && r.status !== 'alerted') return false;
        if (status === 'declined' && r.status !== 'alerted' && r.status !== 'accepted') return false;
        if (status === 'arrived' && r.status !== 'accepted') return false;
        this.write(inc, { net: 'responder', id: r.id, status, etaMin: status === 'accepted' ? (etaMin ?? Math.max(1, Math.round(r.distanceM / 150))) : undefined });
        return true;
      }
    }
  }
}
