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

const EXERCISES: { id: Exercise; name: string; unit: string }[] = [
  { id: 'single', name: '개별 음', unit: '문제' },
  { id: 'dictation', name: '딕테이션', unit: '멜로디' },
  { id: 'poly2', name: '2성부 대위', unit: '진행' },
  { id: 'pad', name: '화성 패드', unit: '화음' },
  { id: 'guidetone', name: '가이드톤', unit: '패드열' },
];

function degName(p: number, mode: Mode | null): string {
  const k = settings.value.label;
  if (mode) return labelFor(k === 'do' || k === 'la' ? k : 'degree', p, mode, 0);
  return k === 'do' ? SOLFEGE[p] : DEGREE_LABELS[p];
}

export function patternName(key: string): string {
  const parts = key.split(':');
  const mode = parts.length >= 3 && (parts[1] === 'M' || parts[1] === 'm') ? tagMode(parts[1]) : null;
  const kind = parts[0];
  const body = mode ? parts.slice(2).join(':') : parts.slice(1).join(':');
  const d = (x: string) => degName(+x, mode);
  const pre = mode ? `${MODE_NAMES[mode]} ` : '';
  switch (kind) {
    case 'deg':
      return `${pre}${d(body)}`;
    case 'bass':
      return `${pre}베이스 ${d(body)}`;
    case 'fn':
      return `${pre}화음 ${body}`;
    case 'int': {
      const [a, b] = body.split('>');
      return `${pre}${d(a)} → ${d(b)}`;
    }
    case 'sInt': {
      const [pairPart, deltaPart] = body.split('@');
      const [a, b] = pairPart.split('>');
      return `${pre}${d(a)} → ${d(b)} (${deltaPart}반음)`;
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
  const W = 360,
    H = 170,
    L = 30,
    R = 8,
    T = 10,
    B = 22;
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
          return r.n ? (
            <circle cx={x(i)} cy={y(pct(r))} r={Math.min(5, 1.5 + Math.sqrt(r.n) / 2)} fill={color}>
              <title>{`${r.ok}/${r.n}`}</title>
            </circle>
          ) : null;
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
      <text x={L} y={H - 6}>
        처음
      </text>
      <text x={W - R} y={H - 6} text-anchor="end">
        최근
      </text>
      {line((p) => p.random, C.random)}
      {line((p) => p.weakRandom, C.weakR)}
      {line((p) => p.weakBiased, C.weakB)}
    </svg>
  );
}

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
                <div
                  class={`mtile ${r.stage} ${r.guessed ? 'guessed' : ''}`}
                  title={`${STAGE_NAMES[r.stage]} · ${r.n}문제 · ${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`}
                >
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
            <span
              class={`mtile ${s}`}
              style={{ display: 'inline-block', width: '12px', height: '12px', padding: 0, verticalAlign: '-2px', marginRight: '5px' }}
            />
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
    Promise.all([allTrials(), db.sessions.toArray().catch(() => [])])
      .then(([ts, ss]) => setTrials(withHints(ts, ss)))
      .catch(() => setTrials([]));
  }, []);

  const ofEx = useMemo(() => (trials ? trials.filter((t) => t.exercise === ex) : null), [trials, ex]);
  const a = useMemo(
    () => (ofEx ? analyze(ofEx.filter((t) => !mode || t.mode === mode), { cleanOnly: clean }) : null),
    [ofEx, mode, clean],
  );
  const map = useMemo(() => (ofEx ? mastery(ofEx) : []), [ofEx]);
  const guesses = map.filter((r) => r.guessed && (!mode || r.mode === mode));
  const d = (p: number) => degName(p, mode);
  const exMeta = EXERCISES.find((e) => e.id === ex)!;

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={() => go('home')}>
          ← 홈
        </button>
        <span>기록과 분석</span>
      </div>
      <div class="row">
        {EXERCISES.map((item) => (
          <button class={`chip ${ex === item.id ? 'on' : ''}`} onClick={() => setEx(item.id)}>
            {item.name}
          </button>
        ))}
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
        <span class="grow" />
        <button
          class={`chip ${clean ? 'on' : ''}`}
          onClick={() => setClean(!clean)}
          title="직전 문제와 같은 출제 방식인 문제만 (방식이 바뀐 직후와 세션 첫 문제 제외)"
        >
          깨끗한 측정만
        </button>
      </div>

      {!a ? (
        <p class="muted">불러오는 중…</p>
      ) : a.count === 0 ? (
        <div class="card">
          <p class="muted">아직 이 종목의 기록이 없어요. 몇 문제 풀고 오면 여기에 쌓입니다.</p>
        </div>
      ) : (
        <>
          <div class="tiles">
            <div class="tile">
              <div class="v">{a.count}</div>
              <div class="k">{exMeta.unit}</div>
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
              괄호는 그 음이 아닌데 그 답을 누른 비율이에요. 긴가민가하면 찍지 말고 힌트나 다시 듣기를 쓰세요.
            </div>
          )}

          {ex === 'poly2' && (a.poly2Stats.lower.n > 0 || a.poly2Stats.upper.n > 0) && (
            <div class="card">
              <h2>2성부 분리 정확도</h2>
              <p class="muted small">고음 우위 효과를 상쇄하기 위해 먼저 입력한 아래 성부와 뒤이어 입력한 위 성부의 정확도예요.</p>
              <Bars
                rows={[
                  { k: '① 아래 성부 (베이스 · 선입력)', r: a.poly2Stats.lower },
                  { k: '② 위 성부 (소프라노)', r: a.poly2Stats.upper },
                ]}
              />
              {a.poly2Stats.byMotion.length > 0 && (
                <>
                  <h3>성부 진행 유형별</h3>
                  <Bars rows={a.poly2Stats.byMotion} />
                </>
              )}
              {a.poly2Stats.byStage.length > 1 && (
                <>
                  <h3>음색 단계별</h3>
                  <Bars rows={a.poly2Stats.byStage} />
                </>
              )}
            </div>
          )}

          {ex === 'pad' && (a.padStats.bass.n > 0 || a.padStats.func.n > 0) && (
            <div class="card">
              <h2>화성 패드 청킹 & 성부 분해</h2>
              <p class="muted small">현악 패드 속에서 최저음 스나이핑, 화성 기능 청킹, 무재청취 4음 아르페지오 분해 각각의 정답률입니다.</p>
              <Bars
                rows={[
                  { k: '1단계: 최저음(베이스) 스나이핑', r: a.padStats.bass },
                  { k: '1단계: 화성 기능 청크', r: a.padStats.func },
                  ...(a.padStats.arpeggio.n > 0 ? [{ k: '2단계: 4음 내청 아르페지오 분해', r: a.padStats.arpeggio }] : []),
                ]}
              />
              {a.padStats.byChord.length > 0 && (
                <>
                  <h3>화음 기능별 (베이스+기능 동시 정답)</h3>
                  <Bars rows={a.padStats.byChord} />
                </>
              )}
            </div>
          )}

          {ex === 'guidetone' && a.guideByProg.length > 0 && (
            <div class="card">
              <h2>연속 패드 내성 가이드톤</h2>
              <Bars rows={a.guideByProg} />
            </div>
          )}

          <div class="card">
            <h2>음별 숙련 단계</h2>
            <p class="muted small">
              금색은 빠르고 정확한 음, 파랑은 맞지만 오래 걸리는 음({sec(a.fastMs)} 넘게), 빨강은 한 음과 계속 헷갈리는 음(→ 상대)이에요.
            </p>
            <MasteryMap rows={map} />
          </div>

          {ex === 'dictation' &&
            (a.errorTypes.ok + a.errorTypes.shifted + a.errorTypes.firstWrong + a.errorTypes.laterWrong > 0 ||
              a.conditions.keyClarity.length > 0 ||
              a.moves.step.n + a.moves.third.n + a.moves.leap.n > 0) && (
              <div class="card">
                <h2>멜로디가 틀리는 방식 & 전조 저항</h2>
                {(() => {
                  const e = a.errorTypes;
                  const total = e.ok + e.shifted + e.firstWrong + e.laterWrong;
                  if (total === 0) return null;
                  const parts: [string, number, string][] = [
                    ['모두 정답', e.ok, 'var(--gold)'],
                    ['통째로 밀림', e.shifted, '#c39bff'],
                    ['첫 음부터 틀림', e.firstWrong, 'var(--bad)'],
                    ['뒤 음만 틀림', e.laterWrong, 'var(--sky)'],
                  ];
                  return (
                    <>
                      <p class="muted small">
                        "통째로 밀림"은 첫 음은 틀렸는데 음 사이 간격은 다 맞은 경우예요. 으뜸음이 아니라 앞 음 기준으로 듣고 있다는 신호입니다.
                      </p>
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
                {a.drift.eligible > 0 && (
                  <p class="muted small">
                    첫 음을 맞힌 뒤 둘째 음을 틀린 {a.drift.eligible}문제 중 {a.drift.matched}문제({fmt(a.drift.matched / a.drift.eligible)}, 우연 기대치{' '}
                    {fmt(a.drift.expected / a.drift.eligible)} / {a.drift.expected.toFixed(1)}건)가 인접 장조 회전(버금딸림 +5반음 {a.drift.subdominant5}건, 반음 위 +1반음{' '}
                    {a.drift.neapolitan1}건 포함) 패턴과 일치합니다.
                  </p>
                )}
              {a.conditions.keyClarity.length > 0 && (
                <>
                  <h3>조성 선명도별 (melodyKeyRank)</h3>
                  <Bars rows={a.conditions.keyClarity} />
                </>
              )}
              {a.conditions.contextDecay.length > 1 && (
                <>
                  <h3>문맥 감쇠 블록 (내적 토닉 유지력)</h3>
                  <Bars rows={a.conditions.contextDecay} />
                </>
              )}
              {a.conditions.grammarStage.length > 1 && (
                <>
                  <h3>문법 단계별</h3>
                  <Bars rows={a.conditions.grammarStage} />
                </>
              )}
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
            <div class="legend">
              <span>
                <i style={{ background: C.random }} />
                랜덤 전체
              </span>
              <span>
                <i style={{ background: C.weakR }} />
                약점 · 랜덤에서
              </span>
              <span>
                <i style={{ background: C.weakB }} />
                약점 · 편향 출제
              </span>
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
              음이 처음 울린 순간부터 답할 때까지. {sec(a.fastMs)} 안에 답하면 "바로 들림"으로 봐요. 정답 중앙값 {sec(a.rtMedian.correct)}, 오답 중앙값 {sec(a.rtMedian.wrong)}
              {Number.isFinite(a.rtOnsetMedian.correct) && ` (첫 입력 시작 rtOnset 중앙값 ${sec(a.rtOnsetMedian.correct)})`}.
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

          {a.degrees.length > 0 && (
            <div class="card">
              <h2>디그리별 (찍기 보정)</h2>
              <p class="muted small">
                오경보율(아닌데 그 답을 고른 비율)을 빼서 보정한 값이 진짜 구분 능력에 가깝습니다. 우연 정답률 평균 {fmt(a.chance)}.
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
          )}

          {a.degrees.length > 0 && (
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
                          const bg =
                            row.pc === col.pc ? `rgba(246,215,122,${share * 0.6})` : `rgba(255,143,163,${share * 0.9})`;
                          return <td style={{ background: v ? bg : undefined }}>{v || ''}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div class="card">
            <h2>조건별 정확도</h2>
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
                <h3>답하는 방식 (부분·역순 보고 포함)</h3>
                <Bars rows={a.conditions.answerMode} />
                <h3>음 사이</h3>
                <Bars rows={a.conditions.gap} />
                <h3>옥타브 답하기</h3>
                <Bars rows={a.conditions.octaveMode} />
                {a.octave.n > 0 && <Bars rows={[{ k: '음 이름을 맞힌 음 중 위·아래도 맞힌 비율', r: a.octave }]} />}
              </>
            )}
          </div>

          <div class="card">
            <h2>직전 문제의 영향</h2>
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
