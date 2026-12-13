/**
 * G.711 mu-law at 8 kHz, which is what a phone call carries both ways. Used to measure how loud a frame is (so the
 * server can tell when the Live voice is speaking), and, only if the Live API refuses mu-law, to convert to and
 * from the PCM16 24 kHz it always accepts.
 */

const BIAS = 0x84;
const CLIP = 32635;

const DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const exp = (u >> 4) & 7;
  const mant = u & 15;
  const mag = ((mant << 3) + BIAS) << exp;
  DECODE[i] = (u & 0x80 ? BIAS - mag : mag - BIAS) as number;
}

export function ulawDecode(b: Buffer): Int16Array {
  const out = new Int16Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = DECODE[b[i]!]!;
  return out;
}

export function ulawEncode(pcm: Int16Array): Buffer {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    let s = pcm[i]!;
    const sign = s < 0 ? 0x80 : 0;
    if (s < 0) s = -s;
    if (s > CLIP) s = CLIP;
    s += BIAS;
    let exp = 7;
    for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1);
    out[i] = ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

/** The loudest sample of a mu-law frame, 0 to 1. */
export function peak(ulaw: Buffer): number {
  let m = 0;
  for (let i = 0; i < ulaw.length; i++) {
    const v = Math.abs(DECODE[ulaw[i]!]!);
    if (v > m) m = v;
  }
  return m / 32768;
}

export function pcmToBuffer(pcm: Int16Array): Buffer {
  const b = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) b.writeInt16LE(pcm[i]!, i * 2);
  return b;
}

export function bufferToPcm(b: Buffer): Int16Array {
  const n = Math.floor(b.length / 2);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(i * 2);
  return out;
}

/** 8 kHz to 24 kHz by linear interpolation. */
export function upsample8to24(src: Int16Array): Int16Array {
  const out = new Int16Array(src.length * 3);
  for (let i = 0; i < src.length; i++) {
    const a = src[i]!;
    const b = i + 1 < src.length ? src[i + 1]! : a;
    out[i * 3] = a;
    out[i * 3 + 1] = Math.round(a + (b - a) / 3);
    out[i * 3 + 2] = Math.round(a + ((b - a) * 2) / 3);
  }
  return out;
}

/** 24 kHz to 8 kHz: the mean of each three samples, a crude low-pass that is enough for speech. */
export function downsample24to8(src: Int16Array): Int16Array {
  const n = Math.floor(src.length / 3);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round((src[i * 3]! + src[i * 3 + 1]! + src[i * 3 + 2]!) / 3);
  return out;
}

export interface InboundFormat {
  /** What Vobiz says the caller's audio is: 'mulaw' (G.711 u-law), 'l16' (signed 16-bit little-endian PCM) or 'alaw'. */
  encoding: 'mulaw' | 'l16' | 'alaw';
  sampleRate: number;
}

/** Reads the `mediaFormat` of Vobiz's `start` event. Anything not understood is taken as what the Answer XML asked for: u-law 8 kHz. */
export function inboundFormat(f: { encoding?: unknown; sampleRate?: unknown } | undefined): InboundFormat {
  const enc = typeof f?.encoding === 'string' ? f.encoding.toLowerCase() : '';
  const rate = typeof f?.sampleRate === 'number' && f.sampleRate >= 4000 && f.sampleRate <= 48000 ? Math.round(f.sampleRate) : 8000;
  if (/l16|pcm16|linear|raw|wav/.test(enc) && !/pcmu|pcma/.test(enc)) return { encoding: 'l16', sampleRate: rate };
  if (/alaw|pcma/.test(enc)) return { encoding: 'alaw', sampleRate: rate };
  return { encoding: 'mulaw', sampleRate: 8000 };
}

/** Linear PCM at any rate to 8 kHz (the mean of each group of samples for whole ratios, nearest sample otherwise). */
function toRate8k(src: Int16Array, rate: number): Int16Array {
  if (rate === 8000) return src;
  const ratio = rate / 8000;
  const n = Math.floor(src.length / ratio);
  const out = new Int16Array(n);
  if (Number.isInteger(ratio)) {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = 0; k < ratio; k++) sum += src[i * ratio + k]!;
      out[i] = Math.round(sum / ratio);
    }
  } else for (let i = 0; i < n; i++) out[i] = src[Math.min(src.length - 1, Math.floor(i * ratio))]!;
  return out;
}

/** The caller's frame as 8 kHz mu-law, whatever Vobiz sent: this is what the loudness check reads and what a mu-law Live session gets. */
export function inboundToUlaw8k(payload: Buffer, f: InboundFormat): Buffer {
  if (f.encoding === 'mulaw') return payload;
  if (f.encoding === 'alaw') return payload; // not decoded: logged by the bridge, and passed on as it is
  return ulawEncode(toRate8k(bufferToPcm(payload), f.sampleRate));
}

/** The caller's frame as 24 kHz PCM16 (little-endian bytes), for a Live session that would not take mu-law. */
export function inboundToPcm24(payload: Buffer, f: InboundFormat): Buffer {
  const pcm8 = f.encoding === 'l16' ? toRate8k(bufferToPcm(payload), f.sampleRate) : ulawDecode(payload);
  return pcmToBuffer(upsample8to24(pcm8));
}

/**
 * For a mu-law frame: the loudest sample (0 to 1), the share of samples at or near full scale, and the two sums behind
 * "roughness" (how much each sample jumps from the last, against how loud it is): speech is smooth, noise is not.
 */
export function frameStats(ulaw: Buffer): { peak: number; clip: number; dsum: number; asum: number } {
  if (ulaw.length === 0) return { peak: 0, clip: 0, dsum: 0, asum: 0 };
  let m = 0;
  let clipped = 0;
  let dsum = 0;
  let asum = 0;
  let prev = DECODE[ulaw[0]!]!;
  for (let i = 0; i < ulaw.length; i++) {
    const x = DECODE[ulaw[i]!]!;
    const v = Math.abs(x);
    if (v > m) m = v;
    if (v >= 30000) clipped++;
    dsum += Math.abs(x - prev);
    asum += v;
    prev = x;
  }
  return { peak: m / 32768, clip: clipped / ulaw.length, dsum, asum };
}
