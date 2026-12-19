import { useEffect, useRef } from 'preact/hooks';
import { KEYBOARD_LOW, WHITE_KEYS, pianoKeys } from '../session/keyboard';
import { NOTE_NAMES } from '../music/theory';

export interface PianoMark {
  cls: 'good' | 'half' | 'bad' | 'reveal' | 'mine' | 'lit' | 'do';
  name?: string; // shown on the key, only after the answer
}

const OCTAVES = ['▾ 낮은 옥타브', '가운데 옥타브', '높은 옥타브 ▴'];

/**
 * Three octaves of piano keys, C3 to B5, swiped sideways; opens on the middle octave (C4-B4).
 * The keys carry no names on purpose (session/keyboard.ts says why). Screen readers get them.
 */
export function PianoPad({
  onKey,
  marks,
  disabled = false,
  show = null,
  resetKey,
}: {
  onKey: (key: number) => void; // 0 = C3
  marks: Map<number, PianoMark>;
  disabled?: boolean; // ignores touches; not dimmed, because do glows on it meanwhile
  show?: number | null; // a key to bring into view (only ever after the answer)
  resetKey?: unknown; // changes with each question: back to the middle octave
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const white = () => scroller.current!.scrollWidth / WHITE_KEYS;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = WHITE_KEYS / 2 * white() - el.clientWidth / 2;
  }, [resetKey]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || show === null) return;
    const k = pianoKeys[show];
    if (!k) return;
    const [from, to] = [k.left * white(), (k.left + k.width) * white()];
    if (from >= el.scrollLeft && to <= el.scrollLeft + el.clientWidth) return;
    el.scrollTo({ left: (from + to) / 2 - el.clientWidth / 2, behavior: 'smooth' });
  }, [show]);

  const pct = (x: number) => `${(100 * x) / WHITE_KEYS}%`;
  return (
    <div class="piano" ref={scroller}>
      <div class="piano-in">
        <div class="piano-octs" aria-hidden="true">
          {OCTAVES.map((name) => (
            <span>{name}</span>
          ))}
        </div>
        <div class="piano-keys">
          {pianoKeys.map(({ key, black, left, width }) => {
            const m = marks.get(key);
            return (
              <button
                key={key}
                class={`pkey ${black ? 'black' : 'white'} ${m?.cls ?? ''}`}
                style={{ left: pct(left), width: pct(width) }}
                aria-disabled={disabled}
                aria-label={`${NOTE_NAMES[key % 12]}${Math.floor((KEYBOARD_LOW + key) / 12) - 1}`}
                // on click, not on touch-down: a swipe that starts on a key must scroll
                onClick={() => !disabled && onKey(key)}
              >
                {m?.name && <span>{m.name}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
