import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { KEYBOARD_LOW, WHITE_KEYS, pianoKeys } from '../session/keyboard';
import { NOTE_NAMES } from '../music/theory';

export interface PianoMark {
  cls: 'good' | 'half' | 'bad' | 'reveal' | 'mine' | 'lit' | 'do';
  name?: string; // shown on the key, only after the answer
}

const OCTAVES = ['▾ 낮은 옥타브', '가운데 옥타브', '높은 옥타브 ▴'];

/**
 * Three octaves of piano keys, C3 to B5, swiped sideways. Opens on the middle octave (C4-B4) and
 * then stays where the user swiped it: going back to the middle at every question made them find
 * their place again each time. Each octave has its own tint, since with no names on the keys
 * nothing else tells which octave is in view.
 * The keys carry no names on purpose (session/keyboard.ts says why). Screen readers get them.
 */
export function PianoPad({
  onKey,
  marks,
  disabled = false,
  show = null,
  question,
}: {
  onKey: (key: number) => void; // 0 = C3
  marks: Map<number, PianoMark>;
  disabled?: boolean; // ignores touches; not dimmed, because do glows on it meanwhile
  show?: number | null; // a key to bring into view (only ever after the answer)
  question?: unknown; // changes with each question: undoes the scrolling done by `show`
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const own = useRef<number | null>(null); // the user's own position, while `show` has moved the view
  const white = () => scroller.current!.scrollWidth / WHITE_KEYS;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = (WHITE_KEYS / 2) * white() - el.clientWidth / 2;
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (el && own.current !== null) el.scrollTo({ left: own.current, behavior: 'instant' });
    own.current = null;
  }, [question]);
  const swiped = () => {
    own.current = null; // a swipe after the answer sets a new position to keep
  };
  useEffect(() => {
    const el = scroller.current;
    if (!el || show === null) return;
    const k = pianoKeys[show];
    if (!k) return;
    const [from, to] = [k.left * white(), (k.left + k.width) * white()];
    if (from >= el.scrollLeft && to <= el.scrollLeft + el.clientWidth) return;
    own.current ??= el.scrollLeft;
    el.scrollTo({ left: (from + to) / 2 - el.clientWidth / 2, behavior: 'smooth' });
  }, [show]);

  const pct = (x: number) => `${(100 * x) / WHITE_KEYS}%`;
  return (
    <div class="piano" ref={scroller} onTouchMove={swiped} onWheel={swiped}>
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
                class={`pkey ${black ? 'black' : 'white'} o${Math.floor(key / 12)} ${m?.cls ?? ''}`}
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
