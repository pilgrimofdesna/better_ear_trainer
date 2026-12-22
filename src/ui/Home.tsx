import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { go } from './App';
import { settings, patch, type ExerciseSettings } from '../settings';
import type { DegreePreset, Mode } from '../music/theory';
import { CHORD_NAMES } from '../music/chords';
import type { Exercise } from '../data/db';
import { audio } from '../audio/engine';
import { CHORD_CHIPS, PLAY_NAMES, SOUND_NAMES, chordChipOn, chordSummary, dictationSummary, progressionSummary, setName, singleSummary, toggleChordChip } from './homeSummary';
import { freshNight, stars } from './stars';
import './home.css';

const PRESETS: { id: DegreePreset; name: string }[] = [
  { id: 'triad', name: '1·3·5' },
  { id: 'diatonic', name: '다이아토닉' },
  { id: 'chromatic', name: '크로매틱' },
];

const MODES: { id: Mode; name: string }[] = [
  { id: 'major', name: '장조' },
  { id: 'minor', name: '단조' },
];

const KEY_SETS = [
  ['basic', 'C·G·F', 'A·E·D'],
  ['near', '조표 3개까지', '조표 3개까지'],
  ['all', '12조 전체', '12조 전체'],
] as const;
const SHIFTS = [
  ['off', '찐 피아노'],
  ['half', '반반'],
  ['on', '흔들기'],
] as const;

