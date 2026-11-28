import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { LANGS, LANG_META, cprElapsedMs, isLang, stepOf, ui, type Intent, type Lang, type StepName } from '@naadi/core';
import { audioEngine } from '../lib/audio';
import { CoachRuntime, type View } from '../lib/runtime';
import { navigate } from '../lib/router';
import { mmss } from '../lib/format';
import { Orb } from '../components/Orb';
import { Caption } from '../components/Caption';

const STEPS: StepName[] = ['check', 'alert', 'hands', 'push', 'handover'];
const STEP_KEY = { check: 'stepCheck', alert: 'stepAlert', hands: 'stepHands', push: 'stepPush', handover: 'stepHandover' } as const;

export function Coach({ params }: { params: URLSearchParams }) {
  const mode = params.get('mode') === 'practice' ? 'practice' : 'live';
  const qLang = params.get('lang');
  const startLang: Lang | null = isLang(qLang) ? qLang : null;
  const audio = audioEngine();
  const [needsTap, setNeedsTap] = useState(!audio.running);
  const runtime = useMemo(() => new CoachRuntime(mode, startLang, audio), [mode, startLang, audio]);

  useEffect(() => {
    if (needsTap) return;
    void runtime.start();
    return () => runtime.dispose();
  }, [runtime, needsTap]);

  const view = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const phase = useCallback(() => runtime.beatPhase, [runtime]);

  if (needsTap) {
    return (
      <div className="overlay">
        <button
          className="btn primary"
          style={{ minWidth: 260, minHeight: 96, fontSize: 24 }}
          onClick={() => {
            void audio.unlock().then(() => setNeedsTap(false));
          }}
        >
          {ui(startLang ?? 'en', 'tapForSound')}
        </button>
      </div>
    );
  }

  return <CoachView view={view} runtime={runtime} beatPhase={phase} />;
}

