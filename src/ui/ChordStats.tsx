// The chord tab of the stats page: how each chord quality is heard, what it is taken for,
// and whether the conditions around it (inversion, playback, register, timbre) matter.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { allChordTrials, type ChordTrialRec } from '../data/db';
import { analyzeChords, chordOk, isRightFor } from '../adaptive/chord';
import { pct, type Rate, type SessionPoint } from '../adaptive/stats';
import { CHORD_NAMES, SHAPE_NAMES } from '../music/chords';
import { Bars, STAGE_NAMES, StageLegend, Trend, fmt, sec, timbreName } from './statsParts';

const NONE: Rate = { ok: 0, n: 0 };
const NAMES = { ...STAGE_NAMES, confused: '특정 코드와 혼동' };

/** Trials whose previous question in the same session was selected the same way (random after random, weak-spot after weak-spot). */
function cleanOnly(trials: ChordTrialRec[]): ChordTrialRec[] {
  const at = new Map(trials.map((t) => [`${t.sessionId}:${t.index}`, t]));
  return trials.filter((t) => at.get(`${t.sessionId}:${t.index - 1}`)?.selection === t.selection);
}

/** Random-question accuracy per session, oldest first. */
function sessionPoints(trials: ChordTrialRec[]): SessionPoint[] {
  const by = new Map<number, SessionPoint>();
  for (const t of trials) {
    let p = by.get(t.sessionId);
    if (!p) by.set(t.sessionId, (p = { sessionId: t.sessionId, start: t.tSubmit, random: { ok: 0, n: 0 }, weakRandom: NONE, weakBiased: NONE }));
    if (t.selection !== 'random') continue;
    p.random.n++;
    if (chordOk(t)) p.random.ok++;
  }
  return [...by.values()].filter((p) => p.random.n > 0).sort((a, b) => a.start - b.start);
}

