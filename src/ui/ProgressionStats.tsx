// The 진행 tab of the stats page: how each chord of the key is heard, what it is taken for, and
// whether the way the root moves or the place in the line matters.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { allProgressionTrials, type ProgressionTrialRec } from '../data/db';
import { analyzeProgressions, progressionHits, type FunctionRow } from '../adaptive/progression';
import { nightPoints, pct } from '../adaptive/stats';
import { familyOf, numeralOf } from '../music/progression';
import type { Mode } from '../music/theory';
import { Bars, STAGE_NAMES, StageLegend, Trend, fmt, sec, timbreName } from './statsParts';
import './progression.css';

const NAMES = { ...STAGE_NAMES, confused: '특정 화음과 혼동' };
const MODES: readonly [Mode, string][] = [
  ['major', '장조'],
  ['minor', '단조'],
];

/** Trials whose previous question in the same session was selected the same way. */
function cleanOnly(trials: ProgressionTrialRec[]): ProgressionTrialRec[] {
  const at = new Map(trials.map((t) => [`${t.sessionId}:${t.index}`, t]));
  return trials.filter((t) => at.get(`${t.sessionId}:${t.index - 1}`)?.selection === t.selection);
}

function Confusions({ mode, rows }: { mode: Mode; rows: FunctionRow[] }) {
  const columns = [...new Set(rows.flatMap((r) => [r.root, ...r.answers.keys()]))].sort((a, b) => a - b);
  const unsure = rows.some((r) => r.unsure > 0);
  return (
    <div class="scroll-x">
      <table class="grid">
        <thead>
          <tr>
            <th />
            {columns.map((c) => (
              <th class="num">{numeralOf(mode, c)}</th>
            ))}
            {unsure && <th>?</th>}
            <th>정답률</th>
            <th>오경보</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr>
              <th class={`num fam ${familyOf(mode, r.root)}`}>{numeralOf(mode, r.root)}</th>
              {columns.map((c) => {
                const v = r.answers.get(c) ?? 0;
                const share = r.n ? v / r.n : 0;
                return <td style={{ background: v ? (c === r.root ? `rgba(246,215,122,${share * 0.6})` : `rgba(255,143,163,${share * 0.9})`) : undefined }}>{v || ''}</td>;
              })}
              {unsure && <td style={{ background: r.unsure ? `rgba(143,199,255,${(r.unsure / r.n) * 0.6})` : undefined }}>{r.unsure || ''}</td>}
              <td class={r.n < 8 ? 'dim' : ''}>
                {fmt(r.hit)} <span class="muted">· {r.n}</span>
              </td>
              <td class="muted">{fmt(r.fa)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProgressionStats({ clean }: { clean: boolean }) {
  const [all, setAll] = useState<ProgressionTrialRec[] | null>(null);
  useEffect(() => {
    allProgressionTrials()
      .then(setAll)
      .catch(() => setAll([]));
  }, []);
  const trials = useMemo(() => (all ? (clean ? cleanOnly(all) : all) : null), [all, clean]);
  const a = useMemo(() => (trials ? analyzeProgressions(trials) : null), [trials]);
  const points = useMemo(() => (trials ? nightPoints(trials, progressionHits) : []), [trials]);

  if (!a) return <p class="muted">불러오는 중…</p>;
  if (!a.count) return <p class="muted">아직 기록이 없어요. 몇 문제 풀고 오면 여기에 쌓입니다.</p>;

  const modes = MODES.map(([mode, name]) => ({ mode, name, rows: a.rows.filter((r) => r.mode === mode) })).filter((m) => m.rows.length);
  const groups = [
    {
      name: '베이스가 움직인 폭',
      rows: [
        { k: '4도·5도 (IV→I, V→I)', r: a.motion.fourth },
        { k: '3도 (I→vi)', r: a.motion.third },
        { k: '2도 (IV→V, V→vi)', r: a.motion.step },
      ],
    },
    { name: '몇 번째 화음', rows: a.place.map((r, i) => ({ k: `${i + 1}번째`, r })) },
    {
      name: '맥락을 들은 뒤',
      rows: [
        { k: '맥락 바로 뒤', r: a.sinceKey[0] },
        { k: '1–2문제 뒤', r: a.sinceKey[1] },
        { k: '3문제 뒤부터', r: a.sinceKey[2] },
      ],
    },
    { name: '소리', rows: a.timbre.map((x) => ({ k: timbreName(x.k), r: x.r })) },
  ].filter((g) => g.rows.filter((x) => x.r.n > 0).length >= 2);

  return (
    <>
      <div class="tiles">
        <div class="tile">
          <div class="v">{a.chords}</div>
          <div class="k">화음 · {a.count}문제</div>
        </div>
        <div class="tile">
          <div class="v">{fmt(pct(a.overall.random))}</div>
          <div class="k">랜덤 정확도</div>
        </div>
        <div class="tile">
          <div class="v">{fmt(pct(a.whole))}</div>
          <div class="k">통째로 맞힘</div>
        </div>
      </div>
      {a.aided > 0 && <p class="muted small">힌트를 쓴 {a.aided}문제는 맞혀도 정답으로 세지 않았어요.</p>}

      <div class="card">
        <h2>화음별 숙련 단계</h2>
        {modes.map(({ mode, name, rows }) => (
          <>
            <h3>{name}</h3>
            <div class="mastery">
              {rows.map((r) => (
                <div class={`mtile ${r.stage}`} title={`${NAMES[r.stage]} · ${r.n}번 · ${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`}>
                  <div class="d num">{numeralOf(mode, r.root)}</div>
                  <div class="h">{r.stage === 'sparse' ? `${r.n}번` : fmt(r.hit)}</div>
                  <div class="x">
                    {r.stage === 'confused' && r.top
                      ? `→ ${numeralOf(mode, r.top.answer)}`
                      : r.stage === 'sparse'
                        ? ' '
                        : r.stage === 'solid' || r.stage === 'slow'
                          ? sec(r.medianRt)
                          : `${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}`}
                  </div>
                </div>
              ))}
            </div>
          </>
        ))}
        <p class="muted small">시간은 그 화음이 울리기 시작한 때부터 {sec(a.fastMs)} 안이면 바로 들린 것으로 봐요. 흐린 칸은 아직 6번이 안 된 화음이에요.</p>
        <StageLegend names={NAMES} />
      </div>

      <div class="card">
        <h2>혼동 행렬</h2>
        <p class="muted small">
          행 = 울린 화음, 열 = 고른 답{a.rows.some((r) => r.unsure > 0) && ', ? = 모르겠음'}. 같은 색끼리는 하는 일이 비슷해서 헷갈리기 쉬워요. <span class="fam T">파랑</span>은 쉬고, <span class="fam S">보라</span>는 떠나고, <span class="fam D">초록</span>은 돌아가려는 화음이에요.
        </p>
        {modes.map(({ mode, name, rows }) => (
          <>
            <h3>{name}</h3>
            <Confusions mode={mode} rows={rows} />
          </>
        ))}
      </div>

      {groups.length > 0 && (
        <div class="card">
          <h2>조건별 정확도</h2>
          <p class="muted small">밝은 띠는 95% 신뢰 구간이라, 띠가 겹치면 차이가 우연일 수 있어요.</p>
          {groups.map((g) => (
            <>
              <h3>{g.name}</h3>
              <Bars rows={g.rows} />
            </>
          ))}
        </div>
      )}

      {points.length >= 3 && (
        <div class="card">
          <h2>하룻밤씩 본 정확도</h2>
          <p class="muted small">랜덤 출제 문제의 화음만, 힌트 없이 맞힌 비율이에요. 하룻밤은 낮 12시에 바뀌어요.</p>
          <Trend points={points} />
        </div>
      )}
    </>
  );
}
