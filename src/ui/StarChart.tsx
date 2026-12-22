// The star chart of 화음 진행 듣기 (since v0.14): what sounded, drawn as a sky.
//
// Why it exists: the exercise is about unpacking a blurred harmony, and that is easier to grasp
// when it can be seen happening. Time runs to the right and pitch upward, as in a score.
// - Before the answer every chord is the same grey cloud, and only the one sounding glows: the
//   picture must not give away how high a bass lies.
// - After it, each chord is a nebula where its notes lie, tinted by what it does in the key.
// - Unpacked (풀어 듣기), the notes are stars and each line of the music joins its stars into a
//   constellation: the bass in gold, the upper line in blue. Two lines moving against each other
//   are seen as such.
// The small keyboard below, C2 to C6, lights the same notes: that is where the hands go.
import type { ReadonlySignal } from '@preact/signals';
import { TONIC_MIDI } from '../music/progression';
import type { Part } from '../music/unfold';
import { layKeys } from '../session/keyboard';
import type { Score } from '../session/progressionScenes';
import './progression.css';

/** What is sounding now. */
export interface Light {
  chord: number;
  stars: readonly number[];
  upto: number; // the last star that has sounded: the lines are drawn as far as this
}
export const DARK: Light = { chord: -1, stars: [], upto: -1 };

const W = 328;
const TOP = 20;
const SKY = 184;
const KEYS_AT = TOP + SKY + 8;
const KEY_H = 32;
const LOW = 36; // C2
const COUNT = 49; // to C6
const keys = layKeys(COUNT);
const WHITE = W / keys.filter((k) => !k.black).length;

const SPARK = 'M0,-1 Q0.12,-0.12 1,0 Q0.12,0.12 0,1 Q-0.12,0.12 -1,0 Q-0.12,-0.12 0,-1Z';
const CLOUD = [
  [0, 0, 1, 0.62, -12],
  [-0.22, 0.14, 0.72, 0.5, 24],
  [0.24, -0.12, 0.7, 0.46, 8],
] as const;

export function StarChart({ n, sounding, begun, score, light, tonicPc }: {
  n: number; // chords in the question
  sounding: number; // before the answer: the chord sounding now, or -1
  begun: number; // before the answer: chords heard so far
  score: Score | null; // null until answered
  light: ReadonlySignal<Light>;
  tonicPc: number;
}) {
  const { chord, stars: lit, upto } = light.value;
  const midi = (semi: number) => TONIC_MIDI + tonicPc + semi;
  const y = (semi: number) => TOP + ((LOW + COUNT - 1 - midi(semi)) / (COUNT - 1)) * SKY;
  const x = (t: number) => 5 + (t / (score?.length || 1)) * (W - 10);
  const onKeys = new Map<number, string>();
  if (score) {
    if (!score.stars.length && score.chords[chord]) for (const s of score.chords[chord].notes) onKeys.set(midi(s) - LOW, score.chords[chord].look);
    for (const i of lit) if (score.stars[i]) onKeys.set(midi(score.stars[i].semi) - LOW, score.stars[i].part);
  }
  const line = (part: Part, last: number) => {
    let d = '';
    score!.stars.forEach((s, i) => {
      if (s.part === part && i <= last) d += `${d ? 'L' : 'M'}${x(s.t).toFixed(1)},${y(s.semi).toFixed(1)}`;
    });
    return d;
  };
  const unpacked = !!score?.stars.length;
  return (
    <svg class={`chart ${unpacked ? 'unpacked' : ''}`} viewBox={`0 0 ${W} ${KEYS_AT + KEY_H + 1}`} aria-hidden="true">
      <defs>
        {(['veil', 'T', 'S', 'D', 'wrong', 'bass', 'upper'] as const).map((id) => (
          <radialGradient id={`neb-${id}`} class={`neb-${id}`}>
            <stop offset="0" stop-opacity="0.8" />
            <stop offset="0.4" stop-opacity="0.32" />
            <stop offset="1" stop-opacity="0" />
          </radialGradient>
        ))}
      </defs>

      {!score &&
        Array.from({ length: n }, (_, i) => {
          const w = W / n;
          return (
            <g key={`veil${i}`} class={`cloud ${i === sounding ? 'on' : i < begun ? 'heard' : ''}`} transform={`translate(${(i + 0.5) * w},${TOP + SKY / 2})`}>
              {CLOUD.map(([dx, dy, rx, ry, turn]) => (
                <ellipse cx={dx * w * 0.5} cy={dy * 90} rx={rx * Math.min(w * 0.6, 70)} ry={ry * 74} transform={`rotate(${turn})`} fill="url(#neb-veil)" />
              ))}
            </g>
          );
        })}

      {score?.chords.map((c, i) => {
        const [a, b] = [x(c.from), x(c.to)];
        return (
          <g key={`chord${i}`} class={`cloud known ${i === chord ? 'on' : ''}`}>
            {c.notes.map((s) => (
              <ellipse cx={(a + b) / 2} cy={y(s)} rx={Math.min(66, (b - a) * 0.66)} ry={17} fill={`url(#neb-${c.look})`} />
            ))}
            <text class={`num ${c.look} ${c.tail ? 'tail' : ''}`} x={(a + b) / 2} y={13} text-anchor="middle">
              {c.label}
            </text>
          </g>
        );
      })}

      {unpacked &&
        (['bass', 'upper'] as const).map((part) => (
          <g key={part} class={`voice ${part}`}>
            <path d={line(part, Infinity)} class="far" />
            <path d={line(part, upto)} class="near" />
          </g>
        ))}
      {score?.stars.map((s, i) => {
        const on = lit.includes(i);
        const [cx, cy] = [x(s.t), y(s.semi)];
        return (
          <g key={`star${i}`} class={`star ${s.part} ${on ? 'on' : i <= upto ? 'past' : ''}`} transform={`translate(${cx.toFixed(1)},${cy.toFixed(1)})`}>
            {on && <circle r="13" fill={`url(#neb-${s.part})`} />}
            {on ? <path d={SPARK} transform="scale(7.5)" /> : <circle r={i <= upto ? 2.2 : 1.7} />}
            {on && s.name && (
              // under a bass star, unless the keyboard is there
              <text y={s.part === 'bass' && cy < TOP + SKY - 14 ? 19 : -11} text-anchor="middle">
                {s.name}
              </text>
            )}
          </g>
        );
      })}

      <g transform={`translate(0,${KEYS_AT})`}>
        {[false, true].map((black) =>
          keys
            .filter((k) => k.black === black)
            .map((k) => (
              <rect
                key={`key${k.key}`}
                class={`mini ${black ? 'black' : 'white'} ${onKeys.has(k.key) ? `lit ${onKeys.get(k.key)}` : ''}`}
                x={k.left * WHITE + 0.4}
                y={0}
                width={k.width * WHITE - 0.8}
                height={black ? KEY_H * 0.62 : KEY_H}
                rx={1.6}
              />
            )),
        )}
        {/* do, once the answer is out: a landmark for finding the notes on a real keyboard */}
        {score && keys.filter((k) => k.key % 12 === tonicPc).map((k) => <circle key={`do${k.key}`} class="do" cx={(k.left + k.width / 2) * WHITE} cy={k.black ? KEY_H * 0.62 - 4 : KEY_H - 4.5} r="1.9" />)}
      </g>
    </svg>
  );
}
