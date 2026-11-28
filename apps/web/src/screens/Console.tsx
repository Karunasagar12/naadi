import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LANG_META } from '@naadi/core';
import { Timeline } from '../components/Timeline';
import { ago, mmss, phaseTone, phaseWords, silentFor } from '../lib/format';
import { totals, type Detail, type ServerEvent, type Summary } from '../lib/incident';
import { navigate } from '../lib/router';

type Auth = 'checking' | 'out' | 'in';

export default function Console() {
  const [auth, setAuth] = useState<Auth>('checking');
  useEffect(() => {
    fetch('/api/console/me')
      .then((r) => r.json())
      .then((d: { ok: boolean }) => setAuth(d.ok ? 'in' : 'out'))
      .catch(() => setAuth('out'));
  }, []);
  if (auth === 'checking') return null;
  if (auth === 'out') return <Login onIn={() => setAuth('in')} />;
  return <Dispatch onOut={() => setAuth('out')} />;
}

function Login({ onIn }: { onIn: () => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((c: { demoPin: boolean }) => setDemo(c.demoPin))
      .catch(() => undefined);
  }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/console/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    if (res.ok) onIn();
    else setErr(res.status === 429 ? 'Too many tries. Wait a minute.' : 'Wrong PIN.');
  };
  return (
    <div className="login">
      <form onSubmit={submit}>
        <span className="wordmark" style={{ justifySelf: 'center' }}>
          <i aria-hidden="true" />
          Naadi · 108 console
        </span>
        <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
          A dispatcher's view of live Naadi sessions: location, CPR time and the family's words in English.
        </p>
        <label className="visually-hidden" htmlFor="pin">
          Console PIN
        </label>
        <input id="pin" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="PIN" autoFocus />
        {err && <div className="chip dot warn" style={{ justifySelf: 'center' }}>{err}</div>}
        <button className="btn primary" type="submit">
          Open console
        </button>
        {demo && <p className="muted" style={{ textAlign: 'center', fontSize: 15, margin: 0 }}>Demo PIN: 108108</p>}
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
  const [live, setLive] = useState<'connecting' | 'live' | 'lost'>('connecting');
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

  return (
    <div className="console">
      <ConsoleMap list={list} selected={selected} onSelect={setSelected} />
      {live === 'lost' && <div className="banner chip dot warn">Reconnecting to live updates…</div>}

      <section className="panel list" aria-label="Live sessions">
        <header>
          <div className="row">
            <span className="wordmark">
              <i aria-hidden="true" />
              108 console
            </span>
            <button className="chip" onClick={() => void logout()}>
              Log out
            </button>
          </div>
          <div className="muted" style={{ fontSize: 15 }}>
            {list.filter((i) => !i.ended).length} active · {live === 'live' ? 'live' : 'connecting'}
          </div>
        </header>
        <ul>
          {list.length === 0 && <li className="empty">No emergencies. Practice runs show here with a PRACTICE tag.</li>}
          {list.map((i) => {
            const tone = i.ended ? 'done' : phaseTone(i.phase);
            const quiet = silentFor(i, now);
            return (
              <li key={i.id}>
                <button className="item" aria-current={i.id === selected} onClick={() => setSelected(i.id)}>
                  <div className="top">
                    <span className="who">
                      <span className={`status-dot ${tone === 'done' ? '' : tone}`} />
                      {i.lang ? LANG_META[i.lang].name : 'Language not set'}
                    </span>
                    {i.mode === 'practice' ? <span className="chip tag">PRACTICE</span> : <span className="muted num" style={{ fontSize: 14 }}>{ago(i.createdAt, now)}</span>}
                  </div>
                  <div className="state">
                    {i.ended ? 'Closed' : phaseWords(i.phase)}
                    {i.cprStartedAt && tone === 'cpr' && !quiet ? ` · ${mmss(now - i.cprStartedAt)}` : ''}
                  </div>
                  {quiet && <div className="silent">Phone silent for {mmss(quiet)}.{i.mode === 'live' ? ' Call the family back.' : ''}</div>}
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

      {sel && detail && detail.id === sel.id && <DetailPanel sum={sel} detail={detail} now={now} />}
    </div>
  );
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
  return (
    <section className="panel detail" aria-label="Selected session">
      <header>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 15 }}>
            {sum.lang ? `${LANG_META[sum.lang].name} · ${LANG_META[sum.lang].native}` : 'Language not set yet'}
          </span>
          {sum.mode === 'practice' && <span className="chip tag">PRACTICE</span>}
        </div>
        <h2>{sum.ended ? 'Closed' : phaseWords(sum.phase)}</h2>
        {silentFor(sum, now) && <div className="silent">No word from the phone for {mmss(now - (sum.seenAt ?? sum.updatedAt))}.{sum.mode === 'live' ? ' Call the family back.' : ''}</div>}
        <div className="muted" style={{ fontSize: 15 }}>
          {loc ? (
            <>
              {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
              {loc.accuracy != null ? ` · ±${loc.accuracy} m` : ''} ·{' '}
              <a href={`https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`} target="_blank" rel="noreferrer noopener">
                Open in Maps
              </a>
            </>
          ) : (
            'Waiting for location'
          )}
        </div>
      </header>
      <div className="kpis">
        <div className="kpi">
          <div className="v num">{mmss(t.cprMs)}</div>
          <div className="k">CPR time</div>
        </div>
        <div className="kpi">
          <div className="v num">{t.cprStartedAt ? mmss(t.cprStartedAt - detail.createdAt) : '–'}</div>
          <div className="k">To first push</div>
        </div>
        <div className="kpi">
          <div className="v num">{t.switches}</div>
          <div className="k">Switches</div>
        </div>
      </div>
      <div className="transcript" ref={scroller}>
        <Timeline events={detail.events} />
      </div>
    </section>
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
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      subdomains: 'abcd',
      attribution: '© OpenStreetMap contributors © CARTO',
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
        g.addLayer(L.circle([i.location!.lat, i.location!.lng], { radius: i.location!.accuracy, color: '#FF6B3D', weight: 1, opacity: 0.5, fillOpacity: 0.06 }));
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
