import { useEffect, useMemo, useState } from 'preact/hooks';
import { go } from './App';
import { ChordStats } from './ChordStats';
import { ProgressionStats } from './ProgressionStats';
import { Bars, STAGE_NAMES, StageLegend, TREND_COLORS, Trend, fmt, sec, timbreName } from './statsParts';
import { allTrials, db, type DegreeExercise, type Exercise, type TrialRec } from '../data/db';
import { analyze, heardReport, keyHold, mastery, pct, type KeyHold, type MasteryRow } from '../adaptive/stats';
import { tagMode, withHints } from '../adaptive/model';
import { UNSURE } from '../session/heard';
import { DEGREE_LABELS, SOLFEGE, labelFor, type Mode } from '../music/theory';
import { lastExercise, patch, settings } from '../settings';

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
      <StageLegend names={STAGE_NAMES}>
        <span>점선 테두리 = 모를 때 누르는 답</span>
      </StageLegend>
    </>
  );
}

const SINCE = ['맥락 바로 뒤', '1–3문제 뒤', '4–7문제 뒤', '8문제 뒤부터'];

/** 조 지키기: what becomes of the key while its context is not repeated (keyHold says why it is here). */
function KeyHoldCard({ hold, melody }: { hold: { none: KeyHold; drone: KeyHold }; melody: boolean }) {
  const later = (h: KeyHold) => h.since.slice(1).reduce((n, r) => n + r.n, 0);
  const groups = ([['드론 없이', hold.none], ['드론과 함께', hold.drone]] as const).filter(([, h]) => later(h) >= 12);
  if (!groups.length) return null;
  const on = !!settings.value.rescue;
  return (
    <div class="card">
      <h2>조 지키기</h2>
      <p class="muted small">
        맥락을 한 번 듣고 여러 문제를 이어 풀 때 조가 얼마나 남아 있는지예요. 맥락에서 멀어질수록 낮아지면, 음을 못 들었다기보다 do를 놓친 거예요. 맥락 뒤 문제 수로 나눈 막대는 랜덤 출제만 셌어요.
        {melody && ' 멜로디는 절반 이상 맞히면 맞힌 것으로 쳐요.'}
      </p>
      {groups.map(([name, h]) => (
        <>
          <h3>{name}</h3>
          <Bars rows={h.since.map((r, i) => ({ k: SINCE[i], r }))} />
          {h.after.misses.n >= 8 && (
            <Bars
              rows={[
                { k: '같은 조에서 두 번 이어 맞힌 뒤', r: h.after.hits },
                { k: '같은 조에서 두 번 이어 틀린 뒤', r: h.after.misses },
              ]}
            />
          )}
        </>
      ))}
      <div class="row">
        <button class={`chip ${on ? 'on' : ''}`} aria-pressed={on ? 'true' : 'false'} onClick={() => patch((s) => (s.rescue = !on))}>
          두 번 이어 틀리면 맥락 다시 들려주기
        </button>
      </div>
    </div>
  );
}

