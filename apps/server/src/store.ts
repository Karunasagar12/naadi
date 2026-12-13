import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Lang, Mode, NetEvent } from '@naadi/core';

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracy: number | null;
}

export type IncidentEventBody =
  | { kind: 'record'; record: string; detail?: string }
  | { kind: 'phase'; phase: string }
  | { kind: 'utterance'; text: string; lang: Lang | null; source: 'voice' | 'button' | 'script'; intent?: string | null }
  | { kind: 'translation'; ref: number; en: string }
  | { kind: 'location'; lat: number; lng: number; accuracy: number | null }
  | { kind: 'lang'; lang: Lang }
  | { kind: 'handover'; lines: string[]; family?: { lang: Lang; lines: string[] } }
  /** The rescue network (server-written only; clients can't post it). */
  | { kind: 'net'; ev: NetEvent }
  | { kind: 'ended' };

export type IncidentEvent = IncidentEventBody & {
  /** Server order, 1-based. */
  n: number;
  /** Client time of the event (ms). */
  at: number;
  /** Client-supplied id for idempotent retries; server events use "s:" ids. */
  cid: string;
};

export interface Incident {
  id: string;
  token: string;
  createdAt: number;
  updatedAt: number;
  mode: Mode;
  lang: Lang | null;
  /** Created by a phone call: its words are a real caller's, so the public-PIN console never shows it. */
  origin?: 'call';
  phase: string;
  location: (GeoPoint & { at: number }) | null;
  ended: boolean;
  events: IncidentEvent[];
  /** When the phone last reached the server (memory only; a restart resets it to the last event). */
  seenAt?: number;
}

/**
 * The read-only key in the crew's report link. It is derived from the write token, so it
 * needs no storage, but it cannot be turned back into the write token.
 */
export function reportTokenOf(inc: Pick<Incident, 'token'>): string {
  return createHash('sha256').update(`report:${inc.token}`).digest('base64url').slice(0, 32);
}

export interface IncidentSummary {
  id: string;
  createdAt: number;
  updatedAt: number;
  mode: Mode;
  lang: Lang | null;
  phase: string;
  location: (GeoPoint & { at: number }) | null;
  ended: boolean;
  cprStartedAt: number | null;
  lastUtterance: string | null;
  seenAt: number;
  /** The server's clock when this summary was made, so a console with a skewed clock can still judge silence. */
  serverNow: number;
}

type Line =
  | { op: 'create'; incident: Omit<Incident, 'events' | 'phase' | 'location' | 'ended' | 'updatedAt'> }
  | { op: 'event'; id: string; event: IncidentEvent };

export type StoreListener = (incident: Incident, event: IncidentEvent | null) => void;

/**
 * Append-only JSONL log plus an in-memory index. Small, durable across restarts,
 * and easy to purge: incidents older than the retention window are dropped and the
 * file is rewritten without them.
 */
export class Store {
  private incidents = new Map<string, Incident>();
  private byToken = new Map<string, string>();
  private listeners = new Set<StoreListener>();
  private file: string;

