import type { Lang } from '@naadi/core';
import { totals, type Detail } from './incident';

/**
 * The real summary for the handover screen, built from the same report data as the Report screen
 * (/api/report/:token). The server writes a `handover` event with the lines from buildHandover when the
 * session reaches the handover step; this only maps what the report returns.
 */
export interface HandoverSummaryView {
  /** English lines for the crew. */
  crew: string[];
  family: { lang: Lang; lines: string[] } | null;
  cprMs: number;
}

export function summaryFromReport(d: Detail, now: number): HandoverSummaryView | null {
  let last: Extract<Detail['events'][number], { kind: 'handover' }> | null = null;
  for (const e of d.events) if (e.kind === 'handover') last = e;
  if (!last) return null;
  return { crew: last.lines, family: last.family ?? null, cprMs: totals(d.events, now).cprMs };
}

export type SummaryResult = { state: 'ready'; summary: HandoverSummaryView } | { state: 'failed' };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The handover event is written as the step changes, so it may be a moment late: try a few times. */
export async function loadHandoverSummary(fetchImpl: (url: string) => Promise<Response>, token: string, tries = 4, wait: (ms: number) => Promise<void> = sleep, now = Date.now): Promise<SummaryResult> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchImpl(`/api/report/${encodeURIComponent(token)}`);
      if (res.ok) {
        const s = summaryFromReport((await res.json()) as Detail, now());
        if (s) return { state: 'ready', summary: s };
      } else if (res.status === 404) {
        return { state: 'failed' };
      }
    } catch {
      /* try again */
    }
    if (i < tries - 1) await wait(800);
  }
  return { state: 'failed' };
}
