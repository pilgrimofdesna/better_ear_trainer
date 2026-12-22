// Where the stars of the sky's galaxy stand: one for every note (or chord) heard right in practice
// (since v0.14; drawn by sky.ts, counted by stars.ts).
//
// Why: the one running score was a percentage, and that sinks whenever the questions get harder,
// which is what the app keeps doing. What has once been heard right only ever adds up. So it is
// shown as the thing the app is named after, behind every page, and not as one more number.
//
// How: star i has one place, worked out from i alone and never stored, so the sky is the same on
// every start and on every device with the same log. A new star may stand anywhere up to the rim,
// more often further in, and the rim moves outward with the count.

export interface GalaxyStar {
  x: number; // in the galaxy's own plane, seen from above, in px of a 360 px wide screen
  y: number;
  r: number; // size of the dot
  light: number; // 0..1
  hue: number;
}

/** Four numbers in 0..1 for star i, always the same ones. */
function dice(i: number): [number, number, number, number] {
  let s = (i * 0x9e3779b1 + 0x5bd1e995) >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return [next(), next(), next(), next()];
}

/**
 * Radius of a galaxy of n stars. Slower than a square root, which would keep the density even and
 * leave the screen within a year: this way it grows both wider and denser (165 px at 2,100 stars,
 * 315 at 10,000).
 */
export const reach = (n: number) => 6.6 * Math.pow(n + 1, 0.42);

const CORE = 26; // px: inside it no arms, and yellow stars, as in a real one
const WIND = 2.6; // how tightly the two arms are wound

export function starAt(i: number): GalaxyStar {
  const [a, b, c, d] = dice(i);
  const far = reach(i) * Math.pow(b, 0.8);
  // every fourth star stands anywhere, the others near one of the two arms, closer the more often
  const loose = far < CORE || c < 0.25;
  const off = 2 * a - 1;
  const angle = loose ? 2 * Math.PI * a : (i % 2) * Math.PI + WIND * Math.log(far) + off * Math.abs(off) * (34 / far + 0.15);
  const bright = d > 0.95;
  return {
    x: far * Math.cos(angle),
    y: far * Math.sin(angle),
    r: bright ? 0.9 + 0.4 * c : 0.35 + 0.35 * c,
    light: bright ? 0.9 : 0.3 + 0.4 * d,
    hue: far < 1.6 * CORE || c > 0.88 ? 42 : c > 0.82 ? 330 : 214, // a few rose ones, as nebulas are
  };
}