  constructor(
    dataDir: string,
    private readonly retentionMs: number,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'incidents.jsonl');
    this.load();
    this.purge();
  }

  private load() {
    if (!existsSync(this.file)) return;
    for (const raw of readFileSync(this.file, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      let line: Line;
      try {
        line = JSON.parse(raw);
      } catch {
        continue; // a torn last line after a crash
      }
      if (line.op === 'create') this.index({ ...line.incident, updatedAt: line.incident.createdAt, phase: 'IDLE', location: null, ended: false, events: [] });
      else if (line.op === 'event') {
        const inc = this.incidents.get(line.id);
        if (inc) this.apply(inc, line.event);
      }
    }
  }

  private index(inc: Incident) {
    this.incidents.set(inc.id, inc);
    this.byToken.set(reportTokenOf(inc), inc.id);
  }

  private write(line: Line) {
    appendFileSync(this.file, JSON.stringify(line) + '\n');
  }

  private apply(inc: Incident, ev: IncidentEvent) {
    inc.events.push(ev);
    inc.updatedAt = Math.max(inc.updatedAt, ev.at);
    if (ev.kind === 'phase') inc.phase = ev.phase;
    if (ev.kind === 'location') inc.location = { lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy, at: ev.at };
    if (ev.kind === 'lang') inc.lang = ev.lang;
    if (ev.kind === 'ended') inc.ended = true;
  }

  onChange(fn: StoreListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(inc: Incident, ev: IncidentEvent | null) {
    for (const fn of this.listeners) {
      try {
        fn(inc, ev);
      } catch {
        /* a broken listener never breaks a write */
      }
    }
  }

  create(mode: Mode, lang: Lang | null, origin?: 'call'): Incident {
    const id = randomBytes(6).toString('base64url');
    const token = randomBytes(24).toString('base64url');
    const createdAt = this.now();
    const base = { id, token, createdAt, mode, lang, ...(origin ? { origin } : {}) };
    this.write({ op: 'create', incident: base });
    const inc: Incident = { ...base, updatedAt: createdAt, seenAt: createdAt, phase: 'IDLE', location: null, ended: false, events: [] };
    this.index(inc);
    this.emit(inc, null);
    return inc;
  }

  get(id: string): Incident | undefined {
    return this.incidents.get(id);
  }

  byReportToken(token: string): Incident | undefined {
    const id = this.byToken.get(token);
    return id ? this.incidents.get(id) : undefined;
  }

  /** Append an event. Returns null when the client id was already stored (a retry). */
  append(id: string, body: IncidentEventBody, at: number, cid: string): IncidentEvent | null {
    const inc = this.incidents.get(id);
    if (!inc) throw new Error('no such incident');
    if (inc.events.some((e) => e.cid === cid)) return null;
    const ev = { ...body, n: inc.events.length + 1, at, cid } as IncidentEvent;
    this.write({ op: 'event', id, event: ev });
    this.apply(inc, ev);
    this.emit(inc, ev);
    return ev;
  }

  /** The phone checked in. Tells the console the session is still alive without adding to its log. */
  touch(id: string, at = this.now()) {
    const inc = this.incidents.get(id);
    if (!inc) return;
    // Server receipt time only: a phone whose clock runs fast must not hide its own silence.
    const was = inc.seenAt ?? 0;
    inc.seenAt = Math.max(was, at);
    // Consoles hear each heartbeat (one every 15 s), not every event batch, which already emits.
    if (at - was > 10_000) this.emit(inc, null);
  }

  list(): Incident[] {
    return [...this.incidents.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  purge(): number {
    const cutoff = this.now() - this.retentionMs;
    const drop = [...this.incidents.values()].filter((i) => i.createdAt < cutoff);
    if (!drop.length) return 0;
    for (const i of drop) {
      this.incidents.delete(i.id);
      this.byToken.delete(reportTokenOf(i));
    }
    const tmp = this.file + '.tmp';
    const lines: string[] = [];
    for (const inc of this.incidents.values()) {
      const { id, token, createdAt, mode, lang, origin } = inc;
      lines.push(JSON.stringify({ op: 'create', incident: { id, token, createdAt, mode, lang, ...(origin ? { origin } : {}) } }));
      for (const ev of inc.events) lines.push(JSON.stringify({ op: 'event', id, event: ev }));
    }
    writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '');
    renameSync(tmp, this.file);
    return drop.length;
  }
}

export function summarize(inc: Incident): IncidentSummary {
  let cprStartedAt: number | null = null;
  let lastUtterance: string | null = null;
  for (const e of inc.events) {
    if (e.kind === 'record' && e.record === 'cpr_started' && cprStartedAt == null) cprStartedAt = e.at;
    if (e.kind === 'utterance') lastUtterance = e.text;
  }
  return {
    id: inc.id,
    createdAt: inc.createdAt,
    updatedAt: inc.updatedAt,
    mode: inc.mode,
    lang: inc.lang,
    phase: inc.phase,
    location: inc.location,
    ended: inc.ended,
    cprStartedAt,
    lastUtterance,
    seenAt: inc.seenAt ?? inc.createdAt,
    serverNow: Date.now(),
  };
}

/** What a console sees: everything, including location. */
export function consoleView(inc: Incident) {
  const { token: _t, ...rest } = inc;
  return rest;
}

/** What the paramedic report shows: no location of any kind, no tokens. */
export function reportView(inc: Incident) {
  return {
    id: inc.id,
    createdAt: inc.createdAt,
    mode: inc.mode,
    lang: inc.lang,
    phase: inc.phase,
    ended: inc.ended,
    events: inc.events.filter((e) => e.kind !== 'location').map(withoutPlaces),
  };
}

/** Responders are placed around the patient, so their coordinates would give the patient away. */
function withoutPlaces(e: IncidentEvent): IncidentEvent {
  if (e.kind !== 'net' || e.ev.net !== 'responders_alerted') return e;
  return { ...e, ev: { ...e.ev, responders: e.ev.responders.map(({ lat: _a, lng: _b, ...r }) => ({ ...r, lat: 0, lng: 0 })) } };
}
