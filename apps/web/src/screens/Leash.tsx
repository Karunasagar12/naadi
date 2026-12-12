import { useEffect, useMemo, useState } from 'react';
import { fetchSseStream } from '../lib/agent-client';
import { addEntry, emptyLeash, leashSummary, reasonText, type Leash, type LeashEntry } from '../lib/leash';
import { ScoreboardPanel } from './Scoreboard';
import './leash.css';

/**
 * The presenter's leash: every tool the agent tried and every refusal, live, in large type for a laptop
 * on a stage. Read-only: no controls. Uses the incident's report token, so it shows one session only.
 */
const STEP_NAME = { start: 'Waiting', shout: 'Shake and shout', breathing: 'Check breathing', hands: 'Hand position', push: 'Pushing', recovery: 'Recovery position', handover: 'Handover' } as const;

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });

export default function LeashPage({ token }: { token: string }) {
  const [leash, setLeash] = useState<Leash>(emptyLeash);
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    document.title = 'Naadi presenter view';
    const s = fetchSseStream(
      `/api/leash/${encodeURIComponent(token)}`,
      { headers: {} },
      (event, data) => {
        if (event !== 'ledger') return;
        try {
          const e = JSON.parse(data) as LeashEntry;
          setOpen(true);
          setLeash((l) => addEntry(l, e));
        } catch {
          /* ignore a malformed event */
        }
      },
      { onFatal: () => setGone(true) },
    );
    return () => s.close();
  }, [token]);

  const sum = useMemo(() => leashSummary(leash), [leash]);

  return (
    <main className="leash">
      <header className="leash-head">
        <div className="leash-title">Naadi agent: what it tried</div>
        <div className="leash-stats">
          <span className="leash-chip">{sum.step ? STEP_NAME[sum.step] : open ? 'Waiting' : 'Connecting…'}</span>
          <span className={`leash-chip ${sum.running ? 'on' : ''}`}>{sum.running ? 'Compressions running' : 'Compressions stopped'}</span>
          <span className="leash-chip ok">{sum.accepted} accepted</span>
          <span className="leash-chip no">{sum.refused} refused</span>
        </div>
      </header>
      <ol className="leash-list">
        {leash.entries.map((e, i) => (
          <li key={`${e.at}-${e.version}-${i}`} className={`leash-row ${e.accepted ? 'ok' : 'no'}`}>
            <span className="leash-time num">{time(e.at)}</span>
            <span className="leash-sum">
              {e.summary}
              {(!e.accepted || e.tool === 'voice_guard') && reasonText(e) ? <small>{reasonText(e)}</small> : null}
            </span>
            <span className={`leash-tag ${e.accepted ? 'ok' : 'no'}`}>{e.accepted ? 'accepted' : 'refused'}</span>
          </li>
        ))}
        {leash.entries.length === 0 && <li className="leash-empty">{gone ? 'This link is not valid any more.' : 'Nothing yet. Actions appear here as they happen.'}</li>}
      </ol>
      <ScoreboardPanel />
    </main>
  );
}
