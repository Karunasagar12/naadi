import { afterEach, describe, expect, it, vi } from 'vitest';
import { LANGS } from '@naadi/core';
import { ELEVEN_VOICES, defaultSynth, elevenModel, elevenVoiceFor } from '../src/voices.js';

describe('ElevenLabs voices', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('has a native voice for every language, overridable per language', () => {
    for (const l of LANGS) expect(ELEVEN_VOICES[l]).toMatch(/^\w{20}$/);
    expect(elevenVoiceFor('ta', { ELEVENLABS_VOICE_TA: 'x' })).toBe('x');
    expect(elevenVoiceFor('en', { ELEVENLABS_VOICE_ID: 'legacy' })).toBe('legacy');
    expect(elevenVoiceFor('hi', {})).toBe(ELEVEN_VOICES.hi);
    expect(elevenModel({})).toBe('eleven_v4');
  });

  it('speaks every language through ElevenLabs with that language\'s voice', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push(`${url}|${JSON.parse(String(init.body)).model_id}`);
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });
    const synth = defaultSynth(null, 'k')!;
    const out = await synth('kn', 'ನಮಸ್ಕಾರ');
    expect(out.type).toBe('audio/mpeg');
    expect(calls[0]).toContain(`/text-to-speech/${ELEVEN_VOICES.kn}?`);
    expect(calls[0]).toContain('|eleven_v4');
  });

  it('refuses plainly when ElevenLabs fails and there is no other voice', async () => {
    vi.stubGlobal('fetch', async () => new Response('no', { status: 401 }));
    await expect(defaultSynth(null, 'k')!('hi', 'x')).rejects.toThrow('401');
  });
});
