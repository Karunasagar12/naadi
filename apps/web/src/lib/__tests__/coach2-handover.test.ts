import { describe, expect, it, vi } from 'vitest';
import { loadHandoverSummary, summaryFromReport } from '../coach2-handover';
import type { Detail, ServerEvent } from '../incident';

const ev = (e: Partial<ServerEvent> & { kind: ServerEvent['kind'] }, at: number, n = 0): ServerEvent => ({ n, at, cid: 'c', ...e }) as ServerEvent;
const detail = (events: ServerEvent[]): Detail => ({ id: 'i', createdAt: 0, mode: 'practice', lang: 'en', phase: 'HANDOVER', ended: false, events });

describe('summaryFromReport', () => {
  it('takes the latest handover lines, the family lines, and the CPR time from the log', () => {
    const d = detail([
      ev({ kind: 'record', record: 'cpr_started' }, 1000),
      ev({ kind: 'handover', lines: ['old'] }, 2000),
      ev({ kind: 'record', record: 'ambulance_arrived' }, 61_000),
      ev({ kind: 'handover', lines: ['10:00 IST: started', 'CPR ran 1:00'], family: { lang: 'hi', lines: ['हिंदी'] } }, 61_500),
    ]);
    expect(summaryFromReport(d)).toEqual({ crew: ['10:00 IST: started', 'CPR ran 1:00'], family: { lang: 'hi', lines: ['हिंदी'] } });
  });
  it('has no family block when the log has none', () => {
    expect(summaryFromReport(detail([ev({ kind: 'handover', lines: ['a'] }, 5)]))?.family).toBeNull();
  });
  it('is null while no handover event exists yet', () => {
    expect(summaryFromReport(detail([ev({ kind: 'record', record: 'started' }, 1)]))).toBeNull();
  });
});

describe('loadHandoverSummary', () => {
  const ok = (d: Detail) => async (_u: string) => ({ ok: true, status: 200, json: async () => d }) as Response;
  const wait = async () => undefined;

  it('returns the summary and fetches the report by token', async () => {
    const f = vi.fn<(u: string) => Promise<Response>>(ok(detail([ev({ kind: 'handover', lines: ['x'] }, 1)])));
    const r = await loadHandoverSummary(f, 'tok/1', 5, wait);
    expect(r.state).toBe('ready');
    expect(f.mock.calls[0]![0]).toBe('/api/report/tok%2F1');
  });
  it('retries a few times when the handover event has not been written yet', async () => {
    let n = 0;
    const f = vi.fn(async (_u: string) => ({ ok: true, status: 200, json: async () => detail(++n < 3 ? [] : [ev({ kind: 'handover', lines: ['x'] }, 1)]) }) as Response);
    expect((await loadHandoverSummary(f, 't', 5, wait)).state).toBe('ready');
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('keeps trying every 3 s, five times in all, then gives up', async () => {
    const waits: number[] = [];
    const f = vi.fn(async (_u: string) => ({ ok: true, status: 200, json: async () => detail([]) }) as Response);
    const r = await loadHandoverSummary(f, 't', undefined, async (ms) => void waits.push(ms));
    expect(r.state).toBe('failed');
    expect(f).toHaveBeenCalledTimes(5);
    expect(waits).toEqual([3000, 3000, 3000, 3000]);
  });
  it('stops as soon as the screen is gone', async () => {
    let gone = false;
    const f = vi.fn(async (_u: string) => ({ ok: true, status: 200, json: async () => detail([]) }) as Response);
    await loadHandoverSummary(f, 't', 5, async () => void (gone = true), () => gone);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('fails (so the screen shows the CPR time and the report-link line) on a refused fetch, an exception, or never getting lines', async () => {
    expect((await loadHandoverSummary(async () => ({ ok: false, status: 500 }) as Response, 't', 5, wait)).state).toBe('failed');
    expect(
      (await loadHandoverSummary(async () => {
        throw new Error('offline');
      }, 't', 5, wait)).state,
    ).toBe('failed');
    expect((await loadHandoverSummary(ok(detail([])), 't', 5, wait)).state).toBe('failed');
  });
});
