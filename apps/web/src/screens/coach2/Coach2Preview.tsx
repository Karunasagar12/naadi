import { useEffect, useRef, useState } from 'react';
import { isLang, type Lang } from '@naadi/core';
import { navigate, useLocation } from '../../lib/router';
import { savedLang } from '../../lib/prefs';
import { c2 } from '../../lib/coach2-labels';
import { countAt, formatElapsed, type CountState } from '../../lib/coach2-count';
import type { AgentStep } from '../../lib/agent-client';
import { Coach2View, type Status } from './Coach2View';

/**
 * /coach2?preview=1: scripted preview of the family screens. No AI, no network, no sound.
 * A tiny local driver steps through the screens (?step=1..7, or the corner "next").
 */
const STEPS: AgentStep[] = ['start', 'shout', 'breathing', 'hands', 'push', 'recovery', 'handover'];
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
      onStart={() => go(2)}
      onBreathing={stopPressed}
      onCrew={stopPressed}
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

