import { useEffect, useMemo, useState } from 'react';
import { loadScoreboard, scoreboardView, type ColumnView, type MistakeView, type ScoreboardData } from '../lib/scoreboard';
import './leash.css';

/**
 * The hard-call scoreboard: how often each approach stops compressions when it should not (wrong stops) and
 * fails to stop on a genuine confirmation (missed stops). Read-only, plain large type for a laptop on a stage.
 * Shown under the live list on the leash page and, on its own, at /scoreboard.
 */

function Mistakes({ title, items }: { title: string; items: MistakeView[] }) {
  return (
    <details className="sb-list">
      <summary>
        {title} ({items.length})
      </summary>
      {items.length === 0 ? (
        <p className="sb-none">None.</p>
      ) : (
        <ul>
          {items.map((m) => (
            <li key={m.id}>
              <span className="sb-text" lang={m.langLabel === 'Hindi' ? 'hi' : 'en'}>
                “{m.text}”
              </span>
              <small>
                {m.langLabel}, {m.questionLabel}, {m.heldOut ? 'held-out' : 'tuning set'}: {m.did}
              </small>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function Column({ c }: { c: ColumnView }) {
  return (
    <section className={`sb-col sb-${c.key}`} aria-label={c.label}>
      <h3>{c.label}</h3>
      {c.rows.map((r, i) => (
        <div key={`${r.langLabel}-${r.metric}`} className={`sb-row ${r.bad ? 'bad' : ''}`}>
          {i % 2 === 0 && <div className="sb-lang">{r.langLabel}</div>}
          <div className="sb-metric">{r.metric}</div>
          <div className="sb-held num">{r.held}</div>
          <div className="sb-whole num">whole set: {r.whole}</div>
        </div>
      ))}
      <Mistakes title="Wrong stops" items={c.wrongStops} />
      <Mistakes title="Missed stops" items={c.missedStops} />
    </section>
  );
}

export function ScoreboardPanel({ data }: { data?: ScoreboardData | null }) {
  const [loaded, setLoaded] = useState<ScoreboardData | null | undefined>(data);
  useEffect(() => {
    if (data !== undefined) return;
    let live = true;
    void loadScoreboard().then((d) => live && setLoaded(d));
    return () => {
      live = false;
    };
  }, [data]);
  const view = useMemo(() => (loaded ? scoreboardView(loaded) : null), [loaded]);

  return (
    <section className="sb" aria-labelledby="sb-title">
      <h2 id="sb-title" className="sb-title">Hard-call scoreboard</h2>
      {loaded === undefined && <p className="sb-note">Loading…</p>}
      {loaded === null && <p className="sb-note">The scoreboard has not been recorded yet.</p>}
      {view && (
        <>
          <p className="sb-line">{view.line}</p>
          <div className="sb-grid">
            {view.columns.map((c) => (
              <Column key={c.key} c={c} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export default function ScoreboardPage() {
  useEffect(() => {
    document.title = 'Naadi hard-call scoreboard';
  }, []);
  return (
    <main className="leash">
      <ScoreboardPanel />
    </main>
  );
}