function CoachView({ view, runtime, beatPhase }: { view: View; runtime: CoachRuntime; beatPhase: () => number }) {
  const s = view.state;
  const lang = s.lang;
  const t = (k: Parameters<typeof ui>[1]) => ui(lang, k);
  const [now, setNow] = useState(Date.now());
  const [pickLang, setPickLang] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const step = stepOf(s.phase);
  const stepIdx = STEPS.indexOf(step);
  const cpr = cprElapsedMs(s, now);
  const tap = (i: Intent) => runtime.tap(i);

  const exit = () => {
    runtime.end();
    navigate('/', true);
  };

  let orbMode: 'beat' | 'listen' | 'calm' | 'ok' = 'calm';
  if (s.beatOn) orbMode = 'beat';
  else if (s.phase === 'RECOVERY' || s.phase === 'CONSCIOUS') orbMode = 'ok';
  else if (view.stt === 'listening') orbMode = 'listen';

  let orbContent: React.ReactNode;
  if (s.beatOn) {
    orbContent = (
      <div>
        <div className="big num">{mmss(cpr)}</div>
        <div className="small">{t('push')}</div>
      </div>
    );
  } else if (s.phase === 'POSITION') {
    orbContent = <HandsIcon />;
  } else if (orbMode === 'ok') {
    orbContent = <BreathIcon />;
  } else {
    orbContent = view.stt === 'listening' ? <MicIcon /> : <span className="big" aria-hidden="true">?</span>;
  }

  return (
    <div className="coach">
      <div className="coach-top">
        <div className="bar">
          <button className="chip" onClick={exit} aria-label={t('backHome')}>
            ✕
          </button>
          <div className="chips">
            {runtime.mode === 'practice' && <span className="chip tag">PRACTICE</span>}
            {!view.online && <span className="chip dot warn">{t('offline')}</span>}
            {view.stt === 'listening' && <span className="chip dot live">{t('listening')}</span>}
            {!view.voiceOk && <span className="chip dot warn">{t('voiceOff')}</span>}
            <button className="chip" lang={s.langLocked ? lang : undefined} onClick={() => setPickLang(true)} aria-label={t('chooseLanguage')}>
              {/* Until the rescuer's language is known, say so rather than show a guess. */}
              {s.langLocked ? LANG_META[lang].native : 'Auto'}
            </button>
          </div>
        </div>
        <ol className="steps" aria-label="Steps">
          {STEPS.map((st, i) => {
            const done = i < stepIdx || (st === 'alert' && view.alertAt != null && stepIdx > 1);
            const nowStep = st === step;
            return (
              <li key={st} className={nowStep ? 'now' : done ? 'done' : ''} aria-current={nowStep ? 'step' : undefined} lang={lang}>
                {t(STEP_KEY[st])}
              </li>
            );
          })}
        </ol>
      </div>

      {s.phase === 'HANDOVER' ? (
        <Handover view={view} runtime={runtime} onDone={exit} />
      ) : (
        <>
          <div className="stage">
            <Orb mode={orbMode} phase={beatPhase} label={s.beatOn ? `${mmss(cpr)} of CPR` : s.phase}>
              {orbContent}
            </Orb>
            <div style={{ width: '100%' }}>
              <Caption caption={view.caption} />
              <div className={`heard ${view.heard?.matched ? 'matched' : ''}`} aria-live="polite">
                {view.partial ? <q>{view.partial}</q> : view.heard && now - view.heard.at < 6000 ? <q>{view.heard.text}</q> : null}
              </div>
            </div>
          </div>
          <Controls view={view} t={t} tap={tap} ready={() => runtime.ready()} showLangs={() => setPickLang(true)} />
        </>
      )}

      {(pickLang || view.langGrid) && (
        <div className="sheet-backdrop" onClick={() => setPickLang(false)}>
          <div className="sheet" role="dialog" aria-label={t('chooseLanguage')} onClick={(e) => e.stopPropagation()}>
            <h2>{t('chooseLanguage')}</h2>
            <div className="lang-grid">
              {LANGS.map((l) => (
                <button
                  key={l}
                  className={`btn ${l === lang && s.langLocked ? 'primary' : ''}`}
                  lang={l}
                  onClick={() => {
                    runtime.chooseLang(l);
                    setPickLang(false);
                  }}
                >
                  {LANG_META[l].native}
                  <small>{LANG_META[l].name}</small>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Controls({ view, t, tap, ready, showLangs }: { view: View; t: (k: Parameters<typeof ui>[1]) => string; tap: (i: Intent) => void; ready: () => void; showLangs: () => void }) {
  const p = view.state.phase;
  switch (p) {
    case 'IDLE':
    case 'LISTEN':
      return (
        <div className="controls two">
          <button className="btn primary wide" onClick={() => tap('NOT_BREATHING')}>
            {t('notBreathing')}
          </button>
          <button className="btn" onClick={() => tap('NO')}>
            {t('notResponding')}
          </button>
          <button className="btn" onClick={showLangs}>
            {t('chooseLanguage')}
          </button>
        </div>
      );
    case 'ASK_RESPONSIVE':
      return (
        <div className="controls three">
          <button className="btn" onClick={() => tap('YES')}>{t('responding')}</button>
          <button className="btn primary" onClick={() => tap('NO')}>{t('notResponding')}</button>
          <button className="btn" onClick={() => tap('UNSURE')}>{t('notSure')}</button>
        </div>
      );
    case 'ASK_BREATHING':
      return (
        <div className="controls three">
          <button className="btn" onClick={() => tap('YES')}>{t('breathingOk')}</button>
          <button className="btn primary" onClick={() => tap('NO')}>{t('notBreathing')}</button>
          <button className="btn" onClick={() => tap('UNSURE')}>{t('notSure')}</button>
        </div>
      );
    case 'CONSCIOUS':
      return (
        <div className="controls two">
          <button className="btn primary" onClick={() => tap('NOT_BREATHING')}>{t('notBreathing')}</button>
          <button className="btn" onClick={() => tap('AMBULANCE')}>{t('ambulance')}</button>
        </div>
      );
    case 'POSITION':
      return (
        <div className="controls">
          <button className="btn primary" onClick={ready}>{t('ready')}</button>
        </div>
      );
    case 'CPR':
      return (
        <div className="controls three">
          <button className="btn" onClick={() => tap('TIRED')}>{t('tired')}</button>
          <button className="btn" onClick={() => tap('BREATHING')}>{t('breathing')}</button>
          <button className="btn" onClick={() => tap('AMBULANCE')}>{t('ambulance')}</button>
        </div>
      );
    case 'CONFIRM_BREATHING':
    case 'CONFIRM_AMBULANCE':
      return (
        <div className="controls two">
          <button className="btn ok" onClick={() => tap('YES')}>{t('yes')}</button>
          <button className="btn" onClick={() => tap('NO')}>{t('no')}</button>
        </div>
      );
    case 'RECOVERY':
      return (
        <div className="controls two">
          <button className="btn primary" onClick={() => tap('NOT_BREATHING')}>{t('notBreathing')}</button>
          <button className="btn" onClick={() => tap('AMBULANCE')}>{t('ambulance')}</button>
        </div>
      );
    default:
      return null;
  }
}

function Handover({ view, runtime, onDone }: { view: View; runtime: CoachRuntime; onDone: () => void }) {
  const lang = view.state.lang;
  const h = view.handover;
  const inc = view.incident;
  const share = async () => {
    if (!inc) return;
    const text = `Naadi CPR handover: ${inc.reportUrl}`;
    if (navigator.share) await navigator.share({ title: 'Naadi handover', text, url: inc.reportUrl }).catch(() => undefined);
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  };
  return (
    <div className="handover">
      <h2 lang={lang}>{ui(lang, 'handoverTitle')}</h2>
      {h && (
        <div className="card cpr-total">
          <span className="big num">{h.cprMinutes}</span>
          <span className="muted">minutes of CPR</span>
        </div>
      )}
      <div className="card">
        <ul className="facts">{h?.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </div>
      {inc && (
        <div className="card qr">
          <img src={`/api/report/${inc.token}/qr.svg`} alt="QR code for the full report" />
          <div>
            <strong>Full timeline for the crew</strong>
            <div className="muted" style={{ fontSize: 15 }}>
              Scan to open the report with the family's words and times.
            </div>
          </div>
        </div>
      )}
      <div className="controls two">
        <button className="btn primary" onClick={() => runtime.readHandover()}>
          Read aloud
        </button>
        <button className="btn" onClick={() => void share()} disabled={!inc}>
          Share report
        </button>
        <button className="btn quiet wide" onClick={onDone} lang={lang}>
          {ui(lang, 'backHome')}
        </button>
      </div>
    </div>
  );
}

function MicIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}
function HandsIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 13V7.5a1.5 1.5 0 0 1 3 0V12M10 11V5.5a1.5 1.5 0 0 1 3 0V11M13 11V6.5a1.5 1.5 0 0 1 3 0V13" />
      <path d="M16 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4 15.2a1.5 1.5 0 0 1 2.3-1.9L7 14" />
    </svg>
  );
}
function BreathIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}
