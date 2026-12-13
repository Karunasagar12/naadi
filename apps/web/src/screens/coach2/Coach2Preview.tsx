import { useEffect, useRef, useState } from 'react';
import { isLang, type Lang } from '@naadi/core';
import { navigate, useLocation } from '../../lib/router';
import { savedLang } from '../../lib/prefs';
import { c2 } from '../../lib/coach2-labels';
import { countAt, formatElapsed, type CountState } from '../../lib/coach2-count';
import type { AgentStep } from '../../lib/agent-client';
import { isCalmLang } from '../../lib/coach2-live';
import { Coach2View, type Status } from './Coach2View';
import type { SummaryResult } from '../../lib/coach2-handover';
import { readCountAloud, writeCountAloud } from '../../lib/coach2-prefs';

/**
 * /coach2?preview=1: scripted preview of the family screens. No AI, no network, no sound.
 * A tiny local driver steps through the screens (?step=1..7, or the corner "next"); it exists only here, never in the live flow.
 */
const STEPS: AgentStep[] = ['start', 'shout', 'breathing', 'hands', 'push', 'recovery', 'handover'];
/** Scripted sample for the handover screen: what the real summary looks like. Preview only. */
const SAMPLE_SUMMARY: SummaryResult = {
  state: 'ready',
  summary: {
    crew: ['10:42 IST: Naadi started (practice).', '10:42: Not responding. Not breathing normally.', '10:43: CPR guidance started by the family, 110 per minute.', 'CPR guidance ran 6:20.', '10:49: Ambulance crew arrived.'],
    family: null,
  },
};
const STATES = ['listening', 'cantHear', 'soundOff'] as const;

export default function Coach2Preview() {
  const p = useLocation().searchParams;
  const langParam = p.get('lang');
  const lang: Lang = isLang(langParam) ? langParam : (savedLang() ?? 'en');
  const theme = p.get('theme') === 'light' || p.get('theme') === 'dark' ? p.get('theme')! : 'auto';
  const sp = p.get('state');
  const status: Status = (STATES as readonly string[]).includes(sp ?? '') ? (sp as Status) : 'listening';
  const num = Number(p.get('step'));
  const n = Number.isInteger(num) && num >= 1 && num <= STEPS.length ? num : 1;
  const step = STEPS[n - 1]!;

  const go = (to: number, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams(p);
    q.set('step', String(to));
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    navigate(`/coach2?${q.toString()}`, true);
  };

  const [aloud, setAloud] = useState(readCountAloud);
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

  const t0 = useRef(performance.now());
  const [count, setCount] = useState<CountState>(() => countAt(0));
  const [elapsed, setElapsed] = useState('0:00');
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const ms = performance.now() - t0.current;
      setCount((prev) => {
        const next = countAt(ms);
        return prev.beat === next.beat && prev.phase === next.phase ? prev : next;
      });
      setElapsed(formatElapsed(ms));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <Coach2View
      lang={lang}
      theme={theme}
      step={step}
      status={status}
      onStatus={() => go(n, { state: STATES[(STATES.indexOf(status as (typeof STATES)[number]) + 1) % STATES.length]! })}
      elapsed={elapsed}
      count={count}
      countAloud={{ on: aloud, onChange: (v) => { setAloud(v); writeCountAloud(v); } }}
      summary={SAMPLE_SUMMARY}
      reportUrl={`${window.location.origin}/r/preview`}
      onStart={() => go(2)}
      onBreathing={stopPressed}
      onCrew={stopPressed}
      onAnswer={() => go(n === STEPS.length ? 1 : n + 1)}
      calm={isCalmLang(lang)}
      onPrimary={() => go(n === STEPS.length ? 1 : n + 1)}
      toast={toast ? c2(lang, 'toastPreview') : null}
      driver={
        <button type="button" className="c2-next" onClick={() => go(n === STEPS.length ? 1 : n + 1)} aria-label={`${c2(lang, 'previewTag')}: ${c2(lang, 'next')}`}>
          {c2(lang, 'next')} ›
        </button>
      }
    />
  );
}

