import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LANGS, LANG_META, LINE_IDS, etaText, networkOf, suggest, type CopilotAction } from '@naadi/core';
import { Timeline } from '../components/Timeline';
import { actionWords, ago, mmss, phaseTone, phaseWords, silentFor } from '../lib/format';
import { totals, type Detail, type ServerEvent, type Summary } from '../lib/incident';
import { navigate } from '../lib/router';
import { useNetMinuteMs } from '../lib/useNetMinute';

type Auth = 'checking' | 'out' | 'in';

/** Signed in with the public PIN: the console watches practice runs but can't act on them. */
const ViewOnly = createContext(false);

export default function Console() {
  const [auth, setAuth] = useState<Auth>('checking');
  const [viewOnly, setViewOnly] = useState(false);
  const check = () =>
    fetch('/api/console/me')
      .then((r) => r.json())
      .then((d: { ok: boolean; viewOnly?: boolean }) => {
        setViewOnly(Boolean(d.viewOnly));
        setAuth(d.ok ? 'in' : 'out');
      })
      .catch(() => setAuth('out'));
  useEffect(() => void check(), []);
  if (auth === 'checking') return null;
  if (auth === 'out') return <Login onIn={() => void check()} />;
  return (
    <ViewOnly.Provider value={viewOnly}>
      <Dispatch onOut={() => setAuth('out')} />
    </ViewOnly.Provider>
  );
}

export function Login({ onIn }: { onIn: () => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/console/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    if (res.ok) onIn();
    else setErr(res.status === 429 ? 'Too many tries. Wait a minute.' : 'Wrong PIN.');
  };
  return (
    <div className="login">
      <form onSubmit={submit}>
        <span className="wordmark">
          <i aria-hidden="true" />
          naadi <small>108 console</small>
        </span>
        <h1>Dispatch desk</h1>
        <p className="muted" style={{ margin: 0, fontSize: 16 }}>
          Every live Naadi session: where it is, how long CPR has run, and the family's words in English.
        </p>
        <label className="visually-hidden" htmlFor="pin">
          Console PIN
        </label>
        <input id="pin" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="••••••" autoFocus />
        {err && <div className="chip dot warn" style={{ justifySelf: 'center' }}>{err}</div>}
        <button className="btn primary" type="submit">
          Open console
        </button>
        <button type="button" className="btn quiet" onClick={() => navigate('/')}>
          Back to the coach
        </button>
      </form>
    </div>
  );
}

