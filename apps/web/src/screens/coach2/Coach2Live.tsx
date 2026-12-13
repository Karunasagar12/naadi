import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BPM, type Lang } from '@naadi/core';
import { navigate } from '../../lib/router';
import { connectAgent, fetchSseStream, type AgentConnection, type ClientEvent } from '../../lib/agent-client';
import { connectTextAgent, sttListener } from '../../lib/coach2-text';
import { CallerDuck, ClipDuckCap, VoiceEndDetector, cancelAllSpeech, countVolume, type ClipPlayer } from '../../lib/coach2-audio';
import { browserCountSpeaker, createClipWiring } from '../../lib/coach2-wiring';
import type { VoiceMuter } from '../../lib/voice-mute';
import { WakeLockKeeper } from '../../lib/wake-lock';
import { AudioResume } from '../../lib/coach2-audio-resume';
import { countAt, formatElapsed, type CountState } from '../../lib/coach2-count';
import { CountClipScheduler, CountDriver, isClipLang, loadCountClips, type CountCtx } from '../../lib/coach2-count-clips';
import { COUNT_ALOUD_DEFAULT, clearSavedCountAloud } from '../../lib/coach2-prefs';
import { loadHandoverSummary, type SummaryResult } from '../../lib/coach2-handover';
import { isCalmLang, CONNECT_MAX_WAIT_MS, CONNECT_TIMEOUT_MS, carryOnStartsCount, countClock, degradedButton, endedAction, fallbackPath, chipStatus, incidentForStart, initialView, isTextLang, Outbox, playInOrder, pressPlan, reduceView, runStart, startPolicy, startedView, whenIdle, type JoinLink, type LiveView } from '../../lib/coach2-live';
import { MicMonitor, type MicState } from '../../lib/coach2-mic';
import { applies, initialMachine, reduceStart, type StartEffect, type StartEvent, type StartMachine } from '../../lib/coach2-mode';
import { Coach2View, type Status } from './Coach2View';

/**
 * The live coach: connects to the server's agent session and shows what the server says. Every decision
 * (including stopping CPR) is the server's, through the agent gate. This component only shows state,
 * plays sound and forwards button presses. Anyone left without a working connection goes to today's coach.
 */

/** The counting clock starts this far in the future, so the first "one" can be handed to the audio clock ahead of time. */
const COUNT_LEAD_MS = 150;
const NET_TIMEOUT_MS = 8000;
function timedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const ctl = new AbortController();
  const t = window.setTimeout(() => ctl.abort(), NET_TIMEOUT_MS);
  return fetch(input, { ...init, signal: init.signal ?? ctl.signal }).finally(() => clearTimeout(t));
}

