import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../screens/coach2/coach2.css', import.meta.url), 'utf8');

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** Token values of one theme block, e.g. the `.c2 {` block (light) or `.c2[data-theme='dark'] {`. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector + ' {');
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--(c2-[a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
}

describe('push step frame', () => {
  it('gives the video the room and the sheet only its content height', () => {
    expect(css).toMatch(/\.c2\[data-step='push'\] \.c2-video \{[^}]*flex: 1 1 0/);
    expect(css).toMatch(/\.c2\[data-step='push'\] \.c2-sheet \{[^}]*flex: 0 0 auto/);
  });
  it('frames the hands: footage drawn larger than the area, anchored to the bottom, hands (43% across) centred', () => {
    expect(css).toMatch(/--c2-hx: 0\.43/);
    expect(css).toMatch(/--c2-zoom: 0\.\d+/);
    expect(css).toMatch(/position: absolute; bottom: 0;/);
    expect(css).toMatch(/left: clamp\(/);
  });
  it('count tiles are large on the push step', () => {
    expect(css).toMatch(/\.c2\[data-step='push'\] \.c2-digit \{[^}]*min-height: 76px/);
  });
  it('no tile is faded: faded text fell under 4.5:1', () => {
    expect(css).not.toMatch(/c2-digit \{[^}]*opacity/);
  });
  for (const [name, sel] of [['light', '.c2'], ['dark', ".c2[data-theme='dark']"]] as const) {
    it(`${name}: unlit tiles, the on tile and both stop buttons meet 4.5:1`, () => {
      const t = tokens(sel);
      const base = name === 'light' ? t : { ...tokens('.c2'), ...t };
      expect(ratio(base['c2-ink-2']!, base['c2-surface']!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(base['c2-accent-ink']!, base['c2-accent']!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(base['c2-calm-ink']!, base['c2-calm']!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(base['c2-crew-ink']!, base['c2-crew']!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
