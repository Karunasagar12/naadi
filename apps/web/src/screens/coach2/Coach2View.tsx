import type { ReactNode } from 'react';
import { ui, type Lang } from '@naadi/core';
import { c2, c2live } from '../../lib/coach2-labels';
import { actionsFor } from '../../lib/coach2-live';
import type { AgentStep } from '../../lib/agent-client';
import type { CountState } from '../../lib/coach2-count';
import './coach2.css';

/**
 * The family screens, direction B: the step video fills the top, a warm sheet below holds everything the
 * person reads or taps. Presentational only: /coach2?preview=1 and the live coach both render it.
 */

export type Status = 'listening' | 'cantHear' | 'soundOff' | 'quiet' | 'lost';

/** Filled in when real clips exist. The push step shows a still frame from a free Pexels clip until then. */
const CLIPS: Partial<Record<AgentStep, string>> = { push: '/coach2/placeholder-push.jpg' };

export interface ViewProps {
  lang: Lang;
  theme: string;
  step: AgentStep;
  status: Status;
  onStatus?: () => void;
  /** Small elapsed-time tag over the video (push step). */
  elapsed?: string | null;
  count: CountState | null;
  connecting?: boolean;
  onStart: () => void;
  onBreathing: () => void;
  onCrew: () => void;
  onPrimary: (action: string) => void;
  toast?: string | null;
  leashHref?: string | null;
  soundBlocked?: { onTap: () => void } | null;
  /** Preview-only corner control. */
  driver?: ReactNode;
}

export function Coach2View(p: ViewProps) {
  const { lang, step } = p;
  const a = actionsFor(step);
  const name: Record<AgentStep, string> = {
    start: ui(lang, 'emergency'),
    shout: c2(lang, 'stepShout'),
    breathing: ui(lang, 'stepCheck'),
    hands: ui(lang, 'stepHands'),
    push: ui(lang, 'stepPush'),
    recovery: c2(lang, 'stepRecovery'),
    handover: ui(lang, 'stepHandover'),
  };
  const instruction: Record<AgentStep, string> = {
    start: c2(lang, 'startHint'),
    shout: c2(lang, 'shout'),
    breathing: c2(lang, 'checkBreathing'),
    hands: c2(lang, 'hands'),
    push: ui(lang, 'push'),
    recovery: c2(lang, 'recovery'),
    handover: c2(lang, 'handover'),
  };
  const statusText = p.status === 'listening' ? ui(lang, 'listening') : p.status === 'cantHear' ? c2live(lang, 'cantHearButtons') : p.status === 'lost' ? c2live(lang, 'connectionLost') : ui(lang, 'voiceOff');
  const clip = CLIPS[step];

  return (
    <div className="c2" data-theme={p.theme} lang={lang} data-step={step}>
      <div className="c2-video">
        {clip ? <img src={clip} alt={name[step]} /> : (
          <div className="c2-clip-ph" role="img" aria-label={name[step]}>
            <span className="c2-clip-name">{name[step]}</span>
            <span className="c2-clip-sub">{c2(lang, 'clipSoon')}</span>
          </div>
        )}
        <div className="c2-top">
          {step !== 'start' && p.status !== 'quiet' ? (
            <button type="button" className={`c2-status c2-status-${p.status}`} onClick={p.onStatus} aria-live="polite">
              <span className="c2-dot" aria-hidden />
              {statusText}
            </button>
          ) : (
            <span />
          )}
          {step === 'push' && p.elapsed ? <span className="c2-elapsed num">{p.elapsed}</span> : null}
        </div>
        {p.driver}
      </div>

      <section className="c2-sheet" aria-label={name[step]}>
        {p.soundBlocked && (
          <button type="button" className="c2-sound" onClick={p.soundBlocked.onTap}>
            {c2live(lang, 'tapForSound')}
          </button>
        )}
        <p className={`c2-instruction${step === 'push' ? ' c2-instruction-push' : ''}`}>{instruction[step]}</p>

        {step === 'push' && p.count && <Count count={p.count} lang={lang} />}
        {step === 'handover' && <div className="c2-summary-card">{c2(lang, 'handoverNote')}</div>}

        {step === 'start' && (
          <button type="button" className="c2-start-btn" onClick={p.onStart} disabled={p.connecting}>
            {p.connecting ? c2live(lang, 'connecting') : c2(lang, 'start')}
          </button>
        )}

        {a.primary && (
          <button type="button" className="c2-primary" onClick={() => p.onPrimary(a.primary!.action)}>
            {c2live(lang, a.primary.label)}
          </button>
        )}
        {step === 'handover' && p.leashHref && (
          <a className="c2-leash" href={p.leashHref} target="_blank" rel="noreferrer">
            {c2live(lang, 'leash')}
          </a>
        )}

        {a.stops && (
          <div className="c2-stops">
            <button type="button" className="c2-stop c2-stop-a" onClick={p.onBreathing}>
              {c2(lang, 'stopBreathing')}
            </button>
            <button type="button" className="c2-stop c2-stop-b" onClick={p.onCrew}>
              {c2(lang, 'stopAmbulance')}
            </button>
          </div>
        )}
      </section>

      {p.toast && (
        <div className="c2-toast" role="status">
          {p.toast}
        </div>
      )}
    </div>
  );
}

/** The 1 2 3 4 tiles light up with the spoken count. No pulse, no tick. */
function Count({ count, lang }: { count: CountState; lang: Lang }) {
  return (
    <div className="c2-count-wrap">
      <div className="c2-count" aria-hidden data-phase={count.phase}>
        {[1, 2, 3, 4].map((d) => (
          <span key={d} className={`c2-digit${count.beat === d ? ' on' : ''}`}>
            {d}
          </span>
        ))}
      </div>
      <p className="c2-rest" aria-live="off">
        {count.phase === 'rest' ? c2(lang, 'rest') : ' '}
      </p>
    </div>
  );
}