export default function Coach2Live({ lang, theme, join = null }: { lang: Lang; theme: string; join?: JoinLink | null }) {
  const [view, setView] = useState<LiveView>(initialView);
  const [connecting, setConnecting] = useState(false);
  const [leashToken, setLeashToken] = useState<string | null>(null);
  /** The microphone is not delivering sound (permission denied, track muted or ended, digital silence): the chip says so and the buttons are the way. */
  const [micBad, setMicBad] = useState(false);
  const micReport = useRef<((s: MicState) => void) | null>(null);
  const [blocked, setBlocked] = useState(false);
  const connRef = useRef<AgentConnection | null>(null);
  const voiceEnd = useRef(new VoiceEndDetector());
  const statsLevel = useRef(0);
  const outbox = useRef(new Outbox());
  const muterRef = useRef<VoiceMuter | null>(null);
  const disposed = useRef(false);
  const wake = useMemo(() => new WakeLockKeeper(), []);
  const audioRef = useRef<HTMLAudioElement>(null);
  const resume = useMemo(() => new AudioResume(), []);
  const liveAudible = useRef(false);
  const clipRef = useRef<ClipPlayer | null>(null);
  /** The calm opening clip started at the Start tap: the first clip the server sends waits for it to end instead of cutting it off. */
  const openingClip = useRef(false);
  /** The start machine for English and Hindi on a plain /coach2 (coach2-mode.ts): one mode, one owner of state. */
  const machine = useRef<StartMachine>(initialMachine());
  /** The connection that has arrived (connectAgent resolved) and the incident it belongs to, until the machine goes live or ends it. */
  const pending = useRef<{ conn: AgentConnection; inc: { id: string; token: string; leashToken: string } } | null>(null);
  /** Events from the current attempt that arrived before it was live: applied, in order, the moment it is. */
  const buffered = useRef<ClientEvent[]>([]);
  const liveLimit = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [countAloud, setCountAloud] = useState(COUNT_ALOUD_DEFAULT);
  const aloudRef = useRef(countAloud);
  aloudRef.current = countAloud;
  // Made inside the Start tap (the only moment a browser lets sound begin); the clips decode while the steps run.
  const countAudio = useRef<{ ctx: AudioContext; clips: ReturnType<typeof loadCountClips> } | null>(null);
  const textCtxRef = useRef<AudioContext | null>(null);
  const [summary, setSummary] = useState<SummaryResult | 'loading'>('loading');

  useEffect(() => {
    clearSavedCountAloud();
    document.title = 'Naadi';
    return resume.subscribe(setBlocked);
  }, [resume]);
  // Back from a screen lock or a call banner: ask the count's audio context to run again.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'hidden') void resume.resumeContexts();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
    };
  }, [resume]);
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      connRef.current?.close();
      pending.current?.conn.close();
      muterRef.current?.dispose();
      void countAudio.current?.ctx.close().catch(() => undefined);
      void textCtxRef.current?.close().catch(() => undefined);
      void wake.stop();
    };
  }, [wake]);

  const toFallback = useCallback(() => {
    connRef.current?.close();
    navigate(fallbackPath(lang), true);
  }, [lang]);

  const onEvent = useCallback(
    (ev: ClientEvent) => {
      setView((v) => reduceView(v, ev, performance.now()));
      if (ev.event === 'play') {
        if (openingClip.current) {
          openingClip.current = false;
          void whenIdle(clipRef.current, () => disposed.current).then(() => clipRef.current?.play(ev.data));
        } else void clipRef.current?.play(ev.data);
      }
      // The session ended. Before compressions started: today's coach. Once they have, nobody is sent back to
      // the beginning mid-CPR: this screen stays, with the local count and the buttons.
      if (ev.event === 'ended' && endedAction(viewRef.current) === 'fallback') toFallback();
    },
    [toFallback],
  );

  const dispatchStart = (ev: StartEvent) => {
    const r = reduceStart(machine.current, ev);
    machine.current = r.state;
    for (const e of r.effects) runStartEffect(e);
  };

  const endPending = () => {
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    p.conn.close();
    void timedFetch(`/api/agent/${encodeURIComponent(p.inc.id)}/end`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': p.inc.token }, body: '{}' }).catch(() => undefined);
  };

  const runStartEffect = (e: StartEffect) => {
    switch (e) {
      case 'goLive': {
        const p = pending.current;
        if (!p) return;
        setConnecting(false);
        connRef.current = p.conn;
        outbox.current.attach(p.conn);
        setLeashToken(p.inc.leashToken || null);
        const held = buffered.current;
        buffered.current = [];
        for (const ev of held) onEvent(ev);
        return;
      }
      case 'goLocal': {
        // Live was too slow, failed, was blocked or went down: the recorded first instruction plays and the count and buttons carry on
        // here. Local is final: nothing from Live is applied from now on.
        buffered.current = [];
        setConnecting(false);
        const clips = clipRef.current;
        if (clips && carryOnStartsCount(viewRef.current, false, false)) {
          setView((v) => startedView(v, performance.now()));
          void playInOrder(clips, lang, ['START'], { stopped: () => disposed.current }); // the calm line already played at the tap
        }
        setView((v) => ({ ...v, ended: true, localStart: false }));
        return;
      }
      case 'closeAndEnd': {
        // After a stop press the press is still delivered if a session exists: give the outbox the connection for a moment first.
        const p = pending.current;
        if (p && machine.current.mode === 'ended' && outbox.current.queued() > 0) {
          outbox.current.attach(p.conn);
          window.setTimeout(endPending, 1500);
        } else endPending();
        return;
      }
    }
  };

  /** Watches the microphone track given to Live. Changes go to the chip at once and to the server (so its log says which it was). */
  const watchMic = (mic: Promise<MediaStream>) => {
    const monitor = new MicMonitor((st) => {
      setMicBad(st !== 'ok');
      micReport.current?.(st);
    });
    mic.then(
      (stream) => {
        const track = stream.getAudioTracks()[0];
        if (!track) return monitor.setEnded();
        if (track.muted) monitor.setMuted(true);
        track.addEventListener('mute', () => monitor.setMuted(true));
        track.addEventListener('unmute', () => monitor.setMuted(false));
        track.addEventListener('ended', () => monitor.setEnded());
        try {
          const ctx = new AudioContext();
          const an = ctx.createAnalyser();
          an.fftSize = 1024;
          ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
          const buf = new Float32Array(an.fftSize);
          const iv = window.setInterval(() => {
            if (disposed.current) {
              clearInterval(iv);
              void ctx.close().catch(() => undefined);
              return;
            }
            an.getFloatTimeDomainData(buf);
            let mx = 0;
            for (const v of buf) mx = Math.max(mx, Math.abs(v));
            monitor.energy(mx, performance.now());
          }, 500);
          // Caller speech always wins: a clip (but never the confirming question) is cut off and the Live voice muted for a moment,
          // so the phone's echo canceller releases the microphone. The microphone track itself is never touched.
          const duck = new CallerDuck();
          const dbuf = new Float32Array(an.fftSize);
          const iv2 = window.setInterval(() => {
            if (disposed.current) return clearInterval(iv2);
            an.getFloatTimeDomainData(dbuf);
            let mx = 0;
            for (const v of dbuf) mx = Math.max(mx, Math.abs(v));
            if (duck.read(mx)) {
              clipRef.current?.duck();
              muterRef.current?.muteFor(2000);
            }
          }, 100);
        } catch {
          /* no analyser: the track events still work */
        }
      },
      () => monitor.setDenied(),
    );
  };

  /** English and Hindi on a plain /coach2: the connection is driven by the start machine. */
  const startLive = (a: { mic: Promise<MediaStream>; clips: ClipPlayer; muter: VoiceMuter; audioEl: HTMLAudioElement }) => {
    dispatchStart({ t: 'tap' });
    const id = machine.current.attempt;
    watchMic(a.mic);
    buffered.current = [];
    pending.current = null;
    const releaseMic = () => void a.mic.then((m) => m.getTracks().forEach((t) => t.stop())).catch(() => undefined);
    const timers: number[] = [];
    const arm = (ms: number) => window.setTimeout(() => dispatchStart({ t: 'timeout', id }), ms);
    // Live has 4 s from the moment the microphone is ready (never longer than 15 s from the tap: an unanswered permission prompt).
    const cap = arm(CONNECT_MAX_WAIT_MS);
    timers.push(cap);
    a.mic.then(
      () => {
        clearTimeout(cap);
        timers.push(arm(CONNECT_TIMEOUT_MS));
      },
      () => dispatchStart({ t: 'error', id }),
    );
    const onLive = (ev: ClientEvent) => {
      if (disposed.current) return;
      if (ev.event === 'listening') dispatchStart({ t: 'listening', id, status: ev.data.status });
      if (ev.event === 'state') dispatchStart({ t: 'counting', id, counting: ev.data.counting });
      if (applies(machine.current, id)) onEvent(ev);
      else if (machine.current.mode === 'connecting' && machine.current.attempt === id) buffered.current.push(ev);
    };
    void (async () => {
      try {
        const inc = await incidentForStart(timedFetch, lang, null, { stopped: () => disposed.current });
        micReport.current = (st) => void timedFetch(`/api/agent/${encodeURIComponent(inc.id)}/mic`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': inc.token }, body: JSON.stringify({ state: st }) }).catch(() => undefined);
        const conn = await connectAgent({
          incidentId: inc.id,
          token: inc.token,
          lang,
          onEvent: onLive,
          audioEl: a.audioEl,
          getUserMedia: () => a.mic,
          RTCPeerConnection,
          fetch: timedFetch,
          EventSource: (url, init, on, hooks) => fetchSseStream(url, init, on, hooks),
          onAudioBlocked: () => resume.markBlocked(),
          muter: a.muter,
          // No recorded opening at the tap: the Live voice opens the conversation itself.
          opened: false,
          onVoiceAsk: (id) => voiceEnd.current.arm(id),
          downAfterMs: 3000,
          onSignal: (sg) => {
            if (sg.kind === 'pc') dispatchStart({ t: 'pc', id, state: sg.state });
            else if (sg.kind === 'playing') dispatchStart({ t: 'playing', id });
            else dispatchStart({ t: 'blocked', id });
          },
          onButtonFailed: (b) => setView((v) => degradedButton(v, b)),
        });
        if (disposed.current) {
          conn.close();
          return;
        }
        if (machine.current.attempt !== id) {
          // From an attempt that is no longer current: never attached, only ended.
          conn.close();
          void timedFetch(`/api/agent/${encodeURIComponent(inc.id)}/end`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-incident-token': inc.token }, body: '{}' }).catch(() => undefined);
          return;
        }
        pending.current = { conn, inc };
        dispatchStart({ t: 'resolved', id });
      } catch {
        releaseMic();
        dispatchStart({ t: 'error', id });
      } finally {
        if (machine.current.mode !== 'connecting') timers.forEach(clearTimeout);
      }
    })();
  };

  const start = () => {
    if (connecting) return;
    // A new emergency always begins with the count read aloud, whatever it was switched to before.
    setCountAloud(COUNT_ALOUD_DEFAULT);
    aloudRef.current = COUNT_ALOUD_DEFAULT;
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
    if (isClipLang(lang) && !countAudio.current) {
      try {
        const ctx = new AudioContext();
        void ctx.resume().catch(() => undefined);
        resume.watch(ctx);
        countAudio.current = { ctx, clips: loadCountClips(ctx as unknown as CountCtx, (u) => timedFetch(u), lang) };
      } catch {
        /* no Web Audio: the spoken count falls back to the phone's voice */
      }
    }
    const { muter, clips } = createClipWiring({
      audioEl,
      outbox: outbox.current,
      onBlocked: () => resume.markBlocked(),
      fetch: (u) => timedFetch(u),
      createAudio: (u) => new Audio(u),
      objectUrl: { create: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) },
      // English and Hindi: recorded lines (the fallback coach) are in the Live voice, never the phone's own speech.
      ...(lang === 'en' || lang === 'hi' ? { liveVoice: true } : {}),
    });
    muterRef.current = muter;
    clipRef.current = clips;
    void wake.start();
    // The six languages without a Live voice: the speech proxy listens and recorded clips speak. The audio context for the
    // microphone feed is made here, inside the tap, like the count's.
    const textCtx = isTextLang(lang) ? new AudioContext() : null;
    textCtxRef.current = textCtx;
    if (textCtx) {
      void textCtx.resume().catch(() => undefined);
      resume.watch(textCtx);
    }
    // English and Hindi (Live): the conversation opens at once and the count begins only when compressions actually start (the server's
    // state). If Live is not there within 4 s, or fails, the recorded opening and first instruction play and the local count and
    // buttons carry on (see onCarryOn). The six text languages keep what they had: the count and the first instruction begin now,
    // inside the tap, and the server is told compressions are running.
    const policy = startPolicy({ text: textCtx !== null, join: join !== null });
    const countAtTap = policy.countAtTap;
    // English and Hindi: Live's voice cannot speak before the caller does, so the calm opening is a recorded clip played right now.
    const openingAtTap = policy.openingAtTap;
    liveLimit.current = policy.liveLimit;
    if (countAtTap) {
      setView((v) => startedView(v, performance.now()));
      void clips.play({ line: 'START', lang });
    } else if (openingAtTap) {
      openingClip.current = true;
      void clips.play({ line: 'REASSURE', lang });
    }
    if (policy.liveLimit) {
      startLive({ mic, clips, muter, audioEl });
      return;
    }
    const carryOn = () => {
      // As on main: a text-language screen whose agent never connected carries on with the count it already has.
      setConnecting(false);
      setView((v) => ({ ...v, ended: true, localStart: false }));
    };
    void runStart({
      mic,
      createIncident: () => incidentForStart(timedFetch, lang, join, { stopped: () => disposed.current }),
      connect: (inc) =>
        textCtx
          ? connectTextAgent({
              incidentId: inc.id,
              token: inc.token,
              lang,
              cprRunning: countAtTap,
              onEvent,
              fetch: timedFetch,
              EventSource: (url, init, on, hooks) => fetchSseStream(url, init, on, hooks),
              // The microphone stays open while clips play: the server refuses a reply that began before the question ended.
              listen: sttListener({ ctx: textCtx, incident: inc, lang }),
              onButtonFailed: (a) => setView((v) => degradedButton(v, a)),
            }).then((conn) => {
              // The speech feed asks for its own microphone stream: the tap's is no longer needed.
              void mic.then((m) => m.getTracks().forEach((t) => t.stop())).catch(() => undefined);
              return conn;
            })
          : connectAgent({
          incidentId: inc.id,
          token: inc.token,
          lang,
          onEvent,
          audioEl,
          getUserMedia: () => mic,
          RTCPeerConnection,
          fetch: timedFetch,
          EventSource: (url, init, on, hooks) => fetchSseStream(url, init, on, hooks),
          onAudioBlocked: () => resume.markBlocked(),
          muter,
          opened: openingAtTap,
          onVoiceAsk: (id) => voiceEnd.current.arm(id),
          fromCall: join !== null,
          // The floor was not handed over: this page closes its connection and stays silent; the call goes on.
          onFloorFailed: () => connRef.current?.close(),
          onButtonFailed: (a) => setView((v) => degradedButton(v, a)),
        }),
      isDisposed: () => disposed.current,
      carryOn: () => join === null && viewRef.current.counting,
      onCarryOn: () => carryOn(),
      onConnected: (conn, inc) => {
        connRef.current = conn;
        outbox.current.attach(conn);
        setLeashToken(inc.leashToken || null);
        setConnecting(false);
      },
      onFallback: () => {
        void wake.stop();
        navigate(fallbackPath(lang), true);
      },
    });
  };

  // One clock for the count: the tiles and the spoken words come from the same loop.
  const [count, setCount] = useState<CountState | null>(null);
  const [elapsed, setElapsed] = useState('0:00');
  useEffect(() => {
    if (!view.counting) {
      setCount(null);
      return;
    }
    const t0 = performance.now() + COUNT_LEAD_MS;
    let raf = 0;
    const cap = new ClipDuckCap();
    const volume = () => {
      const c = clipRef.current;
      return countVolume({ clip: cap.active(c?.playing ?? false, c?.token ?? 0, c?.durationMs ?? null, performance.now()), live: liveAudible.current });
    };
    const speaker = isClipLang(lang) ? browserCountSpeaker(lang, volume, countClock(lang).continuous) : null;
    let driver: CountDriver | null = null;
    let scheduler: CountClipScheduler | null = null;
    let clipsState: 'wait' | 'ready' | 'none' = countAudio.current ? 'wait' : 'none';
    let disposedLoop = false;
    void countAudio.current?.clips.then((c) => {
      if (disposedLoop) return;
      const a = countAudio.current;
      if (c && a) {
        const ctx = a.ctx as unknown as CountCtx;
        scheduler = new CountClipScheduler(ctx, c, volume, () => aloudRef.current, DEFAULT_BPM, countClock(lang).continuous);
        driver = new CountDriver({
          ctx,
          scheduler,
          speak: (ms) => speaker?.tick(ms), // the phone's voice counts while the context cannot run
          enabled: () => aloudRef.current,
          onStuck: () => resume.markBlocked(),
          wallNow: () => performance.now(),
        });
        clipsState = 'ready';
      } else clipsState = 'none'; // decode failed: the phone's own voice speaks the count
    });
    const tick = () => {
      const ms = performance.now() - t0;
      const next = countAt(ms, countClock(lang)); // one unbroken clock: speech ducks the sound, never the count
      setCount((c) => (c && c.beat === next.beat && c.phase === next.phase ? c : next));
      if (clipsState === 'ready') driver?.tick(ms);
      else if (clipsState === 'none' && aloudRef.current) speaker?.tick(ms); // only the newest fresh word is ever spoken
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      disposedLoop = true;
      cancelAnimationFrame(raf);
      scheduler?.silence();
      cancelAllSpeech(); // marks any fallback line being spoken as cut off, then cancels the engine
    };
  }, [view.counting, lang, resume]);

  // The handover screen shows the real summary from the report data, once the step is handover.
  useEffect(() => {
    if (view.step !== 'handover' || !leashToken) {
      setSummary('loading');
      return;
    }
    let alive = true;
    void loadHandoverSummary((u) => timedFetch(u), leashToken, 5, undefined, () => !alive).then((r) => alive && setSummary(r));
    return () => {
      alive = false;
    };
  }, [view.step, leashToken]);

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
        if (analyser) {
          analyser.getByteTimeDomainData(buf);
          let peak = 0;
          for (const b of buf) peak = Math.max(peak, Math.abs(b - 128));
          // The Live voice's end for a confirming question: measured on the remote track, whether or not the element is muted.
          // Audible means audible in the speaker: a voice that is muted (a mute window, a clip playing) was not heard by the caller.
          void connRef.current?.audioLevel?.().then((l) => (statsLevel.current = l));
          const ended = voiceEnd.current.feed(el && !el.muted ? Math.max(peak / 128, statsLevel.current) : 0, Date.now());
          if (ended !== null) connRef.current?.voiceEnded(ended);
          if (el && !el.muted && peak > 6) hold = Date.now() + 500;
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

  const status: Status = chipStatus(view, micBad);
  // With the session gone the buttons still work: they act on the local count.
  const press = (a: 'breathing' | 'crew' | 'ready' | 'not_breathing' | 'resume' | 'yes' | 'no') => {
    // A stop button is final for the start machine: nothing the connection does afterwards restores the count.
    if (liveLimit.current && (a === 'breathing' || a === 'crew')) dispatchStart({ t: 'stop' });
    const plan = pressPlan(viewRef.current, connRef.current !== null);
    if (plan.local) setView((v) => degradedButton(v, a));
    if (plan.send) outbox.current.button(a);
  };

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
        countNote={!isClipLang(lang)}
        countAloud={isClipLang(lang) ? { on: countAloud, onChange: (v) => { setCountAloud(v); if (!v) cancelAllSpeech(); } } : null}
        summary={summary}
        reportUrl={leashToken ? `${window.location.origin}/r/${leashToken}` : null}
        connecting={connecting}
        onStart={start}
        onBreathing={() => press('breathing')}
        onCrew={() => press('crew')}
        onAnswer={(a) => press(a)}
        calm={isCalmLang(lang) && !isTextLang(lang)}
        onPrimary={(a) => press(a as 'ready' | 'not_breathing' | 'resume')}
        leashHref={leashToken ? `/leash/${leashToken}` : null}
        soundBlocked={blocked ? { onTap: () => void resume.tap(audioRef.current!) } : null}
      />
    </>
  );
}
