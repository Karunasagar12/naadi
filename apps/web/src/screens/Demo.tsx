import { useEffect, useRef, useState } from 'react';
import { DEMO_SCRIPT, LANG_META, networkOf, type CopilotAction, type NetworkState } from '@naadi/core';
import { Timeline } from '../components/Timeline';
import { clock, mmss, phaseWords } from '../lib/format';
import { totals, type Detail, type ServerEvent, type Summary } from '../lib/incident';
import { Copilot, Login } from './Console';

/**
 * The whole rescue network on one screen, for the live demo: the family's phone (the real
 * coach, with its microphone replaced by the Tamil script), the 108 desk, the nearest
 * trained responder, the ambulance crew and the receiving hospital. Every side reads the
 * same incident. Responders, ambulance and hospital are simulated.
 */
export default function Demo() {
  const [auth, setAuth] = useState<'checking' | 'out' | 'in'>('checking');
  useEffect(() => {
    fetch('/api/console/me')
      .then((r) => r.json())
      .then((d: { ok: boolean }) => setAuth(d.ok ? 'in' : 'out'))
      .catch(() => setAuth('out'));
  }, []);
  if (auth === 'checking') return null;
  if (auth === 'out') return <Login onIn={() => setAuth('in')} />;
  return <Stage />;
}

/** When the operator autopilot approves each step, counted from the first push. */
const AUTOPILOT: Array<{ action: CopilotAction; afterMs: number }> = [
  { action: 'dispatch_ambulance', afterMs: 3000 },
  { action: 'alert_responders', afterMs: 8000 },
  { action: 'prealert_hospital', afterMs: 12_000 },
];

