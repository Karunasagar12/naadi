import { LANG_META } from '@naadi/core';
import { clock, phaseWords, recordWords } from '../lib/format';
import type { ServerEvent } from '../lib/incident';

const HOT = new Set(['cpr_started', 'cpr_resumed', 'unresponsive', 'not_breathing', 'switch_prompt', 'rescuer_tired', 'rescuer_scared']);
const GOOD = new Set(['rosc', 'ambulance_arrived', 'responsive', 'breathing_normal']);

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
    <ol className="tl">
      {rows.map((e) => (
        <li key={e.n}>
          <time>{clock(e.at)}</time>
          {e.kind === 'utterance' ? (
            <div className={`bubble ${e.source === 'voice' ? 'voice-src' : ''}`}>
              <span className="who">
                {e.source === 'voice' ? 'Family said' : 'Family tapped'}
                {e.lang ? ` · ${LANG_META[e.lang].name}` : ''}
              </span>
              <div className="said" lang={e.lang ?? undefined}>
                {e.text}
              </div>
              {e.lang !== 'en' && <div className="en">{en.get(e.n) ?? (e.lang ? 'Translating…' : '')}</div>}
            </div>
          ) : e.kind === 'record' ? (
            <div className={`ev ${HOT.has(e.record) ? 'hot' : GOOD.has(e.record) ? 'good' : ''}`}>{recordWords(e.record, e.detail)}</div>
          ) : e.kind === 'phase' ? (
            <div className="ev dim">{phaseWords(e.phase)}</div>
          ) : e.kind === 'handover' ? (
            <div className="hcard">
              <strong>Handover summary</strong>
              <ul>
                {e.lines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="ev dim">Session closed</div>
          )}
        </li>
      ))}
    </ol>
  );
}
