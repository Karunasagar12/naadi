import { useEffect, useState } from 'react';
import { HANDOVER_UI, LANG_META } from '@naadi/core';
import { Timeline } from '../components/Timeline';
import { clock, mmss, phaseWords } from '../lib/format';
import { totals, type Detail } from '../lib/incident';

export default function Report({ token }: { token: string }) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/report/${encodeURIComponent(token)}`);
        if (res.status === 404) {
          if (alive) setGone(true);
          return;
        }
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
  // Labels in the family's language with English under them, where Naadi has the words (Hindi, Tamil, Telugu).
  const fam = data?.lang ? HANDOVER_UI[data.lang] : undefined;
  const both = (en: string, key: 'cprGuidance' | 'startToCpr' | 'switchPrompts' | 'timeline' | 'note') =>
    fam ? (
      <>
        <span lang={data!.lang!} style={{ display: 'block' }}>
          {fam[key]}
        </span>
        <span className="en-under">{en}</span>
      </>
    ) : (
      en
    );

  return (
    <div className="paper">
      <div className="report">
        <header>
          <span className="wordmark">
            <i aria-hidden="true" />
            naadi <small>handover report</small>
          </span>
          {data?.mode === 'practice' && <span className="chip tag">PRACTICE</span>}
        </header>
        <div>
          {gone && !data ? (
            <>
              <span className="eyebrow">Report not found</span>
              <h1>This link has expired</h1>
              <div className="sub">Reports are deleted after 24 hours, or the link is wrong. Ask the family to show the handover screen on their phone.</div>
            </>
          ) : (
            <>
              <span className="eyebrow">Started {data ? clock(data.createdAt) : '…'} IST</span>
              <h1>{data ? phaseWords(data.phase) : 'Loading…'}</h1>
            </>
          )}
          {data?.lang && (
            <div className="sub">
              Family speaks {LANG_META[data.lang].name} ({LANG_META[data.lang].native}). Their words are shown as said, with English under them.
            </div>
          )}
        </div>
        {error && <div className="chip dot warn">{error}</div>}
        {t && (
          <div className="kpis">
            <div className={`kpi ${t.running ? 'hot' : ''}`}>
              <div className="v">{mmss(t.cprMs)}</div>
              <div className="k">{both(`CPR guidance${t.running ? ' · running' : ''}`, 'cprGuidance')}</div>
            </div>
            <div className="kpi">
              <div className="v">{t.toFirstPushMs != null ? mmss(t.toFirstPushMs) : '–'}</div>
              <div className="k">{both('Start to CPR guidance', 'startToCpr')}</div>
            </div>
            <div className="kpi">
              <div className="v">{t.switches}</div>
              <div className="k">{both('Switch prompts', 'switchPrompts')}</div>
            </div>
          </div>
        )}
        {data && (
          <section className="sheet-card">
            <span className="eyebrow">{both('Timeline', 'timeline')}</span>
            <div style={{ height: 12 }} />
            <Timeline events={data.events} lang={data.lang} />
          </section>
        )}
        <p className="note">
          {both("Times are from the family's phone, in IST. Naadi guides the rhythm; it cannot measure compression depth. This report is deleted after 24 hours.", 'note')}
        </p>
      </div>
    </div>
  );
}
