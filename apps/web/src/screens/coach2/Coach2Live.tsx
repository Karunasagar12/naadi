import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '@naadi/core';
import { navigate } from '../../lib/router';
import { connectAgent, fetchSseStream, type AgentConnection, type AgentStreamEvent } from '../../lib/agent-client';
import { ClipPlayer, canSpeakCount, countVolume, countWordsDue, speakCountWord, speakText } from '../../lib/coach2-audio';
import { AudioResume } from '../../lib/audio-resume';
import { countAt, formatElapsed, type CountState } from '../../lib/coach2-count';
import { createPracticeIncident, fallbackPath, initialView, reduceView, type LiveView } from '../../lib/coach2-live';
import { Coach2View, type Status } from './Coach2View';

/**
 * The live coach: connects to the server's agent session and shows what the server says. Every decision
 * (including stopping CPR) is the server's, through the agent gate. This component only shows state,
 * plays sound and forwards button presses. Anyone left without a working connection goes to today's coach.
 */

const NET_TIMEOUT_MS = 8000;
function timedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const ctl = new AbortController();
  const t = window.setTimeout(() => ctl.abort(), NET_TIMEOUT_MS);
  return fetch(input, { ...init, signal: init.signal ?? ctl.signal }).finally(() => clearTimeout(t));
}

export default function Coach2Live({ lang, theme }: { lang: Lang; theme: string }) {
  const [view, setView] = useState<LiveView>(initialView);
  const [connecting, setConnecting] = useState(false);
  const [leashToken, setLeashToken] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const connRef = useRef<AgentConnection | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const resume = useMemo(() => new AudioResume(), []);
  const liveAudible = useRef(false);
  const clipRef = useRef<ClipPlayer | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    document.title = 'Naadi';
    return resume.subscribe(setBlocked);
  }, [resume]);
  useEffect(() => () => connRef.current?.close(), []);

  const toFallback = useCallback(() => {
    connRef.current?.close();
    navigate(fallbackPath(lang), true);
  }, [lang]);

  const onEvent = useCallback(
    (ev: AgentStreamEvent) => {
      setView((v) => reduceView(v, ev, performance.now()));
      if (ev.event === 'play') void clipRef.current?.play(ev.data);
      // The session ended before the handover: nobody is left with a dead screen.
      if (ev.event === 'ended' && viewRef.current.step !== 'handover') toFallback();
    },
    [toFallback],
  );

  const start = () => {
    if (connecting) return;
    setConnecting(true);
    const audioEl = audioRef.current!;
    // Everything that needs the tap's permission starts now, before any await.
    const mic: Promise<MediaStream> = navigator.mediaDevices?.getUserMedia ? navigator.mediaDevices.getUserMedia({ audio: true }) : Promise.reject(new Error('no mic'));
    mic.catch(() => undefined);
    try {
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    } catch {
      /* no speech: the visual count still works */
    }
    clipRef.current = new ClipPlayer({
      fetch: (u) => timedFetch(u),
      createAudio: (u) => new Audio(u),
      objectUrl: { create: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) },
      speak: speakText,
      muteLive: (m) => {
        audioEl.muted = m;
      },
      onClipEnded: (l) => connRef.current?.clipEnded(l),
      onPlayed: (id) => connRef.current?.played(id),
    });
    void (async () => {
      try {
        const inc = await createPracticeIncident(timedFetch, lang);
        const conn = await connectAgent({
          incidentId: inc.id,
          token: inc.token,
          lang,
          onEvent,
          audioEl,
          getUserMedia: () => mic,
          RTCPeerConnection,
          fetch: timedFetch,
          EventSource: (url, init, on) => fetchSseStream(url, init, on),
          onAudioBlocked: () => resume.markBlocked(),
        });
        connRef.current = conn;
        setLeashToken(inc.leashToken);
        setConnecting(false);
      } catch {
        void mic.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
        navigate(fallbackPath(lang), true);
      }
    })();
  };

  // One clock for the count: the tiles and the spoken words come from the same loop.
  const [count, setCount] = useState<CountState | null>(null);
  const [elapsed, setElapsed] = useState('0:00');
  useEffect(() => {
    if (!view.counting) {
      setCount(null);
      return;
    }
    const t0 = performance.now();
    let prev = -1;
    let raf = 0;
    const speak = lang === 'en' || lang === 'hi';
    const tick = () => {
      const ms = performance.now() - t0;
      const next = countAt(ms);
      setCount((c) => (c && c.beat === next.beat && c.phase === next.phase ? c : next));
      if (speak && canSpeakCount(lang)) {
        const vol = countVolume({ clip: clipRef.current?.playing ?? false, live: liveAudible.current });
        for (const w of countWordsDue(prev, ms, true)) speakCountWord(lang as 'en' | 'hi', w.beat, vol);
      }
      prev = ms;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    };
  }, [view.counting, lang]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const v = viewRef.current;
      setElapsed(formatElapsed(v.cprMs + (v.counting ? performance.now() - v.cprAt : 0)));
    }, 500);
    return () => clearInterval(id);
  }, []);

  // Is the Live voice audible right now? Used only to lower the count to 40%.
  useEffect(() => {
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let hold = 0;
    const buf = new Uint8Array(256);
    const id = window.setInterval(() => {
      const el = audioRef.current;
      try {
        if (!analyser && el?.srcObject) {
          ctx = new AudioContext();
          analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          ctx.createMediaStreamSource(el.srcObject as MediaStream).connect(analyser);
        }
        if (analyser && el && !el.muted) {
          analyser.getByteTimeDomainData(buf);
          let peak = 0;
          for (const b of buf) peak = Math.max(peak, Math.abs(b - 128));
          if (peak > 6) hold = Date.now() + 500;
        }
      } catch {
        /* no analyser: the count simply stays at full volume */
      }
      liveAudible.current = Date.now() < hold;
    }, 120);
    return () => {
      clearInterval(id);
      void ctx?.close();
    };
  }, []);

  const status: Status = view.listening === 'on' ? 'listening' : view.listening === 'off' ? 'cantHear' : 'quiet';

  return (
    <>
      <audio ref={audioRef} autoPlay playsInline hidden />
      <Coach2View
        lang={lang}
        theme={theme}
        step={view.step}
        status={status}
        elapsed={elapsed}
        count={count}
        connecting={connecting}
        onStart={start}
        onBreathing={() => connRef.current?.button('breathing')}
        onCrew={() => connRef.current?.button('crew')}
        onPrimary={(a) => connRef.current?.button(a as 'ready' | 'not_breathing' | 'resume')}
        leashHref={leashToken ? `/leash/${leashToken}` : null}
        soundBlocked={blocked ? { onTap: () => void resume.tap(audioRef.current!) } : null}
      />
    </>
  );
}
