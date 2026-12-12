import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLIP_MAX_MP4,
  CLIP_MAX_POSTER,
  CLIP_MAX_PUSH_MP4,
  CLIP_VIDEO_ATTRS,
  STEP_CLIPS,
  isVideoSrc,
} from '../../screens/coach2/clips';

const here = dirname(fileURLToPath(import.meta.url));
const publicRoot = join(here, '../../../public');
const viewSrc = readFileSync(join(here, '../../screens/coach2/Coach2View.tsx'), 'utf8');

describe('STEP_CLIPS files', () => {
  const entries = Object.entries(STEP_CLIPS);

  it('has at least the four steps we could cut cleanly', () => {
    expect(Object.keys(STEP_CLIPS).sort()).toEqual(['breathing', 'hands', 'push', 'shout']);
  });

  it.each(entries)('%s has an mp4 source and a poster under the size limits', (step, clip) => {
    expect(isVideoSrc(clip.src)).toBe(true);
    expect(clip.poster.endsWith('.jpg')).toBe(true);

    const mp4Path = join(publicRoot, clip.src.replace(/^\//, ''));
    const posterPath = join(publicRoot, clip.poster.replace(/^\//, ''));
    expect(existsSync(mp4Path), mp4Path).toBe(true);
    expect(existsSync(posterPath), posterPath).toBe(true);

    const mp4Max = step === 'push' ? CLIP_MAX_PUSH_MP4 : CLIP_MAX_MP4;
    expect(statSync(mp4Path).size, `${step} mp4`).toBeLessThanOrEqual(mp4Max);
    expect(statSync(posterPath).size, `${step} poster`).toBeLessThanOrEqual(CLIP_MAX_POSTER);
  });

  it('sets playbackRate only on push, near 1.10', () => {
    expect(STEP_CLIPS.push?.playbackRate).toBe(1.1);
    for (const [step, clip] of entries) {
      if (step === 'push') continue;
      expect(clip.playbackRate, step).toBeUndefined();
    }
  });
});

describe('step <video> attributes', () => {
  it('CLIP_VIDEO_ATTRS matches the required muted looping autoplay set', () => {
    expect(CLIP_VIDEO_ATTRS).toEqual({
      autoPlay: true,
      loop: true,
      muted: true,
      playsInline: true,
    });
  });

  it('Coach2View wires CLIP_VIDEO_ATTRS, poster, playbackRate and poster fallback', () => {
    expect(viewSrc).toContain('CLIP_VIDEO_ATTRS');
    expect(viewSrc).toContain('poster={clip.poster}');
    expect(viewSrc).toContain('playbackRate');
    expect(viewSrc).toMatch(/onError=\{\(\) => setFailed\(true\)\}/);
    expect(viewSrc).toContain('clip.poster');
  });
});
