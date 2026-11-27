import { useEffect, useRef } from 'react';

interface Props {
  mode: 'beat' | 'listen' | 'calm' | 'ok';
  phase: () => number;
  children?: React.ReactNode;
  label: string;
}

const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The visual metronome. In CPR the core swells on every beat and a ring flies outward,
 * read from the same audio clock as the click, so eyes and ears agree from across a room.
 */
export function Orb({ mode, phase, children, label }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode !== 'beat') return;
    let raf = 0;
    const frame = () => {
      const p = phase();
      const hit = Math.pow(1 - p, 3);
      const el = wrap.current;
      if (el) {
        if (reduce) {
          el.style.setProperty('--glow', String(0.25 + 0.6 * hit));
        } else {
          el.style.setProperty('--core', String(1 + 0.07 * hit));
          el.style.setProperty('--glow', String(0.25 + 0.55 * hit));
          const r = ring.current;
          if (r) {
            r.style.transform = `scale(${0.62 + 0.42 * p})`;
            r.style.opacity = String(0.7 * (1 - p));
          }
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [mode, phase]);

  return (
    <div ref={wrap} className={`orb-wrap ${mode === 'listen' ? 'listening' : ''}`} role="img" aria-label={label}>
      <div className="ring" ref={mode === 'beat' ? ring : undefined} />
      <div className="ring" />
      <div className="ring" />
      <div className="halo" style={{ opacity: mode === 'beat' ? undefined : mode === 'ok' ? 0.25 : 0.12 }} />
      <div className={`orb ${mode === 'calm' || mode === 'listen' ? 'calm' : mode === 'ok' ? 'ok' : ''}`}>{children}</div>
    </div>
  );
}
