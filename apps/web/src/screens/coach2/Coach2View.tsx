import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ui, type Lang } from '@naadi/core';
import { c2, c2live } from '../../lib/coach2-labels';
import { actionsFor } from '../../lib/coach2-live';
import type { AgentStep } from '../../lib/agent-client';
import type { CountState } from '../../lib/coach2-count';
import type { SummaryResult } from '../../lib/coach2-handover';
import { QrCode } from '../../components/QrCode';
import { CLIP_VIDEO_ATTRS, STEP_CLIPS, type StepClip } from './clips';
import './coach2.css';

/**
 * The family screens, direction B: the step video fills the top, a warm sheet below holds everything the
 * person reads or taps. Presentational only: /coach2?preview=1 and the live coach both render it.
 */

export type Status = 'listening' | 'cantHear' | 'soundOff' | 'quiet' | 'lost';

export interface ViewProps {
  lang: Lang;
  theme: string;
  step: AgentStep;
  status: Status;
  onStatus?: () => void;
  /** Small elapsed-time tag over the video (push step). */
  elapsed?: string | null;
  count: CountState | null;
  /** The "Count aloud" switch on the push screen. Absent when the language has no spoken count. */
  countAloud?: { on: boolean; onChange: (on: boolean) => void } | null;
  /** The language has no recorded count: say that the count is on screen only (never English numbers). */
  countNote?: boolean;
  /** The handover screen: the real summary, 'loading' until it arrives. */
  summary?: SummaryResult | 'loading' | null;
  reportUrl?: string | null;
  connecting?: boolean;
  onStart: () => void;
  onBreathing: () => void;
  onCrew: () => void;
  /** The two answer buttons on a question screen (calm flow). */
  onAnswer?: (action: 'yes' | 'no') => void;
  /** The calm screens (English and Hindi Live): video only while pushing, answer buttons on questions, stop buttons and timer only when pushing starts. */
  calm?: boolean;
  onPrimary: (action: string) => void;
  toast?: string | null;
  leashHref?: string | null;
  soundBlocked?: { onTap: () => void } | null;
  /** Preview-only corner control. */
  driver?: ReactNode;
}

