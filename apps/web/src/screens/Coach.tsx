import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { HANDOVER_UI, LANGS, LANG_META, cprElapsedMs, demoTimeNote, isLang, stepOf, ui, type Intent, type Lang, type StepName } from '@naadi/core';
import { audioEngine } from '../lib/audio';
import { CoachRuntime, type View } from '../lib/runtime';
import { navigate } from '../lib/router';
import { mmss } from '../lib/format';
import { Dial, Voice } from '../components/Dial';
import { PulseLine } from '../components/PulseLine';
import { Caption } from '../components/Caption';
import { QrCode } from '../components/QrCode';
import { useNetMinuteMs } from '../lib/useNetMinute';
import { AudioResume } from '../lib/audio-resume';

// The call-108 alert is said on the way to the hands step, with its own button above, so it is not a dot.
const STEPS: StepName[] = ['check', 'hands', 'push', 'handover'];
const STEP_KEY = { check: 'stepCheck', alert: 'stepAlert', hands: 'stepHands', push: 'stepPush', handover: 'stepHandover' } as const;

export function Coach({ params }: { params: URLSearchParams }) {
  const mode = params.get('mode') === 'practice' ? 'practice' : 'live';
  const qLang = params.get('lang');
  const startLang: Lang | null = isLang(qLang) ? qLang : null;
  const audio = audioEngine();
  const [needsTap, setNeedsTap] = useState(!audio.running);
  // The live demo replaces the microphone with a script; only ever in practice.
  const scripted = mode === 'practice' && params.get('demo') === '1';
  const runtime = useMemo(() => new CoachRuntime(mode, startLang, audio, scripted), [mode, startLang, audio, scripted]);

  useEffect(() => {
    if (needsTap) return;
    void runtime.start();
    return () => runtime.dispose();
  }, [runtime, needsTap]);

  const resume = useMemo(() => new AudioResume(audio), [audio]);
  useEffect(() => {
    resume.start();
    return () => resume.stop();
  }, [resume]);

  const view = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const phase = useCallback(() => runtime.beatPhase, [runtime]);

  // Inside the live demo page, hand this run's session to the page that framed it (same origin only).
  const run = params.get('run');
  const inc = view.incident;
  useEffect(() => {
    if (!scripted || !inc || window.parent === window) return;
    window.parent.postMessage({ type: 'naadi-demo', run, id: inc.id, token: inc.token }, location.origin);
  }, [scripted, inc, run]);

  if (needsTap) {
    return (
      <div className="overlay">
        <button
          className="sound-btn"
          aria-label={ui(startLang ?? 'en', 'tapForSound')}
          onClick={() => {
            void audio.unlock().then(() => setNeedsTap(false));
          }}
        >
          <SpeakerIcon />
        </button>
        <p lang={startLang ?? 'en'}>{ui(startLang ?? 'en', 'tapForSound')}</p>
      </div>
    );
  }

  return (
    <>
      <CoachView view={view} runtime={runtime} beatPhase={phase} resume={resume} />
      <ResumeSound resume={resume} lang={view.state.lang} />
    </>
  );
}

/** Full-screen "tap to resume sound" after a screen lock left the audio suspended. A label, not a spoken line. */
function ResumeSound({ resume, lang }: { resume: AudioResume; lang: Lang }) {
  const mode = useSyncExternalStore(resume.subscribe, () => resume.mode);
  if (mode !== 'overlay') return null;
  const text = ui(lang, 'tapToResumeSound');
  return (
    <div className="overlay resume-sound" role="alertdialog" aria-label={text} onClick={() => void resume.tap()}>
      <button className="sound-btn" aria-label={text}>
        <SpeakerIcon />
      </button>
      <p lang={lang}>{text}</p>
    </div>
  );
}

const SHIFT_MS = 120_000;

