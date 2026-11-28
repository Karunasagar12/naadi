import type { Intent, Lang, Mode } from '@naadi/core';

export interface ClientConfig {
  stt: boolean;
  translate: boolean;
  tts: boolean;
  /** The server speaks the coach's fixed lines (GET /api/voice/:lang/:id). */
  voices?: boolean;
  demoPin: boolean;
}

let configPromise: Promise<ClientConfig> | null = null;
export function serverConfig(): Promise<ClientConfig> {
  configPromise ??= fetch('/api/config')
    .then((r) => (r.ok ? (r.json() as Promise<ClientConfig>) : Promise.reject(new Error(String(r.status)))))
    .catch(() => {
      configPromise = null; // try again next time
      return { stt: false, translate: false, tts: false, demoPin: false };
    });
  return configPromise;
}

export type OutEvent =
  | { kind: 'record'; record: string; detail?: string }
  | { kind: 'phase'; phase: string }
  | { kind: 'utterance'; text: string; lang: Lang | null; source: 'button'; intent: Intent | null }
  | { kind: 'location'; lat: number; lng: number; accuracy: number | null }
  | { kind: 'lang'; lang: Lang }
  | { kind: 'handover'; lines: string[] }
  | { kind: 'ended' };

type Queued = OutEvent & { cid: string; at: number };

export interface IncidentHandle {
  id: string;
  token: string;
  reportUrl: string;
}

/**
 * Sends the session's events to the server. The coach never waits on the network:
 * events queue locally (and survive a reload), the incident is created when the
 * network allows, and retries are safe because the server de-duplicates by id.
 */
const HEARTBEAT_MS = 15_000;

export class IncidentSync {
  handle: IncidentHandle | null = null;
  online = true;
  private queue: Queued[] = [];
  private seq = 0;
  private timer: number | null = null;
  private backoff = 1000;
  private flushing = false;
  private readonly key: string;
  private listeners = new Set<() => void>();
  private pulse: number | null = null;

  constructor(
    private readonly mode: Mode,
    private readonly lang: Lang | null,
  ) {
    this.key = `naadi:pending:${Date.now()}`;
    window.addEventListener('online', this.kick);
  }

  private async heartbeat() {
    if (!this.handle || this.queue.length || this.flushing) return;
    try {
      const res = await fetch(`/api/incidents/${this.handle.id}/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-incident-token': this.handle.token },
        body: JSON.stringify({ events: [] }),
      });
      this.setOnline(res.status < 500); // a 404 or 429 is the server talking, so the network is fine
    } catch {
      this.setOnline(false);
    }
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const l of this.listeners) l();
  }

  private setOnline(v: boolean) {
    if (this.online !== v) {
      this.online = v;
      this.notify();
    }
  }

  private kick = () => {
    this.backoff = 1000;
    this.schedule(0);
  };

  push(e: OutEvent) {
    this.queue.push({ ...e, cid: String(++this.seq), at: Date.now() } as Queued);
    this.persist();
    this.schedule(150);
  }

  private persist() {
    try {
      if (this.queue.length) localStorage.setItem(this.key, JSON.stringify({ handle: this.handle, queue: this.queue }));
      else localStorage.removeItem(this.key);
    } catch {
      /* private mode or full storage: memory queue still works */
    }
  }

  private schedule(ms: number) {
    if (this.timer != null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  async start(): Promise<IncidentHandle | null> {
    // A quiet check-in so the 108 console can tell a phone that is still coaching from one that dropped.
    if (this.pulse == null) this.pulse = window.setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    await this.flush();
    return this.handle;
  }

  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      if (!this.handle) {
        const res = await fetch('/api/incidents', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: this.mode, lang: this.lang }),
        });
        if (!res.ok) throw new Error(String(res.status));
        this.handle = (await res.json()) as IncidentHandle;
        this.notify();
      }
      while (this.queue.length) {
        const batch = this.queue.slice(0, 50);
        const res = await fetch(`/api/incidents/${this.handle.id}/events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-incident-token': this.handle.token },
          body: JSON.stringify({ events: batch }),
          keepalive: true,
        });
        if (res.status === 400) {
          this.queue.splice(0, batch.length); // never retry a malformed batch forever
          continue;
        }
        if (!res.ok) throw new Error(String(res.status));
        this.queue.splice(0, batch.length);
      }
      this.persist();
      this.setOnline(true);
      this.backoff = 1000;
    } catch {
      this.setOnline(false);
      this.backoff = Math.min(this.backoff * 2, 15000);
      this.schedule(this.backoff);
    } finally {
      this.flushing = false;
    }
  }

  dispose() {
    window.removeEventListener('online', this.kick);
    if (this.pulse != null) clearInterval(this.pulse);
    this.pulse = null;
    if (this.timer != null) clearTimeout(this.timer);
    void this.flush();
  }
}

export async function fetchHandoverAudio(h: IncidentHandle, text: string, lang: Lang): Promise<ArrayBuffer | null> {
  const res = await fetch(`/api/incidents/${h.id}/tts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-incident-token': h.token },
    body: JSON.stringify({ text, lang }),
  });
  return res.ok ? res.arrayBuffer() : null;
}