export function Coach2View(p: ViewProps) {
  const { lang, step } = p;
  const calm = p.calm === true;
  const a = actionsFor(step, calm);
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
  const clip = STEP_CLIPS[step];
  // The calm screens show a video only on the push step: before that, one large line of text on the warm background.
  const showVideo = clip && (!calm || step === 'push');

  return (
    <div className="c2" data-theme={p.theme} lang={lang} data-step={step} data-calm={calm ? 'true' : undefined} data-video={showVideo ? 'true' : 'false'}>
      <div className="c2-video">
        {showVideo && clip ? <StepMedia clip={clip} label={name[step]} /> : null}
        <div className="c2-top">
          {step !== 'start' && p.status !== 'quiet' ? (
            <button type="button" className={`c2-status c2-status-${p.status}`} onClick={p.onStatus} aria-live="polite">
              <span className="c2-dot" aria-hidden />
              {statusText}
            </button>
          ) : (
            <span />
          )}
          {step === 'push' && p.elapsed && !calm ? <span className="c2-elapsed num">{p.elapsed}</span> : null}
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
        {step === 'push' && p.countNote && <p className="c2-count-note">{c2(lang, 'countOnScreen')}</p>}
        {step === 'push' && calm && (p.countAloud || p.elapsed) && (
          <div className="c2-secondary">
            {p.elapsed && <span className="c2-elapsed-row num">{p.elapsed}</span>}
            {p.countAloud && <AloudSwitch aloud={p.countAloud} lang={lang} />}
          </div>
        )}
        {step === 'push' && !calm && p.countAloud && (
          <button type="button" role="switch" aria-checked={p.countAloud.on} className="c2-aloud" onClick={() => p.countAloud!.onChange(!p.countAloud!.on)}>
            <span className="c2-aloud-track" aria-hidden>
              <span className="c2-aloud-knob" />
            </span>
            {c2(lang, 'countAloud')}
          </button>
        )}
        {step === 'handover' && <Summary lang={lang} summary={p.summary ?? 'loading'} elapsed={p.elapsed ?? null} reportUrl={p.reportUrl ?? null} />}
        {step === 'handover' && (
          <p className="c2-clip-credits">
            Clip credits:{' '}
            <a href="https://commons.wikimedia.org/wiki/File:Save_a_Life_Cymru_-_Training_video.webm" target="_blank" rel="noreferrer">
              Save a Life Cymru training video © Welsh Government, CC BY 3.0
            </a>
            . Full cut list in docs/designs/coach2/CLIPS.md.
          </p>
        )}

        {step === 'start' && (
          <button type="button" className="c2-start-btn" onClick={p.onStart} disabled={p.connecting}>
            {p.connecting ? c2live(lang, 'connecting') : c2(lang, 'start')}
          </button>
        )}

        {a.answers && (
          <div className="c2-answers">
            <button type="button" className="c2-answer c2-answer-yes" onClick={() => p.onAnswer?.('yes')}>
              {c2live(lang, a.answers.yes.label)}
            </button>
            <button type="button" className="c2-answer c2-answer-no" onClick={() => p.onAnswer?.('no')}>
              {c2live(lang, a.answers.no.label)}
            </button>
          </div>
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

function AloudSwitch({ aloud, lang }: { aloud: { on: boolean; onChange: (on: boolean) => void }; lang: Lang }) {
  return (
    <button type="button" role="switch" aria-checked={aloud.on} className="c2-aloud" onClick={() => aloud.onChange(!aloud.on)}>
      <span className="c2-aloud-track" aria-hidden>
        <span className="c2-aloud-knob" />
      </span>
      {c2(lang, 'countAloud')}
    </button>
  );
}

/** Muted looping step clip with poster; falls back to the poster still if the video errors. */
function StepMedia({ clip, label }: { clip: StepClip; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [clip.src]);
  useEffect(() => {
    const el = ref.current;
    if (!el || clip.playbackRate == null) return;
    el.playbackRate = clip.playbackRate;
  }, [clip.src, clip.playbackRate]);
  if (failed) return <img src={clip.poster} alt={label} />;
  return (
    <video
      ref={ref}
      src={clip.src}
      poster={clip.poster}
      {...CLIP_VIDEO_ATTRS}
      aria-label={label}
      onError={() => setFailed(true)}
      onLoadedMetadata={(e) => {
        if (clip.playbackRate != null) e.currentTarget.playbackRate = clip.playbackRate;
      }}
    />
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


/** The crew's summary in English, the family's language under it where Naadi has the words, and the report QR and link. */
function Summary({ lang, summary, elapsed, reportUrl }: { lang: Lang; summary: SummaryResult | 'loading'; elapsed: string | null; reportUrl: string | null }) {
  const ready = summary !== 'loading' && summary.state === 'ready' ? summary.summary : null;
  return (
    <div className="c2-summary-card">
      {ready ? (
        <>
          <ul className="c2-summary-lines" lang="en">
            {ready.crew.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          {ready.family && (
            <ul className="c2-summary-lines c2-summary-family" lang={ready.family.lang}>
              {ready.family.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </>
      ) : summary === 'loading' ? (
        elapsed && <p className="c2-summary-time num">{c2(lang, 'cprTime')}: {elapsed}</p>
      ) : (
        <>
          {elapsed && <p className="c2-summary-time num">{c2(lang, 'cprTime')}: {elapsed}</p>}
          <p className="c2-summary-plain">{c2(lang, 'summaryUnavailable')}</p>
        </>
      )}
      {reportUrl && (
        <div className="c2-report">
          <QrCode text={reportUrl} label={c2(lang, 'reportLink')} />
          <a href={reportUrl} target="_blank" rel="noreferrer">
            {c2(lang, 'reportLink')}
          </a>
        </div>
      )}
    </div>
  );
}