function Stage() {
  const [run, setRun] = useState<number | null>(null);
  const [sum, setSum] = useState<Summary | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [autopilot, setAutopilot] = useState(true);
  const [now, setNow] = useState(Date.now());
  const runRef = useRef<number | null>(null);
  runRef.current = run;
  const idRef = useRef<string | null>(null);
  idRef.current = sum?.id ?? null;
  /** Sessions that already existed when this run started, so an older one is never mistaken for it. */
  const seen = useRef(new Set<string>());
  const before = useRef(new Set<string>());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  // Follow the console stream and latch onto the first practice session this run creates.
  useEffect(() => {
    const es = new EventSource('/api/console/stream');
    es.addEventListener('snapshot', (e) => {
      for (const i of (JSON.parse((e as MessageEvent).data) as { incidents: Summary[] }).incidents) seen.current.add(i.id);
    });
    es.addEventListener('incident', (e) => {
      const s = JSON.parse((e as MessageEvent).data) as Summary;
      const fresh = !before.current.has(s.id) && runRef.current != null;
      seen.current.add(s.id);
      if (idRef.current ? s.id === idRef.current : fresh && s.mode === 'practice' && !s.ended) {
        idRef.current = s.id;
        setSum(s);
      }
    });
    es.addEventListener('event', (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { id: string; event: ServerEvent };
      if (d.id !== idRef.current) return;
      setDetail((cur) => (cur && cur.id === d.id && !cur.events.some((x) => x.n === d.event.n) ? { ...cur, events: [...cur.events, d.event] } : cur));
    });
    return () => es.close();
  }, []);

  const id = sum?.id ?? null;
  useEffect(() => {
    if (!id) return;
    let alive = true;
    fetch(`/api/console/incidents/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Detail | null) => alive && d && setDetail((cur) => (cur && cur.id === d.id ? { ...d, events: mergeEvents(d.events, cur.events) } : d)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);

  // The operator autopilot: approves what the copilot would suggest, on a fixed clock, so the demo runs the same every time.
  const cprAt = sum?.cprStartedAt ?? null;
  useEffect(() => {
    if (!autopilot || !id || cprAt == null) return;
    const timers = AUTOPILOT.map(({ action, afterMs }) =>
      window.setTimeout(
        () => void fetch(`/api/staff/incidents/${id}/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }),
        Math.max(0, cprAt + afterMs - Date.now()),
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [autopilot, id, cprAt]);

  const start = () => {
    before.current = new Set(seen.current);
    setSum(null);
    setDetail(null);
    idRef.current = null;
    setRun(Date.now());
  };

  const events = detail && sum && detail.id === sum.id ? detail.events : [];
  const net = networkOf(events.flatMap((e) => (e.kind === 'net' ? [{ at: e.at, ev: e.ev }] : [])));
  const t = totals(events, now);

  return (
    <div className="demo">
      <header className="demo-bar">
        <span className="wordmark">
          <i aria-hidden="true" />
          naadi <small>rescue network · live demo</small>
        </span>
        <span className="demo-note">Family lines are a Tamil script played into the real coach. Responders, ambulance and hospital are simulated.</span>
        <label className="chip">
          <input type="checkbox" checked={autopilot} onChange={(e) => setAutopilot(e.target.checked)} /> Operator autopilot
        </label>
        <button className="chip call" onClick={start}>
          {run ? 'Restart' : 'Start demo'}
        </button>
      </header>
      <div className="demo-grid">
        <section className="pane phone" aria-label="Family phone">
          <h3>Family phone</h3>
          {run ? (
            <iframe key={run} title="Family phone" src={`/coach?mode=practice&demo=1&run=${run}`} allow="autoplay; microphone; geolocation" />
          ) : (
            <div className="pane-empty">
              <p>Press Start demo, then tap the speaker on the phone to turn on sound.</p>
              <ol className="script">
                {DEMO_SCRIPT.map((l, i) => (
                  <li key={i}>
                    <span lang="ta">{l.text}</span> <small>{l.en}</small>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <section className="pane desk" aria-label="108 desk">
          <h3>
            108 desk{' '}
            {sum && (
              <small>
                {sum.lang ? `${LANG_META[sum.lang].name} · ` : ''}
                {sum.ended ? 'Closed' : phaseWords(sum.phase)}
                {t.cprStartedAt ? ` · CPR ${mmss(t.cprMs)}` : ''}
              </small>
            )}
          </h3>
          {sum && detail && detail.id === sum.id ? (
            <>
              <Copilot sum={sum} detail={detail} />
              <div className="transcript">
                <Timeline events={events} />
              </div>
            </>
          ) : (
            <div className="pane-empty">{run ? 'Waiting for the phone to call in…' : 'The 108 operator sees the call here.'}</div>
          )}
        </section>

        <div className="side">
          <ResponderPane net={net} now={now} />
          <AmbulancePane net={net} events={events} cprMs={t.cprMs} lang={sum?.lang ?? null} />
          <HospitalPane net={net} events={events} cprAt={t.cprStartedAt} cprMs={t.cprMs} lang={sum?.lang ?? null} />
        </div>
      </div>
    </div>
  );
}

function mergeEvents(a: ServerEvent[], b: ServerEvent[]): ServerEvent[] {
  const seen = new Set(a.map((e) => e.n));
  return [...a, ...b.filter((e) => !seen.has(e.n))].sort((x, y) => x.n - y.n);
}

const ROLE: Record<string, string> = { nurse: 'Nurse', doctor: 'Doctor', first_aider: 'First aider', security: 'Security' };

function ResponderPane({ net, now }: { net: NetworkState; now: number }) {
  const r = net.responders.find((x) => x.status === 'arrived') ?? net.responders.find((x) => x.status === 'accepted') ?? net.responders.find((x) => x.status === 'alerted');
  const declined = net.responders.filter((x) => x.status === 'declined');
  return (
    <section className="pane card" aria-label="Responder">
      <h3>Nearest trained responder</h3>
      {!r ? (
        <div className="pane-empty">Registered nurses, doctors and first aiders nearby get the alert here.</div>
      ) : (
        <>
          <div className="big">{r.name}</div>
          <div className="sub">
            {ROLE[r.role]} · {r.distanceM} m away
          </div>
          <div className={`state ${r.status}`}>
            {r.status === 'alerted' ? 'Cardiac arrest nearby. Can you go?' : r.status === 'accepted' ? `On the way · ${r.etaMin ?? '?'} min` : 'With the patient, taking turns on CPR'}
          </div>
          {declined.length > 0 && (
            <div className="sub dim">
              {declined.map((d) => d.name).join(', ')} couldn't leave ({ago(d0(declined), now)})
            </div>
          )}
        </>
      )}
    </section>
  );
}

const d0 = (rs: NetworkState['responders']) => rs[0]!.at;
const ago = (at: number, now: number) => `${Math.max(0, Math.round((now - at) / 1000))} s ago`;

/** The family's latest words, in English. */
function lastWordsEn(events: ServerEvent[]): string | null {
  const en = new Map<number, string>();
  for (const e of events) if (e.kind === 'translation') en.set(e.ref, e.en);
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === 'utterance') return e.lang === 'en' ? e.text : (en.get(e.n) ?? null);
  }
  return null;
}

function AmbulancePane({ net, events, cprMs, lang }: { net: NetworkState; events: ServerEvent[]; cprMs: number; lang: Summary['lang'] }) {
  const a = net.ambulance;
  const words = lastWordsEn(events);
  return (
    <section className="pane card" aria-label="Ambulance">
      <h3>Ambulance crew</h3>
      {a.status === 'none' ? (
        <div className="pane-empty">The crew sees the patient live once 108 dispatches.</div>
      ) : (
        <>
          <div className="big">
            {a.unit ?? '108'} <span className={a.status === 'arrived' ? 'ok' : 'hot'}>{a.status === 'arrived' ? 'on scene' : `${a.etaMin ?? '?'} min`}</span>
          </div>
          <div className="sub">
            Bystander CPR {mmss(cprMs)}
            {lang ? ` · family speaks ${LANG_META[lang].name}` : ''}
          </div>
          {words && <div className="quote">“{words.replace(/^\[meaning\]\s*/, '')}”</div>}
        </>
      )}
    </section>
  );
}

function HospitalPane({ net, events, cprAt, cprMs, lang }: { net: NetworkState; events: ServerEvent[]; cprAt: number | null; cprMs: number; lang: Summary['lang'] }) {
  const h = net.hospital;
  const handover = [...events].reverse().find((e): e is Extract<ServerEvent, { kind: 'handover' }> => e.kind === 'handover');
  return (
    <section className="pane card" aria-label="Hospital">
      <h3>Receiving hospital</h3>
      {h.status === 'none' ? (
        <div className="pane-empty">The emergency department gets a pre-alert before the patient arrives.</div>
      ) : (
        <>
          <div className="big">
            {h.name} <span className={h.status === 'ready' ? 'ok' : ''}>{h.status === 'ready' ? 'ready' : 'pre-alerted'}</span>
          </div>
          {handover ? (
            <ul className="hlist">
              {handover.lines.slice(0, 5).map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          ) : (
            <ul className="hlist">
              <li>Adult collapse, not breathing</li>
              {cprAt && <li>Bystander CPR since {clock(cprAt)}, {mmss(cprMs)} so far</li>}
              {net.ambulance.status === 'dispatched' && <li>Arriving by {net.ambulance.unit}, about {net.ambulance.etaMin} min to scene</li>}
              {lang && lang !== 'en' && <li>Family speaks {LANG_META[lang].name}</li>}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
