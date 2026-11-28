import { useEffect, useRef } from 'react';

const BEAT_MS = 60000 / 110;
const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** One heartbeat as a monitor draws it. p runs 0 → 1 between beats; the spike sits on p = 0, the click. */
function ecg(p: number): number {
  const bump = (c: number, w: number, h: number) => h * Math.exp(-((p - c) ** 2) / (2 * w * w));
  const q = p > 0.5 ? p - 1 : p; // centre the QRS on the beat itself
  const g = (c: number, sd: number) => Math.exp(-((q - c) ** 2) / (2 * sd * sd));
  // Widths in beat fractions (one beat is 545 ms): R about 20 ms wide, so it never falls between samples.
  const qrs = -0.14 * g(-0.045, 0.012) + 1 * g(0, 0.017) - 0.3 * g(0.045, 0.013);
  return qrs + bump(0.26, 0.045, 0.2) + bump(0.86, 0.03, 0.09);
}

interface Props {
  /** Beat phase from the audio clock (0 = the click). Leave out to run on its own 110/min clock. */
  phase?: (() => number) | null;
  /** Flat line with a slow drift, for screens where nobody is pushing yet. */
  idle?: boolean;
  color?: string;
  /** Pixels per second the trace moves left. */
  speed?: number;
  className?: string;
}

/** A live ECG-style trace. On the coach it is drawn from the same clock as the click you hear. */
export function PulseLine({ phase, idle = false, color = '#ff5b30', speed = 150, className = '' }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const idleRef = useRef(idle);
  idleRef.current = idle;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let samples: number[] = [];
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = Math.max(1, Math.round(cv.clientWidth));
      h = Math.max(1, Math.round(cv.clientHeight));
      cv.width = w * dpr;
      cv.height = h * dpr;
      const head = Math.round(w * 0.86);
      if (samples.length !== head) samples = Array.from({ length: head }, (_, i) => samples[i - (head - samples.length)] ?? 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    let raf = 0;
    let last = performance.now();
    let carry = 0;
    const start = performance.now();
    const frame = (now: number) => {
      // Keep the trace true to the clock even after a slow or skipped frame: back-fill every sample that time covered.
      const dt = now - last;
      last = now;
      carry += (dt / 1000) * speed;
      const n = Math.min(Math.floor(carry), w + 1);
      carry -= Math.floor(carry);
      const pNow = phaseRef.current ? phaseRef.current() : ((now - start) % BEAT_MS) / BEAT_MS;
      for (let i = n - 1; i >= 0; i--) {
        // Back-fill the samples this frame skipped, stepping the phase back by their time.
        let p = pNow - ((i / speed) * 1000) / BEAT_MS;
        p = ((p % 1) + 1) % 1;
        samples.push(idleRef.current ? 0.03 * Math.sin((now - (i / speed) * 1000) / 700) : ecg(p));
      }
      if (samples.length > w) samples.splice(0, samples.length - Math.round(w * 0.86));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const mid = h * 0.62;
      const amp = h * 0.52;
      const fade = ctx.createLinearGradient(0, 0, w, 0);
      fade.addColorStop(0, 'rgba(0,0,0,0)');
      fade.addColorStop(0.35, color);
      fade.addColorStop(1, color);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = fade;
      ctx.lineWidth = 2.4;
      ctx.shadowColor = color;
      ctx.shadowBlur = idleRef.current ? 0 : 10;
      ctx.beginPath();
      for (let x = 0; x < samples.length; x++) {
        const y = mid - samples[x]! * amp;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      const hx = samples.length - 1;
      const hy = mid - (samples[hx] ?? 0) * amp;
      ctx.shadowBlur = 16;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
      ctx.fill();
      if (!reduce) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [color, speed]);

  return <canvas ref={ref} className={`pulse-line ${className}`} aria-hidden="true" />;
}
