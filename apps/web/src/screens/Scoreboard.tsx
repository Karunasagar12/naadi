import { useEffect, useMemo, useState } from 'react';
import { loadScoreboard, scoreboardView, sweepView, type ColumnView, type MistakeView, type ScoreboardData, type SweepData, type SweepLang } from '../lib/scoreboard';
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
                {m.langLabel}, {m.questionLabel}, {m.splitLabel}: {m.did}
              </small>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function Column({ c, addedLabel }: { c: ColumnView; addedLabel: string }) {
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
      <div className={`sb-row sb-added ${c.added.wrongBad ? 'bad' : ''}`}>
        <div className="sb-lang">{addedLabel}</div>
        <div className="sb-metric">Wrong stops</div>
        <div className="sb-held sb-small num">{c.added.wrong}</div>
        <div className="sb-metric">Missed stops</div>
        <div className="sb-held sb-small num">{c.added.missed}</div>
      </div>
      <Mistakes title="Wrong stops" items={c.wrongStops} />
      <Mistakes title="Missed stops" items={c.missedStops} />
    </section>
  );
}

const LANG_BUTTONS: Array<[SweepLang, string]> = [['all', 'Both'], ['en', 'English'], ['hi', 'Hindi']];

function SweepTable({ sweep }: { sweep: SweepData }) {
  const [lang, setLang] = useState<SweepLang>('all');
  const v = useMemo(() => sweepView(sweep, lang), [sweep, lang]);
  return (
    <section className="sb-sweep" aria-labelledby="sb-sweep-title">
      <h3 id="sb-sweep-title">How the lock&rsquo;s strictness trades wrong stops for missed stops</h3>
      <p className="sb-line">
        Locked agent, same cached answers, only the confidence bar changes (the live bar is {sweep.defaultThreshold.toFixed(2)}, marked). Every other check, including the hedge rule, stays as it is.
      </p>
      <div className="sb-tabs" role="group" aria-label="Language">
        {LANG_BUTTONS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={lang === k} className={lang === k ? 'on' : ''} onClick={() => setLang(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="sb-scroll">
        <table className="sb-table">
          <thead>
            <tr>
              <th rowSpan={2}>Bar</th>
              <th colSpan={2}>Held-out</th>
              <th colSpan={2}>Tune</th>
              <th colSpan={2}>Whole set</th>
            </tr>
            <tr>
              {[0, 1, 2].flatMap((i) => [<th key={`w${i}`}>Wrong</th>, <th key={`m${i}`}>Missed</th>])}
            </tr>
          </thead>
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.label} className={r.isDefault ? 'now' : ''}>
                <th scope="row">
                  {r.label}
                  {r.isDefault ? ' (live)' : ''}
                </th>
                {[r.heldOut, r.tune, r.whole].flatMap((n, i) => [
                  <td key={`w${i}`} className={`num ${n.wrongBad ? 'bad' : ''}`}>{n.wrong}</td>,
                  <td key={`m${i}`} className="num">{n.missed}</td>,
                ])}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="sb-statement">{v.statement}</p>
      <details className="sb-list">
        <summary>Why genuine confirmations are refused at {sweep.defaultThreshold.toFixed(2)} ({sweep.refusedAtDefault.total})</summary>
        <ul>
          {v.reasons.map((x) => (
            <li key={x.label}>
              <span className="sb-text">{x.label}: {x.count}</span>
              <small>{x.examples.map((e) => `“${e}”`).join('  ·  ')}</small>
            </li>
          ))}
        </ul>
      </details>
      <details className="sb-list">
        <summary>Wrong stops that appear at a lower bar ({v.lowerBarWrongStops.length})</summary>
        {v.lowerBarWrongStops.length === 0 ? (
          <p className="sb-none">None.</p>
        ) : (
          <ul>
            {v.lowerBarWrongStops.map((w) => (
              <li key={w.id}>
                <span className="sb-text">“{w.text}”</span>
                <small>{w.detail}</small>
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}

export function ScoreboardPanel({ data, showSweep = false }: { data?: ScoreboardData | null; showSweep?: boolean }) {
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
          <ul className="sb-caveats" aria-label="Caveats">
            {view.caveats.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <div className="sb-grid">
            {view.columns.map((c) => (
              <Column key={c.key} c={c} addedLabel={view.addedLabel} />
            ))}
          </div>
          {showSweep && loaded?.sweep && <SweepTable sweep={loaded.sweep} />}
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
      <ScoreboardPanel showSweep />
    </main>
  );
}