function Dispatch({ onOut }: { onOut: () => void }) {
  const [list, setList] = useState<Summary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [liveState, setLive] = useState<'connecting' | 'live' | 'lost'>('connecting');
  const [now, setNow] = useState(Date.now());
  const selRef = useRef<string | null>(null);
  selRef.current = selected;

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const es = new EventSource('/api/console/stream');
    es.addEventListener('open', () => setLive('live'));
    es.addEventListener('error', () => {
      setLive('lost');
      fetch('/api/console/me')
        .then((r) => r.json())
        .then((d: { ok: boolean }) => !d.ok && (es.close(), onOut()))
        .catch(() => undefined);
    });
    es.addEventListener('snapshot', (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { incidents: Summary[] };
      d.incidents = d.incidents.map(onLocalClock);
      setList(d.incidents);
      setSelected((cur) => cur ?? d.incidents.find((i) => !i.ended)?.id ?? null);
    });
    es.addEventListener('incident', (e) => {
      const s = onLocalClock(JSON.parse((e as MessageEvent).data) as Summary);
      setList((cur) => [s, ...cur.filter((x) => x.id !== s.id)].sort((a, b) => b.updatedAt - a.updatedAt));
      setSelected((cur) => cur ?? s.id);
    });
    es.addEventListener('event', (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { id: string; event: ServerEvent };
      if (d.id !== selRef.current) return;
      setDetail((cur) => (cur && cur.id === d.id && !cur.events.some((x) => x.n === d.event.n) ? { ...cur, events: [...cur.events, d.event] } : cur));
    });
    return () => es.close();
  }, [onOut]);

  useEffect(() => {
    if (!selected) return setDetail(null);
    let alive = true;
    fetch(`/api/console/incidents/${selected}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Detail | null) => alive && setDetail(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [selected]);

  const sel = list.find((i) => i.id === selected) ?? null;
  const logout = async () => {
    await fetch('/api/console/logout', { method: 'POST' });
    onOut();
  };
  const active = list.filter((i) => !i.ended);
  const inCpr = active.filter((i) => phaseTone(i.phase) === 'cpr').length;
  const silent = active.filter((i) => silentFor(i, now)).length;
  const live = active.filter((i) => i.mode === 'live').length;

  return (
    <div className="console">
      <header className="topbar">
        <span className="wordmark">
          <i aria-hidden="true" />
          naadi <small>108 console</small>
        </span>
        <span className="sep" />
        <span className={`live ${liveState === 'live' ? '' : 'off'}`}>{liveState === 'live' ? 'LIVE' : 'RECONNECTING'}</span>
        <div className="counts">
          <span className="count">
            <b>{active.length}</b>
            <small>Active</small>
          </span>
          <span className="count">
            <b className={inCpr ? 'hot' : ''}>{inCpr}</b>
            <small>In CPR</small>
          </span>
          <span className="count">
            <b className={silent ? 'warn' : ''}>{silent}</b>
            <small>Phone silent</small>
          </span>
          <span className="count">
            <b>{live}</b>
            <small>Real calls</small>
          </span>
        </div>
        <span className="sep" />
        <span className="clock">{istNow(now)} IST</span>
        <WarmVoices />
        <button className="chip" onClick={() => void logout()}>
          Log out
        </button>
      </header>

      <div className="desk">
        <section className="col" aria-label="Live sessions">
          <h3>
            Sessions <span className="num">{list.length}</span>
          </h3>
          <ul className="queue">
            {list.length === 0 && <li className="empty">No sessions yet. Start one from the coach; practice runs show here with a PRACTICE tag.</li>}
            {list.map((i) => {
              const tone = i.ended ? 'done' : phaseTone(i.phase);
              const quiet = silentFor(i, now);
              const running = i.cprStartedAt && tone === 'cpr' && !quiet;
              return (
                <li key={i.id}>
                  <button className={`item ${tone}`} aria-current={i.id === selected} onClick={() => setSelected(i.id)}>
                    <div className="top">
                      <span className="who">
                        {i.lang ? LANG_META[i.lang].name : 'Language not set'}
                        {i.lang && i.lang !== 'en' && <small lang={i.lang}>{LANG_META[i.lang].native}</small>}
                      </span>
                      {running ? <span className="timer">{mmss(now - i.cprStartedAt!)}</span> : i.mode === 'practice' ? <span className="chip tag">PRACTICE</span> : null}
                    </div>
                    <div className="meta">
                      <span className="state">{i.ended ? 'Closed' : phaseWords(i.phase)}</span>
                      <span className="when">{ago(i.createdAt, now)}</span>
                    </div>
                    {quiet && (
                      <span className="silent">
                        Phone silent {mmss(quiet)}
                        {i.mode === 'live' ? ' · call back' : ''}
                      </span>
                    )}
                    {i.lastUtterance && (
                      <div className="last" lang={i.lang ?? undefined}>
                        “{i.lastUtterance}”
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="mapcol">
          <ConsoleMap list={list} selected={selected} onSelect={setSelected} />
          {!list.some((i) => i.location) && <div className="map-empty chip">Sessions appear here once the phone shares its location</div>}
        </div>

        <section className="col detail" aria-label="Selected session">
          {sel && detail && detail.id === sel.id ? (
            <DetailPanel sum={sel} detail={detail} now={now} />
          ) : (
            <div className="nosel" style={{ gridRow: '1 / 4' }}>
              Pick a session to see its timeline.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function istNow(ms: number): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(ms));
}

/** Move the server's "last heard" onto this browser's clock, so a console with a wrong clock still judges silence right. */
function onLocalClock(s: Summary): Summary {
  if (s.seenAt == null || s.serverNow == null) return s;
  return { ...s, seenAt: Date.now() - (s.serverNow - s.seenAt) };
}

function DetailPanel({ sum, detail, now }: { sum: Summary; detail: Detail; now: number }) {
  const t = totals(detail.events, now);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [detail.events.length]);
  const loc = sum.location;
  const quiet = silentFor(sum, now);
  return (
    <>
      <header>
        <div className="lang">
          <span className="eyebrow">{sum.lang ? `${LANG_META[sum.lang].name} · ${LANG_META[sum.lang].native}` : 'Language not set yet'}</span>
          {sum.mode === 'practice' && <span className="chip tag">PRACTICE</span>}
        </div>
        <h2>{sum.ended ? 'Closed' : phaseWords(sum.phase)}</h2>
        {quiet && (
          <span className="silent">
            No word from the phone for {mmss(quiet)}.{sum.mode === 'live' ? ' Call the family back.' : ''}
          </span>
        )}
        <div className="loc">
          {loc ? (
            <>
              <span className="mono">
                {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
              </span>
              {loc.accuracy != null && <span>±{loc.accuracy} m</span>}
              <a href={`https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`} target="_blank" rel="noreferrer noopener">
                Open in Maps ↗
              </a>
            </>
          ) : (
            'Waiting for the phone to share its location'
          )}
        </div>
      </header>
      <div className="kpis">
        <div className={`kpi ${t.running ? 'hot' : ''}`}>
          <div className="v">{mmss(t.cprMs)}</div>
          <div className="k">CPR guidance</div>
        </div>
        <div className="kpi">
          <div className="v">{t.toFirstPushMs != null ? mmss(t.toFirstPushMs) : '–'}</div>
          <div className="k">To first push</div>
        </div>
        <div className="kpi">
          <div className="v">{t.switches}</div>
          <div className="k">Switches</div>
        </div>
      </div>
      <Copilot sum={sum} detail={detail} />
      <div className="transcript" ref={scroller}>
        <Timeline events={detail.events} />
      </div>
    </>
  );
}

function ConsoleMap({ list, selected, onSelect }: { list: Summary[]; selected: string | null; onSelect: (id: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([20.6, 78.9], 5);
    // OpenStreetMap's own tiles need no key; CSS turns them into a night map.
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  const located = useMemo(() => list.filter((i) => i.location), [list]);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const i of located) {
      const tone = i.ended ? '' : phaseTone(i.phase);
      const icon = L.divIcon({ className: '', html: `<div class="pin ${tone} ${i.mode === 'practice' ? 'practice' : ''}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
      const mk = L.marker([i.location!.lat, i.location!.lng], { icon, keyboard: true, title: phaseWords(i.phase) });
      mk.on('click', () => onSelect(i.id));
      g.addLayer(mk);
      if (i.location!.accuracy && i.id === selected) {
        g.addLayer(L.circle([i.location!.lat, i.location!.lng], { radius: i.location!.accuracy, color: '#FF5B30', weight: 1, opacity: 0.5, fillOpacity: 0.06 }));
      }
    }
    if (!fitted.current && located.length) {
      fitted.current = true;
      m.fitBounds(L.latLngBounds(located.map((i) => [i.location!.lat, i.location!.lng])).pad(0.5), { maxZoom: 14 });
    }
  }, [located, selected, onSelect]);

  useEffect(() => {
    const i = list.find((x) => x.id === selected);
    if (i?.location && map.current) map.current.flyTo([i.location.lat, i.location.lng], 15, { duration: 0.8 });
  }, [selected, list.find((x) => x.id === selected)?.location?.lat]);

  return <div className="map" ref={el} />;
}

