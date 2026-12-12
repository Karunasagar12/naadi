import { emptyNetwork, familyCue, reduceNetwork, type FamilyCue, type NetEvent, type NetworkState } from '@naadi/core';
import type { IncidentHandle } from './api';

export interface NetItem {
  n: number;
  at: number;
  ev: NetEvent;
}

/** Read a server-sent-event stream from a fetch body. Calls `on` per event; resolves when it ends. */
export async function readSse(body: ReadableStream<Uint8Array>, on: (event: string, data: string) => void) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    // CRLF and lone CR are line ends too. A chunk may end between a CR and its LF: keep that CR for next time.
    const hold = buf.endsWith('\r') ? '\r' : '';
    buf = buf.slice(0, buf.length - hold.length).replace(/\r\n?/g, '\n') + hold;
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length) on(event, data.join('\n'));
    }
  }
}

/**
 * The family phone's view of the rescue network: who is coming, the ambulance, the hospital.
 * It uses fetch (not EventSource) so the incident token travels in a header, not the URL.
 * Reconnects quietly; the coach never waits on it.
 */
export class NetClient {
  state: NetworkState = emptyNetwork();
  private lastN = 0;
  private ctl: AbortController | null = null;
  private stopped = false;
  private backoff = 1000;

  constructor(
    private readonly handle: IncidentHandle,
    private readonly on: { state: (s: NetworkState) => void; cue: (c: FamilyCue) => void },
  ) {}

  start() {
    void this.loop();
  }

  stop() {
    this.stopped = true;
    this.ctl?.abort();
  }

  private take(item: NetItem, announce: boolean) {
    if (item.n <= this.lastN) return;
    this.lastN = item.n;
    const cue = announce ? familyCue(this.state, item.ev, item.at) : null;
    this.state = reduceNetwork(this.state, item.ev, item.at);
    this.on.state(this.state);
    if (cue) this.on.cue(cue);
  }

  private async loop() {
    while (!this.stopped) {
      this.ctl = new AbortController();
      try {
        const res = await fetch(`/api/incidents/${this.handle.id}/net`, { headers: { 'x-incident-token': this.handle.token }, signal: this.ctl.signal });
        if (res.status === 404) return; // incident gone (purged or wrong token): nothing to follow
        if (!res.ok || !res.body) throw new Error(String(res.status));
        this.backoff = 1000;
        await readSse(res.body, (event, data) => {
          const msg = JSON.parse(data) as { events?: NetItem[] } & NetItem;
          // A snapshot after a reconnect announces only what is fresh; old news would just interrupt.
          if (event === 'snapshot') for (const it of msg.events ?? []) this.take(it, Date.now() - it.at < 30_000);
          else if (event === 'net') this.take(msg, true);
        });
      } catch {
        if (this.stopped) return;
      }
      await new Promise((r) => setTimeout(r, this.backoff));
      this.backoff = Math.min(this.backoff * 2, 15_000);
    }
  }
}