/** 모르겠음과 들린 음: what the answers alone do not say (session/heard.ts). Shown once there is something to tell. */
function HeardCard({ trials, keys }: { trials: TrialRec[]; keys: boolean }) {
  const h = useMemo(() => heardReport(trials), [trials]);
  if (!h.rows.length && !h.slips) return null;
  const all = h.named.n + h.unsure;
  const told = h.rows.some((r) => r.felt.size || r.doubt);
  const bothModes = new Set(h.rows.map((r) => r.mode)).size > 1;
  return (
    <div class="card">
      <h2>모르겠음과 들린 음</h2>
      <p class="muted small">
        {h.unsure > 0 && `모르겠음은 답 ${all}개 중 ${h.unsure}개(${fmt(h.unsure / all)})예요. 정답률에는 맞히지 못한 것으로 들어가고, 모르겠음을 뺀 정답률은 ${fmt(pct(h.named))}예요. `}
        {h.hidden > 0 && `맞혔지만 다른 음으로 들렸던 문제가 ${h.hidden}개 있어요. 정답률에는 맞힌 것으로 들어가 있어요. `}
        {h.slips > 0 && `음은 맞게 들었는데 ${keys ? '건반' : '버튼'}을 잘못 누른 문제가 ${h.slips}개 있어요.`}
      </p>
      {h.rows.length > 0 && (
        <div class="scroll-x">
          <table class="grid">
            <thead>
              <tr>
                <th>음</th>
                <th>출제</th>
                <th>모르겠음</th>
                {told && <th>다르게 들림</th>}
                {told && <th>답했지만 확신 없음</th>}
              </tr>
            </thead>
            <tbody>
              {h.rows.map((r) => (
                <tr>
                  <td>
                    {bothModes ? `${MODE_NAMES[r.mode]} ` : ''}
                    {degName(r.pc, r.mode)}
                  </td>
                  <td>{r.n}</td>
                  <td>{r.unsure || ''}</td>
                  {told && (
                    <td>
                      {[...r.felt]
                        .sort((x, y) => y[1] - x[1])
                        .map(([p, n]) => `${degName(p, r.mode)} ${n}번`)
                        .join(', ')}
                    </td>
                  )}
                  {told && <td>{r.doubt || ''}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const EXERCISES: readonly [Exercise, string][] = [
  ['single', '개별 음'],
  ['dictation', '딕테이션'],
  ['chord', '코드'],
  ['progression', '진행'],
];
const MODE_FILTERS: readonly [Mode | null, string][] = [
  [null, '전체'],
  ['major', '장조'],
  ['minor', '단조'],
];

export function Stats() {
  const [trials, setTrials] = useState<TrialRec[] | null>(null);
  const [ex, setEx] = useState<Exercise>(lastExercise);
  const [mode, setMode] = useState<Mode | null>(null);
  const [clean, setClean] = useState(false);
  const degree = ex === 'single' || ex === 'dictation';
  useEffect(() => {
    // the degree log is read when a degree tab is first shown and then kept; the other tabs read their own
    if (!degree || trials) return;
    // sessions only fill in the hint flag of old dictation records, so stats still load without them
    Promise.all([allTrials(), db.sessions.toArray().catch(() => [])])
      .then(([ts, ss]) => setTrials(withHints(ts, ss)))
      .catch(() => setTrials([]));
  }, [degree]);

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={() => go('home')}>
          ← 홈
        </button>
        <span>기록과 분석</span>
      </div>
      <div class="row">
        {EXERCISES.map(([e, name]) => (
          <button class={`chip ${ex === e ? 'on' : ''}`} onClick={() => setEx(e)}>
            {name}
          </button>
        ))}
      </div>
      <div class="row">
        {/* a chord by itself has no key, and progressions show both modes side by side */}
        {degree &&
          MODE_FILTERS.map(([m, name]) => (
            <button class={`chip ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
              {name}
            </button>
          ))}
        <span class="grow" />
        <button class={`chip ${clean ? 'on' : ''}`} onClick={() => setClean(!clean)} title="직전 문제와 같은 출제 방식인 문제만 (방식이 바뀐 직후와 세션 첫 문제 제외)">
          깨끗한 측정만
        </button>
      </div>

      {ex === 'chord' ? (
        <ChordStats clean={clean} />
      ) : ex === 'progression' ? (
        <ProgressionStats clean={clean} />
      ) : (
        <DegreeStats trials={trials} ex={ex} mode={mode} clean={clean} />
      )}
    </div>
  );
}

function DegreeStats({ trials, ex, mode, clean }: { trials: TrialRec[] | null; ex: DegreeExercise; mode: Mode | null; clean: boolean }) {
  const [byChunk, setByChunk] = useState(false);
  // Pad and keyboard answers are shown apart, like they are asked: a slip on the keyboard may
  // be a key not found rather than a note not heard.
  const [keysPick, setKeysPick] = useState<boolean | null>(null);
  const hasKeys = !!trials?.some((t) => t.exercise === ex && t.keyboard);
  const keys = hasKeys && (keysPick ?? !!settings.value[ex].keys);
  const ofEx = useMemo(() => (trials ? trials.filter((t) => t.exercise === ex && !!t.keyboard === keys) : null), [trials, ex, keys]);
  const ofMode = useMemo(() => (ofEx && mode ? ofEx.filter((t) => t.mode === mode) : ofEx), [ofEx, mode]);
  const a = useMemo(() => (ofMode ? analyze(ofMode, { cleanOnly: clean }) : null), [ofMode, clean]);
  const map = useMemo(() => (ofEx ? mastery(ofEx) : []), [ofEx]);
  const hold = useMemo(() => (ofEx ? keyHold(ofEx) : null), [ofEx]);
  const guesses = map.filter((r) => r.guessed && (!mode || r.mode === mode));
  const d = (p: number) => degName(p, mode);
  // asked degrees, the tones pressed that were never asked, and 모르겠음 at the end
  const pressed = a ? new Set([...a.confusion.keys()].map((k) => +k.split('>')[1])) : new Set<number>();
  const answered = a ? [...new Set([...a.degrees.map((x) => x.pc), ...pressed])].filter((p) => p >= 0).sort((x, y) => x - y) : [];
  if (pressed.has(UNSURE)) answered.push(UNSURE);

  return (
    <>
      {hasKeys && (
        <div class="row">
          <span class="muted small">답하기</span>
          {([false, true] as const).map((on) => (
            <button class={`chip ${keys === on ? 'on' : ''}`} onClick={() => setKeysPick(on)}>
              {on ? '건반' : '버튼'}
            </button>
          ))}
        </div>
      )}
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
              괄호는 그 음이 아닌데 그 답을 누른 비율이에요. 이 음들의 정답률은 실제보다 높게 나와요. 확신이 없으면 찍지 말고 다시 듣기, 힌트, 모르겠음을 쓰세요.
            </div>
          )}

          <div class="card">
            <h2>음별 숙련 단계</h2>
            <p class="muted small">
              음마다 정답률과 단계예요. 금색은 빠르고 정확한 음, 파랑은 맞지만 오래 걸리는 음({sec(a.fastMs)} 넘게), 빨강은 한 음과 계속 헷갈리는 음(→ 헷갈리는 상대)이에요. 흐린 칸은 6문제 미만이라 판단을 미뤘어요.
            </p>
            <MasteryMap rows={map} />
          </div>

          {ofMode && <HeardCard trials={ofMode} keys={keys} />}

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

          {hold && <KeyHoldCard hold={hold} melody={ex === 'dictation'} />}

          <div class="card">
            <h2>랜덤 vs 약점 패턴</h2>
            <p class="muted small">
              파랑은 전체 실력(랜덤 출제), 금색은 그 시점에 약했던 패턴이 랜덤 문제에서 나왔을 때, 보라는 약했던 패턴을 일부러 냈을 때의 정확도예요.
              금색이 올라오면 약점 훈련이 실제 실력으로 옮겨가고 있다는 뜻이에요.
            </p>
            <div class="legend">
              <span><i style={{ background: TREND_COLORS.random }} />랜덤 전체</span>
              <span><i style={{ background: TREND_COLORS.weakR }} />약점 · 랜덤에서</span>
              <span><i style={{ background: TREND_COLORS.weakB }} />약점 · 편향 출제</span>
            </div>
            <div class="row">
              <button class={`chip ${!byChunk ? 'on' : ''}`} title="낮 12시에 바뀌어요" onClick={() => setByChunk(false)}>
                하룻밤씩
              </button>
              <button class={`chip ${byChunk ? 'on' : ''}`} onClick={() => setByChunk(true)}>
                20문제씩
              </button>
            </div>
            <Trend points={byChunk ? a.chunks : a.nights} />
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
              음이 처음 울린 순간부터 답할 때까지 (딕테이션은 음마다, 다시 듣기에 쓴 시간 포함, 모르겠음은 뺌). {sec(a.fastMs)} 안에 답하면 "바로 들림"으로 봐요. 정답 중앙값 {sec(a.rtMedian.correct)}, 오답 중앙값 {sec(a.rtMedian.wrong)}.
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
              정답률만 보면 확신 없이 자주 누르는 답이 높게 나와요. "누른 횟수"와 오경보율(아닌데 그 답을 고른 비율)을 빼서 보정한 값이 진짜 구분 능력에 가깝습니다. 우연 정답률 평균 {fmt(a.chance)}.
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
            <p class="muted small">행 = 실제 음, 열 = 고른 답{pressed.has(UNSURE) && ', ? = 모르겠음'}</p>
            <div class="scroll-x">
              <table class="grid">
                <thead>
                  <tr>
                    <th />
                    {answered.map((p) => (
                      <th>{p === UNSURE ? '?' : d(p)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {a.degrees.map((row) => (
                    <tr>
                      <th>{d(row.pc)}</th>
                      {answered.map((p) => {
                        const v = a.confusion.get(`${row.pc}>${p}`) ?? 0;
                        const share = row.n ? v / row.n : 0;
                        const bg = row.pc === p ? `rgba(246,215,122,${share * 0.6})` : p === UNSURE ? `rgba(143,199,255,${share * 0.6})` : `rgba(255,143,163,${share * 0.9})`;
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
              </>
            )}
            {a.octave.n > 0 && (
              <>
                <h3>옥타브</h3>
                <Bars rows={[{ k: '음 이름을 맞힌 음 중 옥타브도 맞힌 비율', r: a.octave }]} />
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
    </>
  );
}