function CoachView({ view, runtime, beatPhase, resume }: { view: View; runtime: CoachRuntime; beatPhase: () => number; resume: AudioResume }) {
  const resumeMode = useSyncExternalStore(resume.subscribe, () => resume.mode);
  const s = view.state;
  const lang = s.lang;
  const t = (k: Parameters<typeof ui>[1]) => ui(lang, k);
  const [now, setNow] = useState(Date.now());
  const [pickLang, setPickLang] = useState(false);
  const [askExit, setAskExit] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const step = stepOf(s.phase);
  const stepIdx = STEPS.indexOf(step);
  const cpr = cprElapsedMs(s, now);
  const tap = (i: Intent, label?: Parameters<typeof ui>[1]) => runtime.tap(i, label);

  const leave = () => {
    runtime.end();
    navigate('/', true);
  };
  // A stray tap must never stop the beat: once coaching has begun, leaving asks first.
  const exit = () => (s.phase === 'IDLE' || s.phase === 'HANDOVER' ? leave() : setAskExit(true));

  let dialMode: 'beat' | 'listen' | 'calm' | 'ok' = 'calm';
  if (s.beatOn) dialMode = 'beat';
  else if (s.phase === 'RECOVERY' || s.phase === 'CONSCIOUS') dialMode = 'ok';
  else if (view.stt === 'listening') dialMode = 'listen';

  const cap = view.caption;
  const speaking = cap != null && performance.now() < cap.startedAt + cap.durationMs;

  let dialContent: React.ReactNode;
  if (s.beatOn) {
    dialContent = (
      <div>
        <div className="t">{mmss(cpr)}</div>
        <div className="l" lang={lang}>
          {t('push')}
        </div>
      </div>
    );
  } else if (s.phase === 'POSITION') {
    dialContent = <HandsIcon />;
  } else if (dialMode === 'ok') {
    dialContent = <BreathIcon />;
  } else {
    dialContent = (
      <div style={{ display: 'grid', justifyItems: 'center' }}>
        <Voice state={speaking ? 'speaking' : view.stt === 'listening' ? 'hearing' : 'still'} />
        <div className={`cap ${!speaking && view.stt === 'listening' ? 'on' : ''}`} lang={lang}>
          {speaking ? 'Naadi' : view.stt === 'listening' ? t('listening') : ' '}
        </div>
      </div>
    );
  }

  return (
    <div className="coach">
      <div className="beat-glow" aria-hidden="true" />
      <div className="coach-top">
        <div className="bar">
          <button className="chip icon" onClick={exit} aria-label={t('backHome')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <div className="where" aria-live="polite">
            <small className="num">
              {stepIdx + 1} / {STEPS.length}
            </small>
            <b lang={lang}>{t(STEP_KEY[step])}</b>
          </div>
          <div className="chips">
            {runtime.mode === 'practice' && <span className="chip tag">{runtime.scripted ? 'DEMO' : 'PRACTICE'}</span>}
            <button className="chip" lang={s.langLocked ? lang : undefined} onClick={() => setPickLang(true)} aria-label={t('chooseLanguage')}>
              {/* Until the rescuer's language is known, say so rather than show a guess. */}
              {s.langLocked ? LANG_META[lang].native : 'Auto'}
            </button>
          </div>
        </div>
        <ol className="steps">
          {STEPS.map((st, i) => {
            const done = i < stepIdx;
            const nowStep = st === step;
            return <li key={st} className={nowStep ? 'now' : done ? 'done' : ''} aria-current={nowStep ? 'step' : undefined} aria-label={t(STEP_KEY[st])} />;
          })}
        </ol>
        <div className="status-row">
          {!view.online && <span className="chip dot warn">{t('offline')}</span>}
          {!view.voiceOk && <span className="chip dot warn">{t('voiceOff')}</span>}
          {resumeMode === 'banner' && (
            <button className="chip dot warn resume-chip" lang={lang} onClick={() => void resume.tap()}>
              {t('tapToResumeSound')}
            </button>
          )}
          {view.listeningOff && <span className="chip dot warn" role="status">{t('listeningOff')}</span>}
          <NetChips net={view.net} />
        </div>
        {runtime.mode === 'live' ? (
          <a className="call-108" href="tel:108" lang={lang}>
            <PhoneIcon />
            {t('call108')}
          </a>
        ) : (
          <span className="call-108 off" lang={lang}>
            <PhoneIcon />
            {t('call108Practice')}
          </span>
        )}
      </div>

      {s.phase === 'HANDOVER' ? (
        <Handover view={view} runtime={runtime} onDone={leave} />
      ) : (
        <>
          <div className="stage">
            <Dial mode={dialMode} phase={beatPhase} shift={s.beatOn ? (cpr % SHIFT_MS) / SHIFT_MS : null} label={s.beatOn ? mmss(cpr) : t(STEP_KEY[step])}>
              {dialContent}
            </Dial>
            <div className="trace">
              <PulseLine phase={s.beatOn ? beatPhase : null} idle={!s.beatOn} color={s.beatOn ? '#ff5b30' : dialMode === 'ok' ? '#3ddc97' : '#5a544c'} />
            </div>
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

      {askExit && (
        <div className="sheet-backdrop" onClick={() => setAskExit(false)}>
          <div className="sheet" role="alertdialog" aria-label={t('stopAsk')} onClick={(e) => e.stopPropagation()}>
            <h2 lang={lang}>{t('stopAsk')}</h2>
            <div className="controls two">
              <button className="btn primary" lang={lang} autoFocus onClick={() => setAskExit(false)}>
                {t('keepGoing')}
              </button>
              <button className="btn quiet" lang={lang} onClick={leave}>
                {t('stopYes')}
              </button>
            </div>
          </div>
        </div>
      )}

      {(pickLang || view.langGrid) && (
        <div className="sheet-backdrop" onClick={() => setPickLang(false)}>
          <div className="sheet" role="dialog" aria-label={t('chooseLanguage')} onClick={(e) => e.stopPropagation()}>
            <h2 lang={lang}>{t('chooseLanguage')}</h2>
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

type Tap = (i: Intent, label?: Parameters<typeof ui>[1]) => void;

function Controls({ view, t, tap, ready, showLangs }: { view: View; t: (k: Parameters<typeof ui>[1]) => string; tap: Tap; ready: () => void; showLangs: () => void }) {
  const p = view.state.phase;
  const lang = view.state.lang;
  // A plain function, not a component: a component made here would remount every tick and drop taps.
  const B = ({ cls = '', on, k }: { cls?: string; on: () => void; k: Parameters<typeof ui>[1] }) => (
    <button key={k} className={`btn ${cls}`} onClick={on} lang={lang}>
      {t(k)}
    </button>
  );
  switch (p) {
    case 'IDLE':
    case 'LISTEN':
      return (
        <div className="controls two">
          {B({ cls: 'primary wide', on: () => tap('NOT_BREATHING'), k: 'notBreathing' })}
          {B({ on: () => tap('NO', 'notResponding'), k: 'notResponding' })}
          {B({ on: showLangs, k: 'chooseLanguage' })}
        </div>
      );
    case 'ASK_RESPONSIVE':
      return (
        <div className="controls three">
          {B({ on: () => tap('YES', 'responding'), k: 'responding' })}
          {B({ cls: 'primary', on: () => tap('NO', 'notResponding'), k: 'notResponding' })}
          {B({ on: () => tap('UNSURE'), k: 'notSure' })}
        </div>
      );
    case 'ASK_BREATHING':
      return (
        <div className="controls three">
          {B({ on: () => tap('YES', 'breathingOk'), k: 'breathingOk' })}
          {B({ cls: 'primary', on: () => tap('NO', 'notBreathing'), k: 'notBreathing' })}
          {B({ on: () => tap('UNSURE'), k: 'notSure' })}
        </div>
      );
    case 'CONSCIOUS':
    case 'RECOVERY':
      return (
        <div className="controls two">
          {B({ cls: 'primary', on: () => tap('NOT_BREATHING'), k: 'notBreathing' })}
          {B({ on: () => tap('AMBULANCE'), k: 'ambulance' })}
        </div>
      );
    case 'POSITION':
      return (
        <div className="controls">
          {B({ cls: 'primary', on: ready, k: 'ready' })}
        </div>
      );
    case 'CPR':
      return (
        <div className="controls three">
          {B({ on: () => tap('TIRED'), k: 'tired' })}
          {B({ on: () => tap('BREATHING'), k: 'breathing' })}
          {B({ on: () => tap('AMBULANCE'), k: 'ambulance' })}
        </div>
      );
    // Stopping the beat takes a button that says exactly what is true, never a bare "Yes".
    case 'CONFIRM_BREATHING':
      return (
        <div className="controls two">
          {B({ cls: 'primary', on: () => tap('NO', 'keepGoing'), k: 'keepGoing' })}
          {B({ cls: 'ok', on: () => tap('YES', 'breathingOk'), k: 'breathingOk' })}
        </div>
      );
    case 'CONFIRM_AMBULANCE':
      return (
        <div className="controls two">
          {B({ cls: 'primary', on: () => tap('NO', 'keepGoing'), k: 'keepGoing' })}
          {B({ cls: 'ok', on: () => tap('YES', 'crewTookOver'), k: 'crewTookOver' })}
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
  // The family's language beside the crew's English, where Naadi has the words (Hindi, Tamil, Telugu).
  const fam = h?.family ? HANDOVER_UI[h.family.lang] : undefined;
  const both = (en: string, key: Exclude<keyof NonNullable<typeof fam>, 'records'>) =>
    fam ? (
      <>
        <span lang={h!.family!.lang}>{fam[key]}</span>
        <span className="en-under">{en}</span>
      </>
    ) : (
      en
    );
  return (
    <div className="handover">
      <div>
        <span className="eyebrow hot">For the ambulance crew</span>
        <h2 lang={lang}>{ui(lang, 'handoverTitle')}</h2>
      </div>
      {h && (
        <div className="stat-row">
          <div className="stat hot">
            <span className="k">{both('CPR guidance', 'cprGuidance')}</span>
            <span className="v">{mmss(h.cprMs)}</span>
          </div>
          <div className="stat">
            <span className="k">{both('Start to CPR guidance', 'startToCpr')}</span>
            <span className="v">{h.collapseToCprSec != null ? mmss(h.collapseToCprSec * 1000) : '–'}</span>
          </div>
        </div>
      )}
      {h?.family && fam && (
        <div className="card">
          <ol className="steps-done" lang={h.family.lang}>
            {h.family.lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        </div>
      )}
      <div className="card">
        {fam && (
          <span className="eyebrow" style={{ display: 'block', marginBottom: 8 }}>
            {both('In English, for the crew', 'inEnglish')}
          </span>
        )}
        <ol className="steps-done">{h?.lines.map((l, i) => <li key={i}>{l}</li>)}</ol>
      </div>
      {inc && (
        <div className="card qr">
          <QrCode text={inc.reportUrl} label="QR code for the full report" />
          <div>
            <strong>{both('Full timeline for the crew', 'fullTimeline')}</strong>
            <div className="muted" style={{ fontSize: 15, marginTop: 4 }}>
              {both("Scan to open the report with the family's words and times.", 'scan')}
            </div>
            <a className="open-report" href={inc.reportUrl}>
              {both('Open it on this phone', 'openHere')}
            </a>
          </div>
        </div>
      )}
      <div className="controls two">
        <button className="btn primary" onClick={() => runtime.readHandover()}>
          <SpeakerIcon size={22} />
          <span className="label-stack">{both('Read aloud', 'readAloud')}</span>
        </button>
        <button className="btn" onClick={() => void share()} disabled={!inc}>
          <span className="label-stack">{both('Share report', 'share')}</span>
        </button>
        <button className="btn wide" onClick={() => runtime.resume()} lang={lang}>
          {ui(lang, 'resumeCpr')}
        </button>
        <button className="btn quiet wide" onClick={onDone} lang={lang}>
          {ui(lang, 'backHome')}
        </button>
      </div>
    </div>
  );
}

function PhoneIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
    </svg>
  );
}

function SpeakerIcon({ size = 64 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H3v6h3l5 4V5z" fill="currentColor" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}
/** Where the hands go: a chest seen from above, heel of the hand on the middle of the breastbone. */
function HandsIcon() {
  return (
    <svg className="icon chest" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 47c0-10 5-15 12-17M45 47c0-10-5-15-12-17" strokeWidth="2" opacity="0.5" />
      <path d="M15 30c2.6-3.4 5.6-5 9-5s6.4 1.6 9 5" strokeWidth="2" opacity="0.5" />
      <path d="M24 41v6" strokeWidth="2" opacity="0.4" />
      <rect x="15" y="29" width="18" height="12" rx="6" strokeWidth="2.4" fill="currentColor" fillOpacity="0.12" />
      <path d="M20 29v5M24 29v5.5M28 29v5" strokeWidth="2" />
      <path d="M24 3v15M18.5 12.5L24 18l5.5-5.5" strokeWidth="2.6" />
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

/** Who is coming, shown with numbers and names only so it reads the same in every language. */
function NetChips({ net }: { net: View['net'] }) {
  const minuteMs = useNetMinuteMs();
  const demoNote = demoTimeNote(minuteMs);
  if (!net) return null;
  const helper = net.responders.find((r) => r.status === 'arrived') ?? net.responders.find((r) => r.status === 'accepted');
  const amb = net.ambulance;
  const hosp = net.hospital;
  return (
    <>
      {helper && (
        <span className="chip live net" aria-label={helper.name} title={demoNote ?? undefined}>
          <span aria-hidden="true">🧑‍⚕️</span> {helper.name.split(' ')[0]}
          {helper.status === 'arrived' ? ' ✓' : helper.etaMin != null ? ` · ${helper.etaMin}′${demoNote ? ' demo' : ''}` : ''}
        </span>
      )}
      {amb.status !== 'none' && (
        <span className="chip live net" aria-label={amb.unit ?? '108'} title={demoNote ?? undefined}>
          <span aria-hidden="true">🚑</span> {amb.status === 'arrived' ? '✓' : amb.etaMin != null ? `${amb.etaMin}′${demoNote ? ' demo' : ''}` : '…'}
        </span>
      )}
      {hosp.status !== 'none' && (
        <span className="chip net" aria-label={hosp.name ?? ''}>
          <span aria-hidden="true">🏥</span> {hosp.status === 'ready' ? '✓' : '…'}
        </span>
      )}
    </>
  );
}