/** How to answer, and what goes with the piano keyboard (shared by both exercises; see session/keyboard.ts). */
function AnswerOptions({ which }: { which: 'single' | 'dictation' }) {
  const ex = settings.value[which];
  const kb = settings.value.keyboard;
  const minorOnly = !ex.modes.includes('major');
  return (
    <>
      <div class="row">
        <span class="muted small">답하기</span>
        {([false, true] as const).map((on) => (
          <button class={`chip ${!!ex.keys === on ? 'on' : ''}`} onClick={() => patch((s) => (s[which].keys = on))}>
            {on ? '건반' : '버튼'}
          </button>
        ))}
        {ex.keys && (
          <button class={`chip ${kb.octave ? 'on' : ''}`} onClick={() => patch((s) => (s.keyboard.octave = !s.keyboard.octave))}>
            옥타브까지
          </button>
        )}
      </div>
      {ex.keys && (
        <>
          <div class="row">
            <span class="muted small">조</span>
            {KEY_SETS.map(([id, major, minor]) => (
              <button class={`chip ${kb.keySet === id ? 'on' : ''}`} onClick={() => patch((s) => (s.keyboard.keySet = id))}>
                {minorOnly ? minor : major}
              </button>
            ))}
          </div>
          <div class="row">
            <span class="muted small">음높이</span>
            {SHIFTS.map(([id, name]) => (
              <button class={`chip ${kb.shift === id ? 'on' : ''}`} onClick={() => patch((s) => (s.keyboard.shift = id))}>
                {name}
              </button>
            ))}
          </div>
          <div class="row">
            <span class="muted small">소리</span>
            {([false, true] as const).map((on) => (
              <button class={`chip ${!!kb.piano === on ? 'on' : ''}`} onClick={() => patch((s) => (s.keyboard.piano = on))}>
                {on ? '피아노' : '음색 섞기'}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function ExerciseOptions({ which }: { which: 'single' | 'dictation' }) {
  const ex: ExerciseSettings = settings.value[which];
  const toggleMode = (m: Mode) =>
    patch((s) => {
      const cur = s[which].modes;
      const next = cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m];
      s[which].modes = next.length ? next : [m];
    });
  return (
    <>
      <AnswerOptions which={which} />
      <div class="row">
        {PRESETS.map((p) => (
          <button class={`chip ${ex.preset === p.id ? 'on' : ''}`} onClick={() => patch((s) => (s[which].preset = p.id))}>
            {p.name}
          </button>
        ))}
      </div>
      <div class="row">
        {MODES.map((m) => (
          <button class={`chip ${ex.modes.includes(m.id) ? 'on' : ''}`} onClick={() => toggleMode(m.id)}>
            {m.name}
          </button>
        ))}
      </div>
      <div class="row">
        <span class="muted small">드론</span>
        {(
          [
            ['off', '끔'],
            ['always', '항상'],
            ['mix', '랜덤 섞기'],
          ] as const
        ).map(([id, name]) => {
          const cur = settings.value[which];
          const mode = cur.drone ? 'always' : cur.droneMix ? 'mix' : 'off';
          return (
            <button
              class={`chip ${mode === id ? 'on' : ''}`}
              onClick={() =>
                patch((s) => {
                  s[which].drone = id === 'always';
                  s[which].droneMix = id === 'mix';
                })
              }
            >
              {name}
            </button>
          );
        })}
      </div>
      {which === 'dictation' && !ex.keys && (
        <div class="row">
          <button class={`chip ${settings.value.dictation.octave ? 'on' : ''}`} onClick={() => patch((s) => (s.dictation.octave = !s.dictation.octave))}>
            옥타브까지 답하기
          </button>
        </div>
      )}
      {which === 'dictation' && (
        <div class="row">
          <span class="muted small">음 개수</span>
          {[2, 3, 4, 5, 6, 8].map((n) => (
            <button class={`chip ${settings.value.dictation.length === n ? 'on' : ''}`} onClick={() => patch((s) => (s.dictation.length = n))}>
              {n}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

const PLAYS = ['block', 'arp', 'mix'] as const;

function ChordOptions() {
  const c = settings.value.chord;
  return (
    <>
      <div class="row">
        {CHORD_CHIPS.map((chip) => (
          <button class={`chip ${chordChipOn(c.qualities, chip) ? 'on' : ''}`} onClick={() => patch((s) => (s.chord.qualities = toggleChordChip(s.chord.qualities, chip)))}>
            {CHORD_NAMES[chip]}
          </button>
        ))}
      </div>
      <div class="row">
        <button class={`chip ${c.inversions ? 'on' : ''}`} onClick={() => patch((s) => (s.chord.inversions = !s.chord.inversions))}>
          자리바꿈 포함
        </button>
      </div>
      <div class="row">
        <span class="muted small">들려주기</span>
        {PLAYS.map((id) => (
          <button class={`chip ${c.play === id ? 'on' : ''}`} onClick={() => patch((s) => (s.chord.play = id))}>
            {PLAY_NAMES[id]}
          </button>
        ))}
      </div>
    </>
  );
}

const SETS = ['three', 'four', 'six'] as const;
const SOUNDS = ['mix', 'piano', 'pad', 'strings'] as const;

function ProgressionOptions() {
  const p = settings.value.progression;
  const toggleMode = (m: Mode) =>
    patch((s) => {
      const cur = s.progression.modes;
      const next = cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m];
      s.progression.modes = next.length ? next : [m];
    });
  return (
    <>
      <div class="row">
        {SETS.map((id) => (
          <button class={`chip num ${p.set === id ? 'on' : ''}`} onClick={() => patch((s) => (s.progression.set = id))}>
            {setName(id, p.modes)}
          </button>
        ))}
      </div>
      <div class="row">
        {MODES.map((m) => (
          <button class={`chip ${p.modes.includes(m.id) ? 'on' : ''}`} onClick={() => toggleMode(m.id)}>
            {m.name}
          </button>
        ))}
      </div>
      <div class="row">
        <span class="muted small">화음 개수</span>
        {[1, 2, 3, 4].map((n) => (
          <button class={`chip ${p.length === n ? 'on' : ''}`} onClick={() => patch((s) => (s.progression.length = n))}>
            {n}
          </button>
        ))}
      </div>
      <div class="row">
        <span class="muted small">소리</span>
        {SOUNDS.map((id) => (
          <button class={`chip ${p.sound === id ? 'on' : ''}`} onClick={() => patch((s) => (s.progression.sound = id))}>
            {SOUND_NAMES[id]}
          </button>
        ))}
      </div>
      <div class="row">
        <button class={`chip ${p.unfold ? 'on' : ''}`} onClick={() => patch((s) => (s.progression.unfold = !s.progression.unfold))}>
          맞히면 풀어서 들려주기
        </button>
      </div>
    </>
  );
}

/**
 * One exercise on Home: the title with 시작 beside it, then one line that says the options
 * in play. That line is a button; it opens the option chips under it, in one card at a time.
 */
function Launcher({ which, title, summary, children }: { which: Exercise; title: string; summary: string; children: ComponentChildren }) {
  const open = settings.value.homeOpen === which; // undefined in settings saved before v0.11: every card closed
  const exam = !!settings.value.exam;
  const optionsId = `home-options-${which}`;
  const start = () => {
    audio(); // unlock audio inside the tap
    go(which);
  };
  return (
    <div class="card launcher">
      <div class="spread">
        <h2>{title}</h2>
        <button class="primary" aria-label={`${title} ${exam ? '시험 ' : ''}시작`} onClick={start}>
          {exam ? '시험 시작' : '시작'}
        </button>
      </div>
      <button
        class="launch-summary"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={optionsId}
        onClick={() => patch((s) => (s.homeOpen = s.homeOpen === which ? null : which))}
      >
        <span class="line">{summary}</span>
        <span class="caret" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>
      <div id={optionsId} class="launch-opts" hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

/**
 * 연습 or 시험, for whichever exercise is started next. An exam says nothing about the
 * answers and asks only random questions (session/exam.ts has the whole list).
 */
function ModeSwitch() {
  const exam = !!settings.value.exam;
  return (
    <div class="mode-switch">
      <div class="row" role="group" aria-label="풀이 방식">
        <button class={`chip ${exam ? '' : 'on'}`} aria-pressed={exam ? 'false' : 'true'} onClick={() => patch((s) => (s.exam = false))}>
          연습
        </button>
        <button class={`chip ${exam ? 'on' : ''}`} aria-pressed={exam ? 'true' : 'false'} onClick={() => patch((s) => (s.exam = true))}>
          시험
        </button>
      </div>
      {/* two lines either way, so the cards below stay put when the mode changes */}
      <p class="muted small">
        {exam ? '정답도, 맞았는지도 알려 주지 않아요.' : '답하면 정답을 알려 주고,'}
        <br />
        {exam ? '힌트 없이 모두 랜덤으로 나와요.' : '약점을 골라 더 자주 내요.'}
      </p>
    </div>
  );
}

/** What the galaxy behind the page is made of (ui/galaxy.ts); before the first star, what the app is for. */
function Subtitle() {
  const n = stars.value;
  useEffect(freshNight, []);
  if (!n?.all) return <div class="sub">기능 청음 · 조성 안에서 음의 자리를 듣기</div>;
  return (
    <div class="sub">
      맞힌 음마다 별 하나 · <b>{n.all.toLocaleString('ko-KR')}개</b>
      {n.tonight > 0 && <span class="tonight"> 오늘 밤 +{n.tonight.toLocaleString('ko-KR')}</span>}
    </div>
  );
}

export function Home() {
  const s = settings.value;
  return (
    <div class="page">
      <div class="brand">
        <span class="star">✦</span>
        <div>
          <h1>Stellar Ear</h1>
          <Subtitle />
        </div>
      </div>

      <ModeSwitch />

      <Launcher which="single" title="개별 음 맞추기" summary={singleSummary(s)}>
        <ExerciseOptions which="single" />
      </Launcher>
      <Launcher which="dictation" title="멜로딕 딕테이션" summary={dictationSummary(s)}>
        <ExerciseOptions which="dictation" />
      </Launcher>
      <Launcher which="chord" title="코드 성질 맞추기" summary={chordSummary(s)}>
        <ChordOptions />
      </Launcher>
      <Launcher which="progression" title="화음 진행 듣기" summary={progressionSummary(s)}>
        <ProgressionOptions />
      </Launcher>

      <div class="row">
        <button class="grow" onClick={() => go('stats')}>
          기록과 분석
        </button>
        <button class="grow" onClick={() => go('settings')}>
          설정
        </button>
      </div>
    </div>
  );
}
