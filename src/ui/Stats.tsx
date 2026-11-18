import { useEffect, useMemo, useState } from 'preact/hooks';
import { go } from './App';
import { allTrials, db, type Exercise, type TrialRec } from '../data/db';
import { analyze, mastery, pct, wilson, type MasteryRow, type Rate, type SessionPoint, type Stage } from '../adaptive/stats';
import { tagMode, withHints } from '../adaptive/model';
import { DEGREE_LABELS, SOLFEGE, labelFor, type Mode } from '../music/theory';
import { TIMBRES } from '../audio/timbres';
import { settings } from '../settings';

const C = { random: '#8fc7ff', weakR: '#f6d77a', weakB: '#c39bff' };

const fmt = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)}초` : '–');
const timbreName = (id: string) => TIMBRES.find((t) => t.id === id)?.name ?? id;
const CONTEXT_NAMES: Record<string, string> = {
  cadence: '카덴스',
  drone: '드론',
  scale: '스케일',
  arpeggio: '아르페지오',
  'scale+tail': '스케일 + V–i',
  'arpeggio+tail': '아르페지오 + V–i',
};
const MODE_NAMES: Record<Mode, string> = { major: '장조', minor: '단조' };

/**
 * Degree name in the user's own naming where that makes sense without a key (numbers or
 * movable do); with no single mode, names that differ by mode fall back to the major-based ones.
 */
function degName(p: number, mode: Mode | null): string {
  const k = settings.value.label;
  if (mode) return labelFor(k === 'do' || k === 'la' ? k : 'degree', p, mode, 0);
  return k === 'do' ? SOLFEGE[p] : DEGREE_LABELS[p];
}

export function patternName(key: string): string {
  const parts = key.split(':');
  // keys carry the mode since v0.9 (deg:M:6); older ones don't (deg:6)
  const mode = parts.length === 3 ? tagMode(parts[1]) : null;
  const [kind, body] = [parts[0], parts[parts.length - 1]];
  const d = (x: string) => degName(+x, mode);
  const pre = mode ? `${MODE_NAMES[mode]} ` : '';
  switch (kind) {
    case 'deg':
      return `${pre}${d(body)}`;
    case 'int': {
      const [a, b] = body.split('>');
      return `${pre}${d(a)} → ${d(b)}`;
    }
    case 'trans': {
      const [a, b] = body.split('>');
      return `${pre}${d(a)} 다음의 ${d(b)}`;
    }
    case 'reg': {
      const [p, o] = body.split('@');
      return `${pre}${d(p)} (${+o >= 0 ? '+' : ''}${o} 옥타브)`;
    }
    case 'tim': {
      const [p, t] = body.split('@');
      return `${pre}${d(p)} · ${timbreName(t)}`;
    }
    case 'ctx': {
      const [p, c] = body.split('@');
      return `${pre}${d(p)} · ${CONTEXT_NAMES[c] ?? (c === 'none' ? '맥락 없이' : c)} 뒤`;
    }
    case 'pos': {
      const [p, i] = body.split('@');
      return `${pre}${d(p)} (${+i + 1}번째 음)`;
    }
  }
  return key;
}

function Trend({ points }: { points: SessionPoint[] }) {
  const pts = points.slice(-30);
  const W = 360, H = 170, L = 30, R = 8, T = 10, B = 22;
  const x = (i: number) => L + (pts.length <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (pts.length - 1));
  const y = (v: number) => T + (1 - v) * (H - T - B);
  const line = (get: (p: SessionPoint) => Rate, color: string) => {
    const segs: string[] = [];
    pts.forEach((p, i) => {
      const r = get(p);
      if (!r.n) return;
      segs.push(`${segs.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(pct(r)).toFixed(1)}`);
    });
    return (
      <g>
        <path d={segs.join(' ')} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" />
        {pts.map((p, i) => {
          const r = get(p);
          return r.n ? <circle cx={x(i)} cy={y(pct(r))} r={Math.min(5, 1.5 + Math.sqrt(r.n) / 2)} fill={color}><title>{`${r.ok}/${r.n}`}</title></circle> : null;
        })}
      </g>
    );
  };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="세션별 정확도 추이">
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="rgba(160,180,255,0.12)" />
          <text x={L - 4} y={y(v) + 3} text-anchor="end">{`${v * 100}`}</text>
        </g>
      ))}
      <text x={L} y={H - 6}>처음</text>
      <text x={W - R} y={H - 6} text-anchor="end">최근</text>
      {line((p) => p.random, C.random)}
      {line((p) => p.weakRandom, C.weakR)}
      {line((p) => p.weakBiased, C.weakB)}
    </svg>
  );
}

/** A rate with its 95% range: the lighter band is where the true value may be. */
function Bars({ rows }: { rows: { k: string; r: Rate }[] }) {
  return (
    <div style={{ display: 'grid', gap: '6px' }}>
      {rows.map(({ k, r }) => {
        const [lo, hi] = wilson(r.ok, r.n);
        return (
          <div class={r.n < 8 ? 'dim' : ''}>
            <div class="spread small">
              <span>{k}</span>
              <span class="muted">
                {fmt(pct(r))}
                {r.n > 0 && r.n < 200 ? ` (${Math.round(lo * 100)}–${Math.round(hi * 100)})` : ''} · {r.n}
              </span>
            </div>
            <div class="bar">
              <span style={{ width: `${(pct(r) || 0) * 100}%` }} />
              {r.n > 0 && <i style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const STAGE_NAMES: Record<Stage, string> = {
  solid: '바로 들림',
  slow: '따져서 맞힘',
  confused: '특정 음과 혼동',
  learning: '익히는 중',
  weak: '불안정',
  sparse: '표본 부족',
};

function MasteryMap({ rows }: { rows: MasteryRow[] }) {
  return (
    <>
      {(['major', 'minor'] as const).map((mode) => {
        const rs = rows.filter((r) => r.mode === mode && r.n > 0);
        if (!rs.length) return null;
        return (
          <>
            <h3>{MODE_NAMES[mode]}</h3>
            <div class="mastery">
              {rs.map((r) => (
                <div class={`mtile ${r.stage} ${r.guessed ? 'guessed' : ''}`} title={`${STAGE_NAMES[r.stage]} · ${r.n}문제 · ${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`}>
                  <div class="d">{degName(r.pc, mode)}</div>
                  <div class="h">{r.stage === 'sparse' ? `${r.n}문제` : fmt(r.hit)}</div>
                  <div class="x">
                    {r.stage === 'confused' && r.top
                      ? `→ ${degName(r.top.answer, mode)}`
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
        );
      })}
      <div class="legend">
        {(['solid', 'slow', 'learning', 'confused', 'weak'] as const).map((s) => (
          <span>
            <span class={`mtile ${s}`} style={{ display: 'inline-block', width: '12px', height: '12px', padding: 0, verticalAlign: '-2px', marginRight: '5px' }} />
            {STAGE_NAMES[s]}
          </span>
        ))}
        <span>점선 테두리 = 모를 때 누르는 답</span>
      </div>
    </>
  );
}

export function Stats() {
  const [trials, setTrials] = useState<TrialRec[] | null>(null);
  const [ex, setEx] = useState<Exercise>('single');
  const [mode, setMode] = useState<Mode | null>(null);
  const [clean, setClean] = useState(false);
  const [byChunk, setByChunk] = useState(false);
  useEffect(() => {
    // sessions only fill in the hint flag of old dictation records, so stats still load without them
    Promise.all([allTrials(), db.sessions.toArray().catch(() => [])])
      .then(([ts, ss]) => setTrials(withHints(ts, ss)))
      .catch(() => setTrials([]));
  }, []);
  const ofEx = useMemo(() => (trials ? trials.filter((t) => t.exercise === ex) : null), [trials, ex]);
  const a = useMemo(() => (ofEx ? analyze(ofEx.filter((t) => !mode || t.mode === mode), { cleanOnly: clean }) : null), [ofEx, mode, clean]);
  const map = useMemo(() => (ofEx ? mastery(ofEx) : []), [ofEx]);
  const guesses = map.filter((r) => r.guessed && (!mode || r.mode === mode));
  const d = (p: number) => degName(p, mode);

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={() => go('home')}>
          ← 홈
        </button>
        <span>기록과 분석</span>
      </div>
      <div class="row">
        <button class={`chip ${ex === 'single' ? 'on' : ''}`} onClick={() => setEx('single')}>
          개별 음
        </button>
        <button class={`chip ${ex === 'dictation' ? 'on' : ''}`} onClick={() => setEx('dictation')}>
          딕테이션
        </button>
        <span class="grow" />
        <button class={`chip ${clean ? 'on' : ''}`} onClick={() => setClean(!clean)} title="직전 문제와 같은 출제 방식인 문제만 (방식이 바뀐 직후와 세션 첫 문제 제외)">
          깨끗한 측정만
        </button>
      </div>
      <div class="row">
        {(
          [
            [null, '장·단조 전체'],
            ['major', '장조'],
            ['minor', '단조'],
          ] as const
        ).map(([m, name]) => (
          <button class={`chip ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
            {name}
          </button>
        ))}
      </div>

      {!a ? (
        <p class="muted">불러오는 중…</p>
      ) : a.count === 0 ? (
        <div class="card">
          <p class="muted">아직 기록이 없어요. 몇 문제 풀고 오면 여기에 쌓입니다.</p>
        </div>
      ) : (
        <>
          <div class="tiles">
            <div class="tile">
              <div class="v">{a.count}</div>
              <div class="k">{ex === 'single' ? '문제' : '멜로디'}</div>
            </div>
            <div class="tile">
              <div class="v">{fmt(pct(a.overall.random))}</div>
              <div class="k">랜덤 출제 정확도</div>
            </div>
            <div class="tile">
              <div class="v">{fmt(pct(a.overall.biased))}</div>
              <div class="k">약점 출제 정확도</div>
            </div>
          </div>

          {guesses.length > 0 && (
            <div class="alert">
              <b>모를 때 누르는 답:</b>{' '}
              {guesses.map((g) => `${MODE_NAMES[g.mode]} ${degName(g.pc, g.mode)} (${fmt(g.fa)})`).join(' · ')}
              <br />
              괄호는 그 음이 아닌데 그 답을 누른 비율이에요. 이 음들의 정답률은 실제보다 높게 나와요. 긴가민가하면 찍지 말고 힌트나 다시 듣기를 쓰세요.
            </div>
          )}

          <div class="card">
            <h2>음별 숙련 단계</h2>
            <p class="muted small">
              음마다 정답률과 단계예요. 금색은 빠르고 정확한 음, 파랑은 맞지만 오래 걸리는 음({sec(a.fastMs)} 넘게), 빨강은 한 음과 계속 헷갈리는 음(→ 헷갈리는 상대)이에요. 흐린 칸은 6문제 미만이라 판단을 미뤘어요.
            </p>
            <MasteryMap rows={map} />
          </div>

          {ex === 'dictation' && a.errorTypes.ok + a.errorTypes.shifted + a.errorTypes.firstWrong + a.errorTypes.laterWrong > 0 && (
            <div class="card">
              <h2>멜로디가 틀리는 방식</h2>
              <p class="muted small">
                "통째로 밀림"은 첫 음은 틀렸는데 음 사이 간격은 다 맞은 경우예요. 으뜸음이 아니라 앞 음을 기준으로 듣고 있다는 신호라서, 이 비율이 줄어드는 게 목표예요.
              </p>
              {(() => {
                const e = a.errorTypes;
                const total = e.ok + e.shifted + e.firstWrong + e.laterWrong;
                const parts: [string, number, string][] = [
                  ['모두 정답', e.ok, 'var(--gold)'],
                  ['통째로 밀림', e.shifted, '#c39bff'],
                  ['첫 음부터 틀림', e.firstWrong, 'var(--bad)'],
                  ['뒤 음만 틀림', e.laterWrong, 'var(--sky)'],
                ];
                return (
                  <>
                    <div class="stack" role="img" aria-label="멜로디 오류 유형 비율">
                      {parts.map(([, n, color]) => (
                        <span style={{ width: `${(100 * n) / total}%`, background: color }} />
                      ))}
                    </div>
                    <div class="legend">
                      {parts.map(([name, n, color]) => (
                        <span>
                          <i style={{ background: color }} />
                          {name} {fmt(n / total)} ({n})
                        </span>
                      ))}
                    </div>
                  </>
                );
              })()}
              <h3>앞 음에서 움직인 폭별 정확도</h3>
              <Bars
                rows={[
                  { k: '2도 (순차 진행)', r: a.moves.step },
                  { k: '3도', r: a.moves.third },
                  { k: '4도 이상 도약', r: a.moves.leap },
                ]}
              />
              {a.moveShape.n > 0 && (
                <p class="muted small">
                  답한 두 음 사이의 방향은 {fmt(a.moveShape.direction / a.moveShape.n)} 맞고, 크기(반음인지 온음인지)까지 맞은 건 {fmt(a.moveShape.size / a.moveShape.n)}예요.
                </p>
              )}
              <h3>앞 음을 맞혔을 때와 틀렸을 때</h3>
              <Bars
                rows={[
                  { k: '앞 음 정답 뒤', r: a.afterNote.ok },
                  { k: '앞 음 오답 뒤', r: a.afterNote.bad },
                ]}
              />
            </div>
          )}

          <div class="card">
            <h2>랜덤 vs 약점 패턴</h2>
            <p class="muted small">
              파랑은 전체 실력(랜덤 출제), 금색은 그 시점에 약했던 패턴이 랜덤 문제에서 나왔을 때, 보라는 약했던 패턴을 일부러 냈을 때의 정확도예요.
              금색이 올라오면 약점 훈련이 실제 실력으로 옮겨가고 있다는 뜻이에요.
            </p>
            <div class="legend">
              <span><i style={{ background: C.random }} />랜덤 전체</span>
              <span><i style={{ background: C.weakR }} />약점 · 랜덤에서</span>
              <span><i style={{ background: C.weakB }} />약점 · 편향 출제</span>
            </div>
            <div class="row">
              <button class={`chip ${!byChunk ? 'on' : ''}`} onClick={() => setByChunk(false)}>
                세션별
              </button>
              <button class={`chip ${byChunk ? 'on' : ''}`} onClick={() => setByChunk(true)}>
                20문제씩
              </button>
            </div>
            <Trend points={byChunk ? a.chunks : a.sessions} />
            {a.weak.length > 0 && (
              <>
                <h3>지금 약한 패턴</h3>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {a.weak.map((w) => (
                    <div>
                      <div class="spread small">
                        <span>{patternName(w.key)}</span>
                        <span class="muted">
                          오답률 추정 {fmt(w.rate)} · {Math.round(w.n)}
                        </span>
                      </div>
                      <div class="bar">
                        <span style={{ width: `${w.rate * 100}%`, background: 'var(--bad)' }} />
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <div class="card">
            <h2>바로 들린 음과 따져서 답한 음</h2>
            <p class="muted small">
              음이 처음 울린 순간부터 답할 때까지 (딕테이션은 음마다, 다시 듣기에 쓴 시간 포함). {sec(a.fastMs)} 안에 답하면 "바로 들림"으로 봐요. 정답 중앙값 {sec(a.rtMedian.correct)}, 오답 중앙값 {sec(a.rtMedian.wrong)}.
              {a.aided > 0 && ` 힌트를 쓴 문제 ${a.aided}개는 맞혀도 정답으로 세지 않았어요.`}
            </p>
            <Bars
              rows={[
                { k: '바로 답한 문제의 정답률', r: a.speed.fast },
                { k: '오래 걸린 문제의 정답률', r: a.speed.slow },
              ]}
            />
            <h3>시간대별</h3>
            <Bars rows={a.rtBins.map((b) => ({ k: b.label, r: b.r }))} />
          </div>

          <div class="card">
            <h2>디그리별 (찍기 보정)</h2>
            <p class="muted small">
              정답률만 보면 긴가민가할 때 자주 누르는 답이 높게 나와요. "누른 횟수"와 오경보율(아닌데 그 답을 고른 비율)을 빼서 보정한 값이 진짜 구분 능력에 가깝습니다. 우연 정답률 평균 {fmt(a.chance)}.
              {!mode && ' 장조와 단조를 합친 표예요. 위에서 조를 고르면 따로 볼 수 있어요.'}
            </p>
            <div class="scroll-x">
              <table class="grid">
                <thead>
                  <tr>
                    <th>음</th>
                    <th>출제</th>
                    <th>정답률</th>
                    <th>누른 횟수</th>
                    <th>오경보</th>
                    <th>보정</th>
                    <th>d′</th>
                    <th>반응</th>
                  </tr>
                </thead>
                <tbody>
                  {a.degrees.map((row) => (
                    <tr class={row.n < 6 ? 'dim' : ''}>
                      <td>{d(row.pc)}</td>
                      <td>{row.n}</td>
                      <td>{fmt(row.hit)}</td>
                      <td>{row.pressed}</td>
                      <td>{fmt(row.fa)}</td>
                      <td style={{ color: row.corrected < 0.5 ? 'var(--bad)' : 'var(--gold)' }}>{fmt(row.corrected)}</td>
                      <td>{row.dprime.toFixed(1)}</td>
                      <td>{sec(row.medianRt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h2>혼동 행렬</h2>
            <p class="muted small">행 = 실제 음, 열 = 고른 답</p>
            <div class="scroll-x">
              <table class="grid">
                <thead>
                  <tr>
                    <th />
                    {a.degrees.map((col) => (
                      <th>{d(col.pc)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {a.degrees.map((row) => (
                    <tr>
                      <th>{d(row.pc)}</th>
                      {a.degrees.map((col) => {
                        const v = a.confusion.get(`${row.pc}>${col.pc}`) ?? 0;
                        const share = row.n ? v / row.n : 0;
                        const bg = row.pc === col.pc ? `rgba(246,215,122,${share * 0.6})` : `rgba(255,143,163,${share * 0.9})`;
                        return <td style={{ background: v ? bg : undefined }}>{v || ''}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h2>조건별 정확도</h2>
            <p class="muted small">
              관계를 듣고 있다면 기준음 높이, 음역, 음색이 달라도 정확도가 비슷해야 해요. 한쪽만 크게 낮으면 표면 단서에 기대고 있다는 신호예요. 밝은 띠는 95% 신뢰 구간이라, 띠가 겹치면 차이가 우연일 수 있어요.
            </p>
            {!mode && (
              <>
                <h3>조</h3>
                <Bars rows={a.conditions.mode} />
              </>
            )}
            <h3>기준음(토닉) 높이</h3>
            <Bars rows={a.conditions.tonic} />
            <h3>음역</h3>
            <Bars rows={a.conditions.register} />
            <h3>음색</h3>
            <Bars rows={a.conditions.timbre.map((x) => ({ ...x, k: timbreName(x.k) }))} />
            <h3>맥락 종류</h3>
            <Bars rows={a.conditions.context.map((x) => ({ ...x, k: CONTEXT_NAMES[x.k] ?? x.k }))} />
            <h3>드론</h3>
            <Bars rows={a.conditions.drone} />
            {ex === 'dictation' && (
              <>
                <h3>답하는 방식</h3>
                <Bars rows={a.conditions.answerMode} />
                <h3>음 사이</h3>
                <Bars rows={a.conditions.gap} />
                <h3>옥타브 답하기 (막대는 음 이름 정답률)</h3>
                <Bars rows={a.conditions.octaveMode} />
                {a.octave.n > 0 && <Bars rows={[{ k: '음 이름을 맞힌 음 중 위·아래도 맞힌 비율', r: a.octave }]} />}
              </>
            )}
          </div>

          <div class="card">
            <h2>직전 문제의 영향</h2>
            <p class="muted small">모두 랜덤 출제 문제의 정확도예요. 문제 내용이 이전 기록과 무관해서, 차이가 나면 직전 문제가 판단에 영향을 준다는 뜻이에요.</p>
            <Bars
              rows={[
                { k: '직전 정답 뒤 (랜덤 → 랜덤)', r: a.sequential.afterOk },
                { k: '직전 오답 뒤 (랜덤 → 랜덤)', r: a.sequential.afterBad },
                { k: '같은 방식 뒤 (랜덤 → 랜덤)', r: a.overall.clean },
                { k: '방식이 바뀐 직후 (약점 → 랜덤)', r: a.overall.first },
                { k: '세션 첫 문제', r: a.overall.sessionFirst },
              ]}
            />
          </div>
        </>
      )}
    </div>
  );
}
