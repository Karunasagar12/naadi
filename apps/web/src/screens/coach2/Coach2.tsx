import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isLang, line, ui, type Lang } from '@naadi/core';
import { navigate, useLocation } from '../../lib/router';
import { savedLang } from '../../lib/prefs';
import { c2 } from '../../lib/coach2-labels';
import { countAt, formatElapsed } from '../../lib/coach2-count';
import './coach2.css';

/**
 * /coach2: scripted preview of the agent-coach family screens. No AI, no network, no sound.
 * A tiny local driver steps through the screens (?step=1..7, or the corner "next").
 * Clips: each step has a 16:9 slot that takes a video src later; until then a neutral block.
 */

const STEPS = ['start', 'shout', 'breathing', 'hands', 'push', 'recovery', 'handover'] as const;
type Step = (typeof STEPS)[number];
const STATES = ['listening', 'cantHear', 'soundOff'] as const;
type Status = (typeof STATES)[number];

/** Filled in when real clips exist. Left empty: no third-party video is embedded. */
const CLIPS: Partial<Record<Step, string>> = {};

function stepFrom(p: URLSearchParams): number {
  const n = Number(p.get('step'));
  return Number.isInteger(n) && n >= 1 && n <= STEPS.length ? n : 1;
}

export default function Coach2() {
  const url = useLocation();
  const p = url.searchParams;
  const langParam = p.get('lang');
  const lang: Lang = isLang(langParam) ? langParam : (savedLang() ?? 'en');
  const theme = p.get('theme') === 'light' || p.get('theme') === 'dark' ? p.get('theme')! : 'auto';
  const stateParam = p.get('state');
  const status: Status = (STATES as readonly string[]).includes(stateParam ?? '') ? (stateParam as Status) : 'listening';
  const n = stepFrom(p);
  const step = STEPS[n - 1]!;

  const go = (to: number, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams(p);
    q.set('step', String(to));
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    navigate(`/coach2?${q.toString()}`, true);
  };
  const nextStatus = () => go(n, { state: STATES[(STATES.indexOf(status) + 1) % STATES.length]! });

  const [toast, setToast] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);
  const stopPressed = () => {
    setToast(true);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(false), 2600);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  useEffect(() => {
    document.title = 'Naadi';
  }, []);

  const showStops = step !== 'start' && step !== 'handover';
  const statusText = status === 'listening' ? ui(lang, 'listening') : status === 'cantHear' ? line(lang, 'NO_VOICE') : ui(lang, 'voiceOff');

  const stepName: Record<Step, string> = {
    start: ui(lang, 'emergency'),
    shout: c2(lang, 'stepShout'),
    breathing: ui(lang, 'stepCheck'),
    hands: ui(lang, 'stepHands'),
    push: ui(lang, 'stepPush'),
    recovery: c2(lang, 'stepRecovery'),
    handover: ui(lang, 'stepHandover'),
  };
  const instruction: Record<Step, string> = {
    start: c2(lang, 'startHint'),
    shout: c2(lang, 'shout'),
    breathing: c2(lang, 'checkBreathing'),
    hands: c2(lang, 'hands'),
    push: ui(lang, 'push'),
    recovery: c2(lang, 'recovery'),
    handover: c2(lang, 'handover'),
  };

  return (
    <div className="c2" data-theme={theme} lang={lang} data-step={step}>
      <header className="c2-top">
        {step !== 'start' && (
          <button type="button" className={`c2-status c2-status-${status}`} onClick={nextStatus} aria-live="polite">
            <span className="c2-dot" aria-hidden />
            {statusText}
          </button>
        )}
      </header>

      {step === 'start' ? (
        <main className="c2-main c2-start">
          <Clip step={step} name={stepName.start} lang={lang} compact />
          <p className="c2-instruction">{instruction.start}</p>
          <button type="button" className="c2-start-btn" onClick={() => go(2)}>
            {c2(lang, 'start')}
          </button>
        </main>
      ) : (
        <main className="c2-main">
          <Clip step={step} name={stepName[step]} lang={lang}>
            {step === 'push' && <Elapsed />}
          </Clip>
          {step === 'push' ? <Count lang={lang} /> : null}
          {step === 'handover' ? (
            <div className="c2-summary">
              <p className="c2-instruction">{instruction.handover}</p>
              <div className="c2-summary-card">{c2(lang, 'handoverNote')}</div>
            </div>
          ) : (
            step !== 'push' && <p className="c2-instruction">{instruction[step]}</p>
          )}
          {step === 'push' && <p className="c2-instruction c2-instruction-push">{instruction.push}</p>}
        </main>
      )}

      {showStops && (
        <footer className="c2-stops">
          <button type="button" className="c2-stop c2-stop-a" onClick={stopPressed}>
            {c2(lang, 'stopBreathing')}
          </button>
          <button type="button" className="c2-stop c2-stop-b" onClick={stopPressed}>
            {c2(lang, 'stopAmbulance')}
          </button>
        </footer>
      )}

      {toast && (
        <div className="c2-toast" role="status">
          {c2(lang, 'toastPreview')}
        </div>
      )}

      {/* Preview-only driver: not part of the design. */}
      <button
        type="button"
        className="c2-next"
        onClick={() => go(n === STEPS.length ? 1 : n + 1)}
        aria-label={`${c2(lang, 'previewTag')}: ${c2(lang, 'next')}`}
      >
        {c2(lang, 'next')} ›
      </button>
    </div>
  );
}

function Clip({ step, name, lang, compact, children }: { step: Step; name: string; lang: Lang; compact?: boolean; children?: ReactNode }) {
  const src = CLIPS[step];
  return (
    <div className={`c2-clip${compact ? ' c2-clip-compact' : ''}`}>
      {src ? (
        <video src={src} muted loop playsInline autoPlay preload="auto" aria-label={name} />
      ) : (
        <div className="c2-clip-ph" role="img" aria-label={name}>
          <span className="c2-clip-name">{name}</span>
          <span className="c2-clip-sub">{c2(lang, 'clipSoon')}</span>
        </div>
      )}
      {children}
    </div>
  );
}

/** The count lights up in time, from its own clock. Visual only: no sound, no pulse. */
function Count({ lang }: { lang: Lang }) {
  const t0 = useRef(performance.now());
  const [s, setS] = useState(() => countAt(0));
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const next = countAt(performance.now() - t0.current);
      setS((prev) => (prev.beat === next.beat && prev.phase === next.phase ? prev : next));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="c2-count-wrap">
      <div className="c2-count" aria-hidden data-phase={s.phase}>
        {[1, 2, 3, 4].map((d) => (
          <span key={d} className={`c2-digit${s.beat === d ? ' on' : ''}`}>
            {d}
          </span>
        ))}
      </div>
      <p className="c2-rest" aria-live="off">
        {s.phase === 'rest' ? c2(lang, 'rest') : ' '}
      </p>
    </div>
  );
}

function Elapsed() {
  const t0 = useRef(performance.now());
  const [text, setText] = useState('0:00');
  useEffect(() => {
    const id = window.setInterval(() => setText(formatElapsed(performance.now() - t0.current)), 500);
    return () => window.clearInterval(id);
  }, []);
  return <span className="c2-elapsed num">{text}</span>;
}
