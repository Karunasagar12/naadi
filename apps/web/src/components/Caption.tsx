import { useEffect, useState } from 'react';
import { line as lineText } from '@naadi/core';
import type { Caption as CaptionT } from '../lib/runtime';

const WIDE = new Set(['ta', 'ml', 'kn', 'te']);

/** What Naadi is saying, in the family's script; words light up as they are spoken. */
export function Caption({ caption }: { caption: CaptionT | null }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!caption) return;
    let raf = 0;
    const tick = () => {
      setNow(performance.now());
      if (performance.now() < caption.startedAt + caption.durationMs + 100) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [caption]);
  if (!caption) return <div className="caption" aria-live="polite" />;
  const text = lineText(caption.lang, caption.line);
  const words = text.split(/(\s+)/);
  const real = words.filter((w) => w.trim()).length;
  const progress = Math.min(1, (now - caption.startedAt) / Math.max(1, caption.durationMs * 0.92));
  let lit = Math.ceil(progress * real);
  // Long lines (Tamil and Malayalam run longest) get a smaller size and a smaller dial, so they never run under the buttons.
  const weight = text.length * (WIDE.has(caption.lang) ? 1.2 : 1);
  const size = weight > 150 ? 'xlong' : weight > 100 ? 'long' : '';
  return (
    <div className={`caption ${size}`} aria-live="polite">
      <p lang={caption.lang}>
        {words.map((w, i) => {
          if (!w.trim()) return w;
          return lit-- > 0 ? <b key={i}>{w}</b> : <span key={i}>{w}</span>;
        })}
      </p>
    </div>
  );
}
