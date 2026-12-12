import type { Lang } from '@naadi/core';
import type { Detail } from './incident';

/**
 * The real summary for the handover screen, built from the same report data as the Report screen
 * (/api/report/:token). The server writes a `handover` event with the lines from buildHandover when the
 * session reaches the handover step; this only maps what the report returns.
 */
export interface HandoverSummaryView {
  /** English lines for the crew. */
  crew: string[];
  family: { lang: Lang; lines: string[] } | null;
}

export function summaryFromReport(d: Detail): HandoverSummaryView | null {
  let last: Extract<Detail['events'][number], { kind: 'handover' }> | null = null;
  for (const e of d.events) if (e.kind === 'handover') last = e;
  if (!last) return null;
  return { crew: last.lines, family: last.family ?? null };
}

export type SummaryResult = { state: 'ready'; summary: HandoverSummaryView } | { state: 'failed' };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The handover event is written as the step changes, so it may be a moment late: every 3 s, up to 5 tries, and none once the screen is gone. */
export async function loadHandoverSummary(fetchImpl: (url: string) => Promise<Response>, token: string, tries = 5, wait: (ms: number) => Promise<void> = sleep, cancelled: () => boolean = () => false): Promise<SummaryResult> {
  for (let i = 0; i < tries; i++) {
    if (cancelled()) return { state: 'failed' };
    try {
      const res = await fetchImpl(`/api/report/${encodeURIComponent(token)}`);
      if (res.ok) {
        const s = summaryFromReport((await res.json()) as Detail);
        if (s) return { state: 'ready', summary: s };
      } else if (res.status === 404) {
        return { state: 'failed' };
      }
    } catch {
      /* try again */
    }
    if (i < tries - 1) await wait(3000);
  }
  return { state: 'failed' };
}
