import type { CallBridge } from './bridge.js';

/** What the stream socket needs: the parts of a `ws` WebSocket used here. */
export interface StreamSocketLike {
  readyState: number;
  on(ev: string, fn: (...a: any[]) => void): unknown;
  ping(): void;
}
export interface StreamTimers {
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
}

/** Raw 20 ms audio frames: 160 bytes of 8 kHz u-law, 320 of 8 kHz L16, 640 of 16 kHz L16. */
export const RAW_AUDIO_LENGTHS: readonly number[] = [160, 320, 640];
export const FRAMES_LOGGED = 5;
/** After the stream has started, a ws ping this often keeps idle proxies from dropping it (Vobiz's own example pings every 20 s). */
export const KEEPALIVE_PING_MS = 20_000;
/** Nothing at all this long: the stream is silent and the call ends (the bridge's own no_start). */
export const SILENT_STREAM_MS = 10_000;

const word = (s: unknown): string => String(s ?? '').replace(/[^A-Za-z0-9_.:,;=\/ -]/g, '_').slice(0, 80);

/** Header names only, plus the three values that are not secret. */
export function upgradeSummary(headers: Record<string, unknown>): { names: string; protocol: string; extensions: string; userAgent: string } {
  return {
    names: Object.keys(headers).map((h) => word(h).replace(/ /g, '_')).sort().join(','),
    protocol: word(headers['sec-websocket-protocol']),
    extensions: word(headers['sec-websocket-extensions']),
    userAgent: word(headers['user-agent']),
  };
}

/** A frame that arrived as bytes: JSON text sent as binary, or raw audio of a known frame size, or neither. */
export function decodeBinary(buf: Buffer): { kind: 'json'; text: string } | { kind: 'audio'; audio: Buffer } | { kind: 'other' } {
  try {
    const text = buf.toString('utf8');
    if (text.trimStart().startsWith('{')) {
      const j = JSON.parse(text);
      if (j && typeof j === 'object') return { kind: 'json', text };
    }
  } catch {
    /* not JSON */
  }
  return RAW_AUDIO_LENGTHS.includes(buf.length) ? { kind: 'audio', audio: buf } : { kind: 'other' };
}

const toBuffer = (d: unknown): Buffer => (Buffer.isBuffer(d) ? d : d instanceof ArrayBuffer ? Buffer.from(d) : Array.isArray(d) ? Buffer.concat(d as Buffer[]) : Buffer.from(String(d)));

/** The most raw frames held before the bridge exists. */
export const EARLY_FRAMES_MAX = 500;

/**
 * Everything the stream socket does for one call, attached as the FIRST thing the route does: the frames that arrive while the
 * route is still building the session and the bridge are held, then replayed in order when `attach` is called. Before any parsing it
 * logs the upgrade and the first frames of any kind (text, binary, ping, pong, close), accepts binary frames, keeps a started stream alive with a ping every 20 s, and says "silent_stream" if nothing ever came.
 */
export function watchStreamSocket(socket: StreamSocketLike, req: { headers: Record<string, unknown>; ip?: string; socket?: { remoteAddress?: string } }, timers: StreamTimers, onClosed?: (b: CallBridge) => void): { attach(bridge: CallBridge): void; frames(): number } {
  const remote = word(req.socket?.remoteAddress ?? req.ip ?? '-');
  const u = upgradeSummary(req.headers);
  let bridge: CallBridge | null = null;
  const pending: Array<(b: CallBridge) => void> = [];
  let held = 0;
  /** Run now if the bridge exists, else when it does (in order). */
  const withBridge = (fn: (b: CallBridge) => void) => {
    if (bridge) fn(bridge);
    else if (pending.length < EARLY_FRAMES_MAX * 3) pending.push(fn);
  };
  withBridge((b) => b.event('socket_upgrade', { remote, ip: word(req.ip ?? '-'), headers: u.names, protocol: u.protocol || 'none', extensions: u.extensions || 'none', ua: u.userAgent || 'none' }));
  let n = 0;
  let total = 0;
  const note = (kind: string, len: number, extra: Record<string, string | number> = {}) => {
    total++;
    if (n >= FRAMES_LOGGED) return;
    n++;
    const at = n;
    withBridge((b) => b.event('socket_frame', { n: at, kind, len, ...extra }));
  };
  socket.on('message', (d: unknown, isBinary?: boolean) => {
    const buf = toBuffer(d);
    const text = isBinary === false || typeof d === 'string';
    note(text ? 'text' : 'binary', buf.length);
    if (!bridge) held++;
    withBridge((b) => {
      if (text) {
        b.onVobizMessage(buf.toString('utf8'));
        return;
      }
      const dec = decodeBinary(buf);
      if (dec.kind === 'json') b.onVobizMessage(dec.text);
      else if (dec.kind === 'audio') b.onVobizAudio(dec.audio);
    });
  });
  socket.on('ping', (d: unknown) => note('ping', toBuffer(d ?? Buffer.alloc(0)).length));
  socket.on('pong', (d: unknown) => note('pong', toBuffer(d ?? Buffer.alloc(0)).length));
  socket.on('close', (code?: number, reason?: unknown) => {
    note('close', 0, { code: code ?? 0, reason: word(toBuffer(reason ?? '').toString('utf8')) || 'none' });
    withBridge((b) => (onClosed ? onClosed(b) : b.onVobizClosed()));
    if (keep != null) timers.clear(keep);
    timers.clear(silent);
  });
  socket.on('error', () => withBridge((b) => (onClosed ? onClosed(b) : b.onVobizClosed())));
  // Nothing is ever sent before the start event (Vobiz's start fires once, right after the socket opens). Once frames have come,
  // a normal ws keepalive ping goes out every 20 s.
  let keep: unknown = null;
  const arm = () => {
    keep = timers.set(() => {
      keep = null;
      if (socket.readyState !== 1) return;
      if (total > 0) {
        try {
          socket.ping();
        } catch {
          return;
        }
      }
      arm();
    }, KEEPALIVE_PING_MS);
  };
  arm();
  const silent = timers.set(() => {
    if (total === 0) withBridge((b) => b.event('silent_stream', { remote, after_s: SILENT_STREAM_MS / 1000 }));
  }, SILENT_STREAM_MS);
  return {
    attach(b: CallBridge) {
      bridge = b;
      b.event('socket_buffered', { frames: held, queued: pending.length });
      for (const fn of pending.splice(0)) {
        try {
          fn(b);
        } catch {
          /* a bad frame never ends the call */
        }
      }
    },
    frames: () => total,
  };
}
