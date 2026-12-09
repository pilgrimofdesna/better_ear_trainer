// What the statistics of every exercise are drawn with: number formats, the trend chart,
// accuracy bars with their 95% range, and the names and legend of the mastery stages.
import type { ComponentChildren } from 'preact';
import { pct, wilson, type Rate, type SessionPoint, type Stage } from '../adaptive/stats';
import { TIMBRES } from '../audio/timbres';

export const TREND_COLORS = { random: '#8fc7ff', weakR: '#f6d77a', weakB: '#c39bff' };

export const fmt = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
export const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)}초` : '–');
export const timbreName = (id: string) => TIMBRES.find((t) => t.id === id)?.name ?? id;

export function Trend({ points }: { points: SessionPoint[] }) {
  const pts = points.slice(-30);
  const W = 360, H = 170, L = 30, R = 8, T = 10, B = 22;
  const x = (i: number) => L + (pts.length <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (pts.length - 1));
  const y = (v: number) => T + (1 - v) * (H - T - B);
  const line = (get: (p: SessionPoint) => Rate, color: string) => {
    const segs: string[] = [];
    pts.forEach((p, i) => {
      const r = get(p);
      if (!r.n) return;
      segs.push(`${segs.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(pct(r)).toFixed(1)}`);
    });
    return (
      <g>
        <path d={segs.join(' ')} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" />
        {pts.map((p, i) => {
          const r = get(p);
          return r.n ? <circle cx={x(i)} cy={y(pct(r))} r={Math.min(5, 1.5 + Math.sqrt(r.n) / 2)} fill={color}><title>{`${r.ok}/${r.n}`}</title></circle> : null;
        })}
      </g>
    );
  };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="세션별 정확도 추이">
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="rgba(160,180,255,0.12)" />
          <text x={L - 4} y={y(v) + 3} text-anchor="end">{`${v * 100}`}</text>
        </g>
      ))}
      <text x={L} y={H - 6}>처음</text>
      <text x={W - R} y={H - 6} text-anchor="end">최근</text>
      {line((p) => p.random, TREND_COLORS.random)}
      {line((p) => p.weakRandom, TREND_COLORS.weakR)}
      {line((p) => p.weakBiased, TREND_COLORS.weakB)}
    </svg>
  );
}

/** A rate with its 95% range: the lighter band is where the true value may be. */
export function Bars({ rows }: { rows: { k: string; r: Rate }[] }) {
  return (
    <div style={{ display: 'grid', gap: '6px' }}>
      {rows.map(({ k, r }) => {
        const [lo, hi] = wilson(r.ok, r.n);
        return (
          <div class={r.n < 8 ? 'dim' : ''}>
            <div class="spread small">
              <span>{k}</span>
              <span class="muted">
                {fmt(pct(r))}
                {r.n > 0 && r.n < 200 ? ` (${Math.round(lo * 100)}–${Math.round(hi * 100)})` : ''} · {r.n}
              </span>
            </div>
            <div class="bar">
              <span style={{ width: `${(pct(r) || 0) * 100}%` }} />
              {r.n > 0 && <i style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export const STAGE_NAMES: Record<Stage, string> = {
  solid: '바로 들림',
  slow: '따져서 맞힘',
  confused: '특정 음과 혼동',
  learning: '익히는 중',
  weak: '불안정',
  sparse: '표본 부족',
};

/** The stage colours with their names; anything else the legend says comes after them. */
export function StageLegend({ names, children }: { names: Record<Stage, string>; children?: ComponentChildren }) {
  return (
    <div class="legend">
      {(['solid', 'slow', 'learning', 'confused', 'weak'] as const).map((s) => (
        <span>
          <span class={`mtile ${s}`} style={{ display: 'inline-block', width: '12px', height: '12px', padding: 0, verticalAlign: '-2px', marginRight: '5px' }} />
          {names[s]}
        </span>
      ))}
      {children}
    </div>
  );
}
