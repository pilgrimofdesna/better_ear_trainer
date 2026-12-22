import { useEffect, useRef } from 'preact/hooks';
import { type Mode, SCALES, labelFor } from '../music/theory';
import { settings } from '../settings';

const OCTAVE_NAMES: Record<number, string> = { [-1]: '▾ 낮은 옥타브', 0: '가운데 (첫 음은 보통 여기)', 1: '높은 옥타브 ▴' };

/**
 * Two-row layout that follows the current mode: the mode's seven scale tones on the bottom
 * row, every other tone on the top row between the scale tone below it and the next one.
 * Each button spans two columns, so a top-row button sits halfway between its neighbours.
 */
export function keyLayout(mode: Mode): Record<number, { col: number; acc: boolean }> {
  const scale = SCALES[mode];
  const out: Record<number, { col: number; acc: boolean }> = {};
  scale.forEach((p, i) => (out[p] = { col: 2 * i + 1, acc: false }));
  for (let p = 0; p < 12; p++) {
    if (scale.includes(p)) continue;
    const below = scale.filter((s) => s < p).length - 1; // index of the scale tone under it
    out[p] = { col: 2 * below + 2, acc: true };
  }
  return out;
}

export interface PadMark {
  [pc: number]: 'good' | 'bad' | 'reveal' | undefined;
}

export function DegreePad({
  choices,
  mode,
  tonicPc,
  onPick,
  marks = {},
  disabled = false,
  octaves,
  resetKey,
  lit = null,
}: {
  choices: number[];
  mode: Mode;
  tonicPc: number;
  onPick: (pc: number, octave: number) => void;
  marks?: PadMark;
  disabled?: boolean; // dimmed and ignoring touches, e.g. while the context plays
  octaves?: number[]; // side-by-side octave blocks to scroll through (e.g. [-1, 0, 1])
  resetKey?: unknown; // changes with each question: scroll back to the middle octave
  lit?: { pc: number; oct: number } | null; // the note sounding now, after the answer
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    const mid = el?.querySelector<HTMLElement>('[data-oct="0"]');
    if (el && mid) el.scrollLeft = mid.offsetLeft - (el.clientWidth - mid.clientWidth) / 2;
  }, [resetKey, !!octaves]);
  const big = settings.value.label ?? 'degree';
  const small = settings.value.smallLabel ?? 'movable0';
  const layout = keyLayout(mode);
  const dim = { opacity: disabled ? '0.45' : '1', transition: 'opacity 0.15s' };
  const button = (p: number, style?: Record<string, string>, oct = 0) => (
    <button
      key={p}
      class={`deg ${layout[p].acc ? 'acc' : ''} ${marks[p] ?? ''} ${lit?.pc === p && (!octaves || lit.oct === oct) ? 'lit' : ''}`}
      style={style}
      aria-disabled={disabled}
      aria-label={labelFor(big, p, mode, tonicPc)}
      // one block: fire on touch-down for accurate response times. Scrolling blocks: on
      // click, so a swipe that starts on a button scrolls instead of answering.
      onPointerDown={
        octaves
          ? undefined
          : (e) => {
              e.preventDefault();
              if (!disabled) onPick(p, 0);
            }
      }
      onClick={octaves ? () => !disabled && onPick(p, oct) : undefined}
    >
      <span>{labelFor(big, p, mode, tonicPc)}</span>
      {small !== 'none' && small !== big && <span class="sol">{labelFor(small, p, mode, tonicPc)}</span>}
    </button>
  );
  const hasAcc = choices.some((p) => layout[p].acc);
  const block = (oct: number) => {
    if (choices.length <= 7 || !hasAcc) {
      return (
        <div class="pad flat" style={{ '--n': String(Math.min(choices.length, 7)) }}>
          {choices.map((p) => button(p, undefined, oct))}
        </div>
      );
    }
    const cols = Math.max(14, ...choices.map((p) => layout[p].col + 1));
    return (
      <div class="pad keys" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {choices.map((p) => button(p, { gridColumn: `${layout[p].col} / span 2`, gridRow: layout[p].acc ? '1' : '2' }, oct))}
      </div>
    );
  };
  if (octaves) {
    return (
      <div class="octaves" ref={scroller} style={dim}>
        {octaves.map((oct) => (
          <div class={`octblock oct${oct < 0 ? 'lo' : oct > 0 ? 'hi' : 'mid'}`} data-oct={oct}>
            <div class="octname">{OCTAVE_NAMES[oct] ?? `${oct > 0 ? '+' : ''}${oct} 옥타브`}</div>
            {block(oct)}
          </div>
        ))}
      </div>
    );
  }
  if (choices.length <= 7 || !hasAcc) {
    return (
      <div class="pad flat" style={{ '--n': String(Math.min(choices.length, 7)), ...dim }}>
        {choices.map((p) => button(p))}
      </div>
    );
  }
  // minor's ♯7 sits past the last scale tone, so the grid may need one extra column
  const cols = Math.max(14, ...choices.map((p) => layout[p].col + 1));
  return (
    <div class="pad keys" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, ...dim }}>
      {choices.map((p) =>
        button(p, { gridColumn: `${layout[p].col} / span 2`, gridRow: layout[p].acc ? '1' : '2' }),
      )}
    </div>
  );
}
