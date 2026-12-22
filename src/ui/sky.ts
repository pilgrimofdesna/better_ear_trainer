// Night-sky background: slowly twinkling stars, the occasional shooting star, and (since v0.14)
// the galaxy of everything heard right (galaxy.ts says why and where its stars stand).
// Runs at a low frame rate to spare the battery; static when reduced motion is set.
import { effect } from '@preact/signals';
import { reach, starAt, type GalaxyStar } from './galaxy';
import { stars as earned } from './stars';

interface Star { x: number; y: number; r: number; base: number; speed: number; phase: number; hue: number }

let flash = 0;
/** Brief brightening of the sky (used on a correct answer). */
export function skyFlash() {
  flash = 1;
}

// Where the galaxy is: beside its count on Home, around the answer (`.orb`) in the trainers that
// have one, above the slots or the star chart in the others, and gone where there is much to read.
export type SkyPose = 'home' | 'orb' | 'above' | 'away';
interface Pose { x: number; y: number; k: number; a: number } // middle, size, opacity
let pose: SkyPose = 'home';
let still: (() => void) | null = null; // reduced motion: there are no frames, so a new page asks for one
export function skyPose(p: SkyPose) {
  pose = p;
  if (still) for (const ms of [50, 800]) setTimeout(still, ms); // once drawn, and once the log is read
}

const LEAN = -0.5; // radians, the long axis against the horizon
const FLAT = 0.62; // height of the tilted disc over its width
const TURN = (2 * Math.PI) / 900_000; // one turn in fifteen minutes
const GLIDE_MS = 260; // time constant of its way from one place to the next
const GLINT_MS = 1500;
const HEADER = 48; // px

