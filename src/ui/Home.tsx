import { go } from './App';
import { settings, patch, type ExerciseSettings } from '../settings';
import type { DegreePreset, Mode } from '../music/theory';
import type { ExerciseKind } from '../data/db';
import { audio } from '../audio/engine';

const PRESETS: { id: DegreePreset; name: string }[] = [
  { id: 'triad', name: '1·3·5' },
  { id: 'diatonic', name: '다이아토닉' },
  { id: 'chromatic', name: '크로매틱' },
];

const MODES: { id: Mode; name: string }[] = [
  { id: 'major', name: '장조' },
  { id: 'minor', name: '단조' },
];

function ModeChips({
  modes,
  onToggle,
}: {
  modes: Mode[];
  onToggle: (m: Mode) => void;
}) {
  return (
    <div class="row">
      {MODES.map((m) => (
        <button class={`chip ${modes.includes(m.id) ? 'on' : ''}`} onClick={() => onToggle(m.id)}>
          {m.name}
        </button>
      ))}
    </div>
  );
}

function toggleModeList(cur: Mode[], m: Mode): Mode[] {
  const next = cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m];
  return next.length ? next : [m];
}

function ExerciseOptions({ which }: { which: 'single' | 'dictation' }) {
  const ex: ExerciseSettings = settings.value[which];
  const d = settings.value.dictation;
  const g = d.grammar;

  const setGrammarStage = (stage: 0 | 1 | 2 | 3) =>
    patch((s) => {
      if (stage === 0) {
        s.dictation.grammar.enabled = false;
      } else {
        s.dictation.preset = 'chromatic';
        s.dictation.grammar.enabled = true;
        s.dictation.grammar.stage = stage;
        s.dictation.grammar.maxChromaticNotes = stage === 1 ? 1 : 2;
        s.dictation.grammar.maxKeyRank = stage === 1 ? 1 : stage === 2 ? 2 : 4;
        if (stage === 1) s.dictation.length = Math.max(4, Math.min(5, s.dictation.length < 4 ? 5 : s.dictation.length));
        if (stage === 2) s.dictation.length = Math.max(4, Math.min(5, s.dictation.length));
        if (stage === 3) s.dictation.length = Math.max(3, Math.min(4, s.dictation.length));
      }
    });

  return (
    <>
      <div class="row">
        {PRESETS.map((p) => (
          <button
            class={`chip ${ex.preset === p.id ? 'on' : ''}`}
            onClick={() =>
              patch((s) => {
                s[which].preset = p.id;
                if (which === 'dictation' && p.id !== 'chromatic') s.dictation.grammar.enabled = false;
              })
            }
          >
            {p.name}
          </button>
        ))}
      </div>
      <ModeChips modes={ex.modes} onToggle={(m) => patch((s) => (s[which].modes = toggleModeList(s[which].modes, m)))} />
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
        <>
          <div class="row">
            <span class="muted small">선율 문법</span>
            {(
              [
                [0, '자유 선율'],
                [1, 'S1 샌드위치'],
                [2, 'S2 클리셰'],
                [3, 'S3 무앵커'],
              ] as const
            ).map(([st, label]) => {
              const active = st === 0 ? !g.enabled : g.enabled && g.stage === st;
              return (
                <button class={`chip ${active ? 'on' : ''}`} onClick={() => setGrammarStage(st)}>
                  {label}
                </button>
              );
            })}
          </div>
          {!g.enabled && (
            <div class="row">
              <span class="muted small">조성 선명도</span>
              {(
                [
                  [0, '기본'],
                  [0.6, '섞기 60%'],
                  [1, '선명만'],
                ] as const
              ).map(([share, label]) => (
                <button
                  class={`chip ${Math.abs((d.clearKeyShare ?? 0) - share) < 0.05 ? 'on' : ''}`}
                  onClick={() => patch((s) => (s.dictation.clearKeyShare = share))}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div class="row">
            <button
              class={`chip ${g.contextDecayBlock ? 'on' : ''}`}
              onClick={() => patch((s) => (s.dictation.grammar.contextDecayBlock = !s.dictation.grammar.contextDecayBlock))}
            >
              6문제 무맥락 블록
            </button>
            <button class={`chip ${d.octave ? 'on' : ''}`} onClick={() => patch((s) => (s.dictation.octave = !s.dictation.octave))}>
              옥타브까지 답하기
            </button>
          </div>
          <div class="row">
            <span class="muted small">음 개수</span>
            {[2, 3, 4, 5, 6, 8].map((n) => {
              const allowed = !g.enabled || (g.stage === 3 ? n === 3 || n === 4 : n === 4 || n === 5);
              return (
                <button
                  class={`chip ${d.length === n ? 'on' : ''}`}
                  disabled={!allowed}
                  onClick={() => allowed && patch((s) => (s.dictation.length = n))}
                >
                  {n}
                </button>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

export function Home() {
  const s = settings.value;
  const start = (r: ExerciseKind) => {
    audio(); // unlock audio inside the tap
    go(r);
  };
  return (
    <div class="page">
      <div class="brand">
        <span class="star">✦</span>
        <div>
          <h1>Stellar Ear</h1>
          <div class="sub">기능 청음 · 다성부 내청 · 화성 패드 분해</div>
        </div>
      </div>

      <div class="card">
        <div class="spread">
          <h2>개별 음 맞추기</h2>
          <span class="muted small">맥락 → 한 음 → 몇 도?</span>
        </div>
        <ExerciseOptions which="single" />
        <button class="primary" onClick={() => start('single')}>
          시작
        </button>
      </div>

      <div class="card">
        <div class="spread">
          <h2>멜로딕 딕테이션</h2>
          <span class="muted small">단선율 · 샌드위치 문법 · 패리티</span>
        </div>
        <ExerciseOptions which="dictation" />
        <button class="primary" onClick={() => start('dictation')}>
          시작
        </button>
      </div>

      <h3 style={{ padding: '4px 2px 0' }}>다성부 내청 · 화성 패드 분해</h3>

      <div class="card">
        <div class="spread">
          <h2>2성부 외성 대위</h2>
          <span class="muted small">저음 선점 · 소프라노+베이스 분리</span>
        </div>
        <ModeChips modes={s.poly2.modes} onToggle={(m) => patch((x) => (x.poly2.modes = toggleModeList(x.poly2.modes, m)))} />
        <div class="row">
          {(
            [
              [1, '1단계: 플루트+피아노 1:1'],
              [2, '2단계: 동일 피아노 대위'],
            ] as const
          ).map(([st, label]) => (
            <button class={`chip ${s.poly2.stage === st ? 'on' : ''}`} onClick={() => patch((x) => (x.poly2.stage = st))}>
              {label}
            </button>
          ))}
        </div>
        <div class="row">
          <span class="muted small">길이</span>
          {([2, 3] as const).map((len) => (
            <button class={`chip ${s.poly2.length === len ? 'on' : ''}`} onClick={() => patch((x) => (x.poly2.length = len))}>
              {len}박
            </button>
          ))}
          <button
            class={`chip ${s.poly2.singlePlayStrict ? 'on' : ''}`}
            onClick={() => patch((x) => (x.poly2.singlePlayStrict = !x.poly2.singlePlayStrict))}
          >
            1회 청취 원칙
          </button>
        </div>
        <button class="primary" onClick={() => start('poly2')}>
          시작
        </button>
      </div>

      <div class="card">
        <div class="spread">
          <h2>화성 패드 분해</h2>
          <span class="muted small">현악 패드 → 베이스·기능 & 4음 아르페지오</span>
        </div>
        <ModeChips modes={s.pad.modes} onToggle={(m) => patch((x) => (x.pad.modes = toggleModeList(x.pad.modes, m)))} />
        <div class="row">
          {(
            [
              [1, '1단계: 베이스 + 화음 기능'],
              [2, '2단계: + 4음 아르페지오 분해'],
            ] as const
          ).map(([tr, label]) => (
            <button class={`chip ${s.pad.tier === tr ? 'on' : ''}`} onClick={() => patch((x) => (x.pad.tier = tr))}>
              {label}
            </button>
          ))}
        </div>
        <div class="row">
          <button
            class={`chip ${!s.pad.includeSecondary ? 'on' : ''}`}
            onClick={() => patch((x) => (x.pad.includeSecondary = false))}
          >
            다이아토닉 7화음만
          </button>
          <button
            class={`chip ${s.pad.includeSecondary ? 'on' : ''}`}
            onClick={() => patch((x) => (x.pad.includeSecondary = true))}
          >
            + 부속·차용 (V7/vi, ivm6, ♭VII7)
          </button>
        </div>
        <button class="primary" onClick={() => start('pad')}>
          시작
        </button>
      </div>

      <div class="card">
        <div class="spread">
          <h2>내성 가이드톤 추적</h2>
          <span class="muted small">연속 패드 속 반음계 내성 실핏줄</span>
        </div>
        <ModeChips modes={s.guidetone.modes} onToggle={(m) => patch((x) => (x.guidetone.modes = toggleModeList(x.guidetone.modes, m)))} />
        <div class="row">
          <span class="muted small">화음 수</span>
          {([3, 4] as const).map((len) => (
            <button class={`chip ${s.guidetone.length === len ? 'on' : ''}`} onClick={() => patch((x) => (x.guidetone.length = len))}>
              {len}화음 연속
            </button>
          ))}
        </div>
        <button class="primary" onClick={() => start('guidetone')}>
          시작
        </button>
      </div>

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
