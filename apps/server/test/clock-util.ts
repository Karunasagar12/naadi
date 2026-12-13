/** A manual clock and timer set for tests: nothing waits for real time. */
export function makeClock(start = 1_000_000) {
  let t = start;
  let id = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers = { set: (fn: () => void, ms: number) => (q.set(++id, { at: t + ms, fn }), id), clear: (h: unknown) => void q.delete(h as number) };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      let next: number | null = null;
      for (const [h, e] of q) if (e.at <= end && (next === null || e.at < q.get(next)!.at)) next = h;
      if (next === null) break;
      const e = q.get(next)!;
      q.delete(next);
      t = Math.max(t, e.at);
      e.fn();
    }
    t = end;
  };
  return { now: () => t, timers, advance, pending: () => q.size };
}
export const flush = () => new Promise<void>((r) => setImmediate(r));
