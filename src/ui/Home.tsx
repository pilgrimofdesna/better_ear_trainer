import type { ComponentChildren } from 'preact';
import { go } from './App';
import { settings, patch, type ExerciseSettings } from '../settings';
import type { DegreePreset, Mode } from '../music/theory';
import { CHORD_NAMES } from '../music/chords';
import type { Exercise } from '../data/db';
import { audio } from '../audio/engine';
import { CHORD_CHIPS, PLAY_NAMES, chordChipOn, chordSummary, dictationSummary, singleSummary, toggleChordChip } from './homeSummary';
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
      {which === 'dictation' && (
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

/**
 * One exercise on Home: the title with 시작 beside it, then one line that says the options
 * in play. That line is a button; it opens the option chips under it, in one card at a time.
 */
function Launcher({ which, title, summary, children }: { which: Exercise; title: string; summary: string; children: ComponentChildren }) {
  const open = settings.value.homeOpen === which; // undefined in settings saved before v0.11: every card closed
  const optionsId = `home-options-${which}`;
  const start = () => {
    audio(); // unlock audio inside the tap
    go(which);
  };
  return (
    <div class="card launcher">
      <div class="spread">
        <h2>{title}</h2>
        <button class="primary" aria-label={`${title} 시작`} onClick={start}>
          시작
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

export function Home() {
  const s = settings.value;
  return (
    <div class="page">
      <div class="brand">
        <span class="star">✦</span>
        <div>
          <h1>Stellar Ear</h1>
          <div class="sub">기능 청음 · 조성 안에서 음의 자리를 듣기</div>
        </div>
      </div>

      <Launcher which="single" title="개별 음 맞추기" summary={singleSummary(s)}>
        <ExerciseOptions which="single" />
      </Launcher>
      <Launcher which="dictation" title="멜로딕 딕테이션" summary={dictationSummary(s)}>
        <ExerciseOptions which="dictation" />
      </Launcher>
      <Launcher which="chord" title="코드 성질 맞추기" summary={chordSummary(s)}>
        <ChordOptions />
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