/** Returns a function that stops following the star count (the tests start several skies). */
export function startSky(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d')!;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stars: Star[] = [];
  let w = 0, h = 0, dpr = 1; // canvas size in CSS px; h is the tallest viewport, not innerHeight
  let meteor: { x: number; y: number; vx: number; vy: number; life: number } | null = null;

  // ---- the galaxy ----
  // Stars of earlier nights are painted once on a layer of their own; tonight's are drawn one by
  // one, brighter and twinkling, so that what was gained tonight can be seen at the rim.
  let layer: HTMLCanvasElement | null = null;
  let half = 0; // half the layer's side, in px of a 360 px wide screen
  let painted = 0; // stars on the layer
  let young: GalaxyStar[] = [];
  let glints: { star: GalaxyStar; from: number }[] = [];
  let since = 0; // when the log had been read: the galaxy fades in from there
  const scale = () => Math.min(1.5, Math.max(1, Math.min(w, h) / 360));

  const goal = (): Pose => {
    const wide = reach(painted + young.length) * scale();
    if (pose === 'home') return { x: w / 2 + Math.min(w, 560) / 2 - 66, y: 58, k: Math.min(0.5, 62 / wide), a: 0.95 };
    const orb = pose === 'orb' && document.querySelector('.orb')?.getBoundingClientRect();
    if (pose === 'above') {
      // the room between the top line and what the page shows
      const room = Math.max(0, (document.querySelector('.stage > *')?.getBoundingClientRect().top ?? 220) - HEADER);
      return { x: w / 2, y: HEADER + room / 2, k: Math.min(0.62, room / (1.45 * wide)), a: room > 50 ? 0.75 : 0 };
    }
    return { x: w / 2, y: orb ? orb.top + orb.height / 2 : 0.36 * innerHeight, k: 1, a: pose === 'orb' ? 0.8 : 0 };
  };
  let at: Pose | null = null; // where it is drawn now
  let before = 0;
  let gliding = false;
  const place = (t: number): Pose => {
    const to = goal();
    const e = at && !reduce ? 1 - Math.exp(-Math.min(200, t - before) / GLIDE_MS) : 1;
    const from = at ?? to;
    before = t;
    at = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e, a: from.a + (to.a - from.a) * e };
    gliding = Math.abs(to.x - at.x) + Math.abs(to.y - at.y) > 1 || Math.abs(to.a - at.a) > 0.02;
    return at;
  };

  const dot = (c: CanvasRenderingContext2D, s: GalaxyStar, light: number, size = s.r) => {
    c.fillStyle = `hsla(${s.hue}, 75%, 86%, ${light})`;
    c.beginPath();
    c.arc(s.x, s.y * FLAT, size, 0, Math.PI * 2);
    c.fill();
  };

  const paint = (old: number) => {
    const need = reach(old) + 4;
    if (!layer || need > half || old < painted) {
      half = reach(old + 400) + 4;
      layer = document.createElement('canvas');
      layer.width = layer.height = Math.ceil(2 * half * scale() * dpr);
      painted = 0;
    }
    const c = layer.getContext('2d')!;
    const k = scale() * dpr;
    c.setTransform(k, 0, 0, k, layer.width / 2, layer.height / 2);
    for (; painted < old; painted++) {
      const s = starAt(painted);
      dot(c, s, s.light);
    }
  };

  const update = (n: { all: number; tonight: number }, was: number | null) => {
    const old = n.all - n.tonight;
    paint(old);
    young = Array.from({ length: n.tonight }, (_, i) => starAt(old + i));
    if (was === null) since = performance.now();
    const fresh = was === null ? 0 : Math.max(0, n.all - was);
    if (!reduce && fresh && fresh <= 8) {
      const now = performance.now();
      glints.push(...young.slice(-fresh).map((star, i) => ({ star, from: now + 130 * i })));
    }
  };

  const drawGalaxy = (t: number) => {
    const { x, y, k, a } = place(t);
    if (!layer || a < 0.01) return;
    const risen = reduce ? 1 : Math.min(1, Math.max(0, t - since) / 2500);
    const n = painted + young.length;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k * scale(), k * scale());
    // the picture turns as a whole, tilt and all: slow enough not to be seen as wrong
    ctx.rotate(LEAN + (reduce ? 0 : t * TURN));
    // the glow of all the stars too faint to see
    const wide = reach(n) * 0.75;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, wide);
    const warm = 0.3 * a * risen * Math.min(1, n / 400);
    glow.addColorStop(0, `rgba(255, 226, 170, ${warm})`);
    glow.addColorStop(0.35, `rgba(150, 160, 255, ${warm * 0.4})`);
    glow.addColorStop(1, 'rgba(120, 150, 255, 0)');
    ctx.scale(1, FLAT);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, wide, 0, Math.PI * 2);
    ctx.fill();
    ctx.scale(1, 1 / FLAT);
    ctx.globalAlpha = a * risen;
    ctx.drawImage(layer, -half, -half, 2 * half, 2 * half);
    young.forEach((s, i) => dot(ctx, s, reduce ? 0.9 : 0.72 + 0.28 * Math.sin(t * 0.0016 + i * 2.4), s.r + 0.35));
    ctx.globalAlpha = 1;
    glints = glints.filter((g) => t < g.from + GLINT_MS);
    for (const g of glints) {
      const p = (t - g.from) / GLINT_MS;
      if (p < 0) continue;
      const size = 15 * Math.sin(Math.PI * Math.sqrt(p));
      ctx.strokeStyle = `rgba(255, 240, 200, ${1 - p})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      const y0 = g.star.y * FLAT;
      ctx.moveTo(g.star.x - size, y0);
      ctx.lineTo(g.star.x + size, y0);
      ctx.moveTo(g.star.x, y0 - size);
      ctx.lineTo(g.star.x, y0 + size);
      ctx.stroke();
      dot(ctx, g.star, 1 - p, 1 + 2.5 * (1 - p));
    }
    ctx.restore();
  };

  // Android Chrome fires 'resize' whenever its URL bar shows or hides (height only). The canvas
  // is pinned to the top and kept as tall as the tallest viewport, so that leaves the sky alone;
  // only a new width (rotation) or a taller window scatters the stars again.
  const resize = () => {
    const nextDpr = Math.min(2, devicePixelRatio || 1);
    const regen = innerWidth !== w || innerHeight > h;
    if (!regen && nextDpr === dpr) return;
    dpr = nextDpr;
    if (regen) {
      w = innerWidth;
      h = Math.max(innerHeight, screen.height || 0);
      const n = Math.round((w * h) / 2600);
      stars = Array.from({ length: n }, () => {
        const big = Math.random() < 0.06;
        return {
          x: Math.random() * w,
          y: Math.random() * h,
          r: big ? 1.1 + Math.random() * 0.9 : 0.3 + Math.random() * 0.7,
          base: 0.25 + Math.random() * 0.6,
          speed: 0.4 + Math.random() * 1.6,
          phase: Math.random() * Math.PI * 2,
          hue: Math.random() < 0.2 ? 45 : Math.random() < 0.5 ? 215 : 230,
        };
      });
    }
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (layer) {
      const old = painted;
      layer = null;
      paint(old);
    }
    draw(reduce ? 0 : performance.now()); // resizing the canvas cleared it
  };

  const draw = (t: number) => {
    ctx.clearRect(0, 0, w, h);
    drawGalaxy(t);
    const boost = flash;
    for (const s of stars) {
      const tw = reduce ? 1 : 0.65 + 0.35 * Math.sin(t * 0.001 * s.speed + s.phase);
      const a = Math.min(1, s.base * tw + boost * 0.35);
      ctx.fillStyle = `hsla(${s.hue}, 80%, ${s.hue === 45 ? 80 : 88}%, ${a})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      if (s.r > 1.2) {
        ctx.fillStyle = `hsla(${s.hue}, 90%, 85%, ${a * 0.15})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (meteor) {
      const m = meteor;
      const g = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * 14, m.y - m.vy * 14);
      g.addColorStop(0, `rgba(255,245,210,${m.life})`);
      g.addColorStop(1, 'rgba(255,245,210,0)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(m.x - m.vx * 14, m.y - m.vy * 14);
      ctx.stroke();
      m.x += m.vx;
      m.y += m.vy;
      m.life -= 0.025;
      if (m.life <= 0) meteor = null;
    } else if (!reduce && Math.random() < 0.0025) {
      meteor = { x: Math.random() * w, y: Math.random() * h * 0.4, vx: 7 + Math.random() * 4, vy: 2.5 + Math.random() * 2, life: 1 };
    }
    flash = Math.max(0, flash - 0.04);
  };

  resize(); // also draws the first frame (the only one when reduced motion is set)
  addEventListener('resize', resize);
  let was: number | null = null;
  const stop = effect(() => {
    const n = earned.value;
    if (!n) return;
    update(n, was);
    was = n.all;
    if (reduce) draw(0);
  });
  if (reduce) {
    still = () => draw(0);
    return stop;
  }
  let last = 0;
  const loop = (t: number) => {
    requestAnimationFrame(loop);
    const busy = meteor || flash > 0 || glints.length > 0;
    if (t - last < (gliding ? 15 : busy ? 33 : 66) || document.hidden) return; // ~15fps idle, 30fps while animating
    last = t;
    draw(t);
  };
  requestAnimationFrame(loop);
  return stop;
}
