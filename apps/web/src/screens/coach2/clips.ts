import type { AgentStep } from '../../lib/agent-client';

/**
 * The video area's source for each step. One line per step: add `step: '/coach2/<file>'` when a clip exists
 * (.mp4 or .webm plays as a looping muted video, anything else shows as a still). A step with no entry shows
 * only the soft background: no placeholder text in the live flow.
 */
export const STEP_CLIPS: Partial<Record<AgentStep, string>> = {
  push: '/coach2/placeholder-push.jpg', // a still frame from a free Pexels clip, until the real clip exists
};

export const isVideoSrc = (src: string): boolean => /\.(mp4|webm)$/i.test(src);
