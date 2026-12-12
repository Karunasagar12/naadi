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
