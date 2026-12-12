import type { AgentStep } from '../../lib/agent-client';

/**
 * Per-step demo clip for the Coach2 video area. A step with no entry shows only the soft background.
 * See docs/designs/coach2/CLIPS.md for sources, cuts and licences.
 */
export type StepClip = {
  /** Looping muted mp4 under /coach2/clips/. */
  src: string;
  /** First-frame poster; also the fallback if the video cannot play. */
  poster: string;
  /** Optional rate for the push clip so compressions read near 110/min. */
  playbackRate?: number;
};

export const STEP_CLIPS: Partial<Record<AgentStep, StepClip>> = {
  shout: { src: '/coach2/clips/shout.mp4', poster: '/coach2/clips/shout.jpg' },
  breathing: { src: '/coach2/clips/breathing.mp4', poster: '/coach2/clips/breathing.jpg' },
  hands: { src: '/coach2/clips/hands.mp4', poster: '/coach2/clips/hands.jpg' },
  // Measured ~100 compressions/min in the cut; 110/100 = 1.10 (within 0.75–1.35).
  push: { src: '/coach2/clips/push.mp4', poster: '/coach2/clips/push.jpg', playbackRate: 1.1 },
  // recovery: no clean cut without an AED in frame — see CLIPS.md
};

/** Attributes every step <video> must carry. Tested; applied in Coach2View. */
export const CLIP_VIDEO_ATTRS = {
  autoPlay: true,
  loop: true,
  muted: true,
  playsInline: true,
} as const;

export const isVideoSrc = (src: string): boolean => /\.(mp4|webm)$/i.test(src);

/** Size ceilings from issue #42 (bytes). */
export const CLIP_MAX_MP4 = 700_000;
export const CLIP_MAX_PUSH_MP4 = 1_200_000;
export const CLIP_MAX_POSTER = 60_000;
