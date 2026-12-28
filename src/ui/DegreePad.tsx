import { useEffect, useRef } from 'preact/hooks';
import { type Mode, labelFor } from '../music/theory';
import { settings } from '../settings';

const OCTAVE_NAMES: Record<number, string> = { [-1]: '▾ 낮은 옥타브', 0: '가운데 (첫 음은 보통 여기)', 1: '높은 옥타브 ▴' };

/**
 * Always all twelve tones, in two rows of six, every one a semitone from the next, as in the
 * mastery map of the statistics. Tones that are never asked are there too and look no different:
 * a note can be heard as one of them (session/heard.ts), and every tone keeps its place whatever
 * the set, the mode and the drone.
 *
 * Up to v0.15 the scale tones stood in one row and the others above the gaps between them, which
 * is the picture of a piano in C. The piano keyboard (session/keyboard.ts) asks for the same
 * degrees in every key, where they lie elsewhere, so that picture taught a wrong place for them
 * (3 is a white key in C and a black one in D). For the same reason no button is darker than
 * another here.
 */
const TONES = Array.from({ length: 12 }, (_, p) => p);

export interface PadMark {
  [pc: number]: 'good' | 'bad' | 'reveal' | undefined;
}

export function DegreePad({
  mode,
  tonicPc,
  onPick,
  marks = {},
  disabled = false,
  octaves,
  resetKey,
  lit = null,
}: {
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
  const dim = { opacity: disabled ? '0.45' : '1', transition: 'opacity 0.15s' };
  const button = (p: number, oct: number) => (
    <button
      key={p}
      class={`deg ${marks[p] ?? ''} ${lit?.pc === p && (!octaves || lit.oct === oct) ? 'lit' : ''}`}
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
  const block = (oct: number, style: Record<string, string> = {}) => (
    <div class="pad flat" style={{ '--n': '6', ...style }}>
      {TONES.map((p) => button(p, oct))}
    </div>
  );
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
  return block(0, dim);
}
