import { LANG_META } from '@naadi/core';
import { clock, phaseWords, recordWords } from '../lib/format';
import type { ServerEvent } from '../lib/incident';

/** The incident as it happened: the family's own words with English under them, and what Naadi did. */
export function Timeline({ events, showPhases = false }: { events: ServerEvent[]; showPhases?: boolean }) {
  const en = new Map<number, string>();
  for (const e of events) if (e.kind === 'translation') en.set(e.ref, e.en);
  const rows = events.filter(
    (e) =>
      e.kind === 'utterance' ||
      (e.kind === 'record' && e.record !== 'language' && e.record !== 'started') ||
      e.kind === 'handover' ||
      e.kind === 'ended' ||
      (showPhases && e.kind === 'phase'),
  );
  if (!rows.length) return <p className="muted">Nothing yet.</p>;
  return (
    <ol className="timeline">
      {rows.map((e) => (
        <li key={e.n}>
          <time className="num">{clock(e.at).replace(/:\d\d\s/, ' ')}</time>
          <div>
            {e.kind === 'utterance' ? (
              <>
                <div className="said" lang={e.lang ?? undefined}>
                  <span className="muted" style={{ fontSize: 14 }}>
                    {e.source === 'voice' ? 'Family said' : 'Family tapped'}
                    {e.lang ? ` · ${LANG_META[e.lang].name}` : ''}
                  </span>
                  <br />“{e.text}”
                </div>
                {e.lang !== 'en' && <div className="en">{en.get(e.n) ?? (e.lang ? 'Translating…' : '')}</div>}
              </>
            ) : e.kind === 'record' ? (
              <div className="sys">
                <strong>{recordWords(e.record, e.detail)}</strong>
              </div>
            ) : e.kind === 'phase' ? (
              <div className="sys muted">{phaseWords(e.phase)}</div>
            ) : e.kind === 'handover' ? (
              <div className="sys">
                <strong>Handover summary</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{e.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
              </div>
            ) : (
              <div className="sys muted">Session closed</div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
