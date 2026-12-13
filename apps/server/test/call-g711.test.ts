import { describe, expect, it } from 'vitest';
import { bufferToPcm, downsample24to8, peak, pcmToBuffer, ulawDecode, ulawEncode, upsample8to24 } from '../src/call/g711.js';

describe('g711 mu-law', () => {
  it('decodes the reference values', () => {
    const d = ulawDecode(Buffer.from([0xff, 0x7f, 0x80, 0x00]));
    expect([...d]).toEqual([0, 0, 32124, -32124]);
  });
  it('round-trips within the quantisation step', () => {
    const src = new Int16Array(400).map((_, i) => Math.round(Math.sin(i / 7) * 20000));
    const back = ulawDecode(ulawEncode(src));
    for (let i = 0; i < src.length; i++) expect(Math.abs(back[i]! - src[i]!)).toBeLessThanOrEqual(Math.max(40, Math.abs(src[i]!) * 0.04));
  });
  it('peak is 0 for silence and near 1 for a full-scale frame; never throws on empty', () => {
    expect(peak(Buffer.alloc(160, 0xff))).toBe(0);
    expect(peak(ulawEncode(new Int16Array(160).fill(30000)))).toBeGreaterThan(0.9);
    expect(peak(Buffer.alloc(0))).toBe(0);
  });
  it('resamples 8 kHz to 24 kHz and back without changing the length ratio or a slow tone', () => {
    const src = new Int16Array(160).map((_, i) => Math.round(Math.sin(i / 20) * 10000));
    const up = upsample8to24(src);
    expect(up.length).toBe(480);
    const down = downsample24to8(up);
    expect(down.length).toBe(160);
    for (let i = 2; i < 158; i++) expect(Math.abs(down[i]! - src[i]!)).toBeLessThan(400);
  });
  it('pcm16 little-endian buffer conversion', () => {
    const b = pcmToBuffer(new Int16Array([1, -2, 300]));
    expect(b.length).toBe(6);
    expect([...bufferToPcm(b)]).toEqual([1, -2, 300]);
  });
});