export function ChordStats({ clean }: { clean: boolean }) {
  const [all, setAll] = useState<ChordTrialRec[] | null>(null);
  useEffect(() => {
    allChordTrials()
      .then(setAll)
      .catch(() => setAll([]));
  }, []);
  const trials = useMemo(() => (all ? (clean ? cleanOnly(all) : all) : null), [all, clean]);
  const a = useMemo(() => (trials ? analyzeChords(trials) : null), [trials]);
  const points = useMemo(() => (trials ? sessionPoints(trials) : []), [trials]);

  if (!a || !trials) return <p class="muted">불러오는 중…</p>;
  if (!a.count) return <p class="muted">아직 기록이 없어요. 몇 문제 풀고 오면 여기에 쌓입니다.</p>;

  // sus4 and sus2 told apart: how often one was answered as the other
  const split = trials.filter((t) => t.splitSus);
  const s4as2 = split.filter((t) => t.quality === 'sus4' && t.answer === 'sus2').length;
  const s2as4 = split.filter((t) => t.quality === 'sus2' && t.answer === 'sus4').length;
  const nSus4 = split.filter((t) => t.quality === 'sus4').length;
  const nSus2 = split.filter((t) => t.quality === 'sus2').length;

  const groups = [
    { name: '자리바꿈', rows: a.conditions.inversion },
    { name: '들려주기', rows: a.conditions.play },
    { name: '음역', rows: a.conditions.register },
    { name: '음색', rows: a.conditions.timbre.map((x) => ({ ...x, k: timbreName(x.k) })) },
  ].filter((g) => g.rows.filter((x) => x.r.n > 0).length >= 2);

  return (
    <>
      <div class="tiles">
        <div class="tile">
          <div class="v">{a.count}</div>
          <div class="k">문제 · {a.sessions}세션</div>
        </div>
        <div class="tile">
          <div class="v">{fmt(pct(a.overall.random))}</div>
          <div class="k">랜덤 출제 · {a.overall.random.n}</div>
        </div>
        <div class="tile">
          <div class="v">{fmt(pct(a.overall.biased))}</div>
          <div class="k">약점 출제 · {a.overall.biased.n}</div>
        </div>
      </div>
      {a.aided > 0 && <p class="muted small">힌트를 쓴 {a.aided}문제는 맞혀도 정답으로 세지 않았어요.</p>}

      <div class="card">
        <h2>코드별 숙련 단계</h2>
        <div class="mastery">
          {a.rows.map((r) => (
            <div class={`mtile ${r.stage}`} title={`${NAMES[r.stage]} · ${r.n}문제 · ${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`}>
              <div class="d">{r.shape === 'quartal' ? '4도' : SHAPE_NAMES[r.shape]}</div>
              <div class="h">{r.stage === 'sparse' ? `${r.n}문제` : fmt(r.hit)}</div>
              <div class="x">
                {r.stage === 'confused' && r.top
                  ? `→ ${CHORD_NAMES[r.top.answer]}`
                  : r.stage === 'sparse'
                    ? ' '
                    : r.stage === 'solid' || r.stage === 'slow'
                      ? sec(r.medianRt)
                      : `${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}`}
              </div>
            </div>
          ))}
        </div>
        <p class="muted small">
          금색은 빨리 맞히는 코드, 하늘색은 맞히지만 오래 걸리는 코드예요. 빨간 테두리는 특정 코드와 자주 헷갈리는 코드이고 (→ 뒤가 그 답), 흐린 칸은 아직 6문제가 안 된 코드예요. 시간은 코드가 울리기 시작한 때부터 잽니다.
          {a.rows.some((r) => r.shape === 'quartal') && ' 4도는 자리바꿈한 sus가 완전4도 두 개로 쌓인 모양이에요.'}
        </p>
        <StageLegend names={NAMES} />
      </div>

      <div class="card">
        <h2>혼동 행렬</h2>
        <p class="muted small">행 = 울린 코드, 열 = 고른 답</p>
        <div class="scroll-x">
          <table class="grid">
            <thead>
              <tr>
                <th />
                {a.columns.map((c) => (
                  <th>{CHORD_NAMES[c.answer]}</th>
                ))}
                <th>정답률</th>
              </tr>
            </thead>
            <tbody>
              {a.rows.map((row) => (
                <tr>
                  <th>{SHAPE_NAMES[row.shape]}</th>
                  {a.columns.map((c) => {
                    const v = row.answers.get(c.answer) ?? 0;
                    const share = row.n ? v / row.n : 0;
                    const bg = isRightFor(row.shape, c.answer) ? `rgba(246,215,122,${share * 0.6})` : `rgba(255,143,163,${share * 0.9})`;
                    return <td style={{ background: v ? bg : undefined }}>{v || ''}</td>;
                  })}
                  <td class={row.n < 8 ? 'dim' : ''}>
                    {fmt(row.hit)} <span class="muted">· {row.n}</span>
                  </td>
                </tr>
              ))}
              <tr>
                <th>오경보</th>
                {a.columns.map((c) => (
                  <td class={c.offeredNot < 8 ? 'dim muted' : 'muted'} title={`다른 코드가 울렸는데 이 버튼을 누른 비율 · ${c.fa}/${c.offeredNot}`}>
                    {c.offeredNot ? fmt(c.fa / c.offeredNot) : '–'}
                  </td>
                ))}
                <td />
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted small">정답률은 힌트 없이 맞힌 비율이에요. 오경보는 다른 코드가 울렸을 때 그 버튼을 누른 비율로, 높을수록 모를 때 누르는 답이에요.</p>
        {nSus4 + nSus2 > 0 && (
          <p class="small">
            sus4와 sus2를 나눠 답할 때: sus4를 sus2로 {s4as2}/{nSus4}, sus2를 sus4로 {s2as4}/{nSus2}
          </p>
        )}
      </div>

      {groups.length > 0 && (
        <div class="card">
          <h2>조건별 정확도</h2>
          <p class="muted small">코드 성질을 듣고 있다면 자리바꿈, 들려주는 방식, 음역, 음색이 달라도 정확도가 비슷해야 해요. 밝은 띠는 95% 신뢰 구간이라, 띠가 겹치면 차이가 우연일 수 있어요.</p>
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
          <h2>세션별 정확도</h2>
          <p class="muted small">랜덤 출제 문제만, 힌트 없이 맞힌 비율이에요.</p>
          <Trend points={points} />
        </div>
      )}
    </>
  );
}
