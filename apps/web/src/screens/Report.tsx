import { useEffect, useState } from 'react';
import { LANG_META } from '@naadi/core';
import { Timeline } from '../components/Timeline';
import { clock, mmss, phaseWords } from '../lib/format';
import { totals, type Detail } from '../lib/incident';

export default function Report({ token }: { token: string }) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/report/${encodeURIComponent(token)}`);
        if (res.status === 404) return setError('This report has expired or the link is wrong. Reports are deleted after 24 hours.');
        if (!res.ok) throw new Error(String(res.status));
        const d = (await res.json()) as Detail;
        if (alive) {
          setData(d);
          setError(null);
        }
      } catch {
        if (alive) setError('Offline. Showing the last copy.');
      }
    };
    void load();
    const poll = window.setInterval(load, 4000);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [token]);

  const t = data ? totals(data.events, now) : null;

  return (
    <div className="report">
      <header>
        <span className="wordmark">
          <i aria-hidden="true" />
          Naadi
        </span>
        {data?.mode === 'practice' && <span className="chip tag">PRACTICE</span>}
      </header>
      <div>
        <div className="muted">Handover report · started {data ? clock(data.createdAt) : '…'} IST</div>
        <h1>{data ? phaseWords(data.phase) : 'Loading…'}</h1>
        {data?.lang && <div className="muted">Family speaks {LANG_META[data.lang].name}</div>}
      </div>
      {error && <div className="chip dot warn">{error}</div>}
      {t && (
        <div className="kpis">
          <div className="kpi">
            <div className="v num">{mmss(t.cprMs)}</div>
            <div className="k">CPR time{t.running ? ' (running)' : ''}</div>
          </div>
          <div className="kpi">
            <div className="v num">{t.cprStartedAt && data ? mmss(t.cprStartedAt - data.createdAt) : '–'}</div>
            <div className="k">Start to first push</div>
          </div>
          <div className="kpi">
            <div className="v num">{t.switches}</div>
            <div className="k">Switch prompts</div>
          </div>
        </div>
      )}
      {data && (
        <section className="card">
          <Timeline events={data.events} />
        </section>
      )}
      <p className="muted" style={{ fontSize: 14 }}>
        Times are from the family's phone. Naadi guides the rhythm; it cannot measure compression depth. This report is deleted after 24 hours.
      </p>
    </div>
  );
}