const ACTIONS: CopilotAction[] = ['dispatch_ambulance', 'alert_responders', 'prealert_hospital'];

/**
 * The 108 copilot: plain rules suggest the next step, the operator approves it. Nothing in
 * the network moves without that tap. In the prototype the responders, ambulance and
 * hospital that answer are simulated.
 */
/** `send` lets the demo page approve with its own session token instead of the console sign-in. */
export function Copilot({ sum, detail, send }: { sum: Summary; detail: Detail; send?: (action: string) => Promise<Response> }) {
  const minuteMs = useNetMinuteMs();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // The demo page acts on its own run with its own token; the public console only watches.
  const viewOnly = useContext(ViewOnly);
  const canAct = Boolean(send) || !viewOnly;
  const net = networkOf(detail.events.flatMap((e) => (e.kind === 'net' ? [{ at: e.at, ev: e.ev }] : [])));
  const tips = suggest({ cprStarted: sum.cprStartedAt != null, located: sum.location != null, ended: sum.ended }, net);
  const done = (a: CopilotAction) => net.approved.includes(a);
  const act = async (action: string) => {
    setBusy(action);
    setErr(null);
    try {
      const r = send
        ? await send(action)
        : await fetch(`/api/staff/incidents/${sum.id}/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      if (!r.ok && r.status !== 409) setErr(r.status === 401 ? 'Signed out. Log in again.' : 'That did not go through. Try again.');
    } catch {
      setErr('No connection. Try again.');
    } finally {
      setBusy(null);
    }
  };
  if (sum.ended && !net.approved.length) return null;
  const helper = net.responders.find((r) => r.status === 'arrived') ?? net.responders.find((r) => r.status === 'accepted');
  return (
    <div className="copilot" aria-label="Copilot">
      <div className="eyebrow">Copilot{sum.mode === 'practice' ? ' · simulated network' : ' · suggestions only'}</div>
      {!canAct && sum.mode === 'practice' && <small className="silent">View only with the public PIN. The /demo page runs the whole rescue.</small>}
      {!sum.ended &&
        ACTIONS.filter((a) => !done(a)).map((a) => {
          const tip = tips.find((t) => t.action === a);
          return (
            <div key={a} className={`suggest ${tip ? 'on' : ''}`}>
              <div>
                <b>{actionWords(a)}</b>
                {tip && <small>{tip.why}</small>}
              </div>
              {/* Responders, ambulance and hospital are simulated, so they only answer practice sessions. */}
              {sum.mode === 'practice' && canAct && (
                <button className={`chip ${tip ? 'call' : ''}`} disabled={busy != null} onClick={() => void act(a)}>
                  {busy === a ? '…' : 'Approve'}
                </button>
              )}
            </div>
          );
        })}
      {err && <div className="silent">{err}</div>}
      {(net.responders.length > 0 || net.ambulance.status !== 'none' || net.hospital.status !== 'none') && (
        <ul className="netlist">
          {net.responders.length > 0 && (
            <li>
              <span>Responder</span>
              <b>{helper ? `${helper.name}, ${helper.status === 'arrived' ? 'with the patient' : etaText(helper.etaMin, minuteMs)}` : `${net.responders.length} alerted, waiting`}</b>
            </li>
          )}
          {net.ambulance.status !== 'none' && (
            <li>
              <span>Ambulance</span>
              <b>
                {net.ambulance.unit ?? '108'} · {net.ambulance.status === 'arrived' ? 'on scene' : etaText(net.ambulance.etaMin, minuteMs)}
              </b>
              {net.ambulance.status === 'dispatched' && !sum.ended && canAct && (
                <button className="chip" disabled={busy != null} onClick={() => void act('ambulance_arrived')}>
                  Mark arrived
                </button>
              )}
            </li>
          )}
          {net.hospital.status !== 'none' && (
            <li>
              <span>Hospital</span>
              <b>
                {net.hospital.name} · {net.hospital.status === 'ready' ? 'ready' : 'pre-alerted'}
              </b>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Makes every spoken line for every language ahead of time, so no rescue waits on a voice. */
function WarmVoices() {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const count = async () => {
    const h = (await (await fetch('/api/health')).json()) as { voiceDisk?: Record<string, number> };
    return Object.values(h.voiceDisk ?? {}).reduce((a, b) => a + b, 0);
  };
  const go = async () => {
    const r = await fetch('/api/console/voices/warm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ langs: LANGS }) });
    if (r.status !== 202 && r.status !== 409) return setMsg(r.status === 503 ? 'Voice is off' : 'Could not start');
    setMsg('Preparing…');
    setBusy(true);
    const all = LINE_IDS.length * LANGS.length;
    let last = -1;
    let still = 0;
    for (let i = 0; i < 240; i++) {
      await new Promise((res) => setTimeout(res, 5000));
      const n = await count().catch(() => last);
      setMsg(`${n} / ${all} voices ready`);
      if (n >= all) break;
      still = n === last ? still + 1 : 0;
      if (still >= 6) break; // nothing new for 30 s: stopped or out of credit
      last = n;
    }
    setBusy(false);
  };
  return (
    <button className="chip" disabled={busy} onClick={() => void go()} title="Make every spoken line ahead of time">
      {msg ?? 'Prepare voices'}
    </button>
  );
}
