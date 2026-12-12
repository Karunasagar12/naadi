import { HANDOVER_UI, LANG_META, emptyNetwork, reduceNetwork, type Lang } from '@naadi/core';
import { clock, netWords, phaseWords, recordWords } from '../lib/format';
import type { ServerEvent } from '../lib/incident';
import { useNetMinuteMs } from '../lib/useNetMinute';

const HOT = new Set(['cpr_started', 'cpr_resumed', 'unresponsive', 'not_breathing', 'switch_prompt', 'rescuer_tired', 'rescuer_scared']);
const GOOD = new Set(['rosc', 'ambulance_arrived', 'responsive', 'breathing_normal']);

/** The incident as it happened: the family's own words with English under them, and what Naadi did. */
export function Timeline({ events, showPhases = false, lang = null }: { events: ServerEvent[]; showPhases?: boolean; lang?: Lang | null }) {
  // The family's language above the crew's English, where Naadi has the words for it.
  const minuteMs = useNetMinuteMs();
  const fam = lang ? HANDOVER_UI[lang] : undefined;
  const en = new Map<number, string>();
  for (const e of events) if (e.kind === 'translation') en.set(e.ref, e.en);
  // Network lines need names from earlier events, so fold the network as we go.
  const net = new Map<number, string>();
  let ns = emptyNetwork();
  for (const e of events)
    if (e.kind === 'net') {
      const next = reduceNetwork(ns, e.ev, e.at);
      if (next !== ns || e.ev.net === 'copilot') net.set(e.n, netWords(e.ev, ns, minuteMs));
      ns = next;
    }
  const rows = events.filter(
    (e) =>
      e.kind === 'utterance' ||
      (e.kind === 'record' && e.record !== 'language' && e.record !== 'started') ||
      e.kind === 'handover' ||
      e.kind === 'ended' ||
      (e.kind === 'net' && net.has(e.n)) ||
      (showPhases && e.kind === 'phase'),
  );
  if (!rows.length) return <p className="muted">Nothing yet.</p>;
  return (
    <ol className="tl">
      {rows.map((e) => (
        <li key={e.n}>
          <time>{clock(e.at)}</time>
          {e.kind === 'utterance' ? (
            <div className={`bubble ${e.source !== 'button' ? 'voice-src' : ''}`}>
              <span className="who">
                {e.source === 'voice' ? 'Family said' : e.source === 'script' ? 'Family said (scripted demo)' : 'Family tapped'}
                {e.lang ? ` · ${LANG_META[e.lang].name}` : ''}
              </span>
              <div className="said" lang={e.lang ?? undefined}>
                {e.text}
              </div>
              {e.lang !== 'en' && <div className="en">{en.get(e.n) ?? (e.lang ? 'Translating…' : '')}</div>}
            </div>
          ) : e.kind === 'record' ? (
            <div className={`ev ${HOT.has(e.record) ? 'hot' : GOOD.has(e.record) ? 'good' : ''}`}>
              {fam?.records[e.record] ? (
                <span>
                  <span lang={lang ?? undefined} style={{ display: 'block' }}>
                    {fam.records[e.record]}
                  </span>
                  <span className="en-under">{recordWords(e.record, e.detail)}</span>
                </span>
              ) : (
                recordWords(e.record, e.detail)
              )}
            </div>
          ) : e.kind === 'phase' ? (
            <div className="ev dim">{phaseWords(e.phase)}</div>
          ) : e.kind === 'net' ? (
            <div className={`ev net ${e.ev.net === 'copilot' ? '' : 'good'}`}>{net.get(e.n)}</div>
          ) : e.kind === 'handover' ? (
            <div className="hcard">
              <strong>Handover summary</strong>
              {fam && e.family && (
                <ul lang={e.family.lang}>
                  {e.family.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
              {fam && e.family && <span className="eyebrow">In English, for the crew</span>}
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
