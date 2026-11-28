import { useEffect, useRef } from 'react';

interface Props {
  mode: 'beat' | 'listen' | 'calm' | 'ok';
  phase: () => number;
  /** 0..1 through the current 2-minute shift; the arc fills toward the switch prompt. */
  shift?: number | null;
  children?: React.ReactNode;
  label: string;
}

const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const R = 48;
const C = 2 * Math.PI * R;

/**
 * The beat target. The disc thumps on every click and a ring flies outward, read from the same
 * audio clock as the sound, so eyes and ears agree from across a room. The whole screen glows with it.
 */
export function Dial({ mode, phase, shift = null, children, label }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const ripple = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const glow = document.querySelector<HTMLElement>('.beat-glow');
    if (mode !== 'beat') {
      glow?.style.setProperty('--flash', '0');
      return;
    }
    let raf = 0;
    const frame = () => {
      const p = phase();
      const hit = Math.pow(1 - p, 4);
      const el = wrap.current;
      if (el) {
        el.style.setProperty('--glow', String(0.2 + 0.8 * hit));
        glow?.style.setProperty('--flash', String(0.25 + 0.75 * hit));
        if (!reduce) {
          el.style.setProperty('--core', String(1 + 0.06 * hit));
          const r = ripple.current;
          if (r) {
            r.style.transform = `scale(${1 + 0.55 * p})`;
            r.style.opacity = String(0.75 * (1 - p) ** 1.5);
          }
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      glow?.style.setProperty('--flash', '0');
    };
  }, [mode, phase]);

  return (
    <div ref={wrap} className={`dial ${mode}`} role="img" aria-label={label}>
      <svg className="arc" viewBox="0 0 100 100" aria-hidden="true">
        <circle className="track" cx="50" cy="50" r={R} />
        <circle className="ticks" cx="50" cy="50" r={R - 5} pathLength={100} />
        {shift != null && <circle className="fill" cx="50" cy="50" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - shift)} />}
      </svg>
      <div className="ripple" ref={mode === 'beat' ? ripple : undefined} />
      <div className="ripple" />
      <div className="ripple" />
      <div className="disc">{children}</div>
    </div>
  );
}

/** Naadi's voice: five bars that move while it talks and breathe while it listens. */
export function Voice({ state }: { state: 'speaking' | 'hearing' | 'still' }) {
  return (
    <div className={`voice ${state}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}
