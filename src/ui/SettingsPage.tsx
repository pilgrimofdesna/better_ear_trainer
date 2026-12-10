import { useEffect, useRef, useState } from 'preact/hooks';
import { go } from './App';
import { settings, patch, DEFAULTS } from '../settings';
import { TIMBRES, type TimbreId } from '../audio/timbres';
import { audio, playEvents, setKeepAlive, setVolume } from '../audio/engine';
import type { ContextKind } from '../music/context';
import { DEGREE_LABELS, LABEL_KINDS, midiToHz, type LabelKind } from '../music/theory';
import { archiveOldTrials, exportBackup, exportBackupText, importBackup, storageInfo, requestPersistence } from '../data/db';
import { inViewer, saveViaViewer, uploadLog } from '../data/cloud';

const CONTEXTS: { id: ContextKind; name: string }[] = [
  { id: 'cadence', name: '카덴스' },
  { id: 'drone', name: '드론' },
  { id: 'scale', name: '스케일' },
  { id: 'arpeggio', name: '아르페지오' },
];

type DataJob = 'export' | 'import' | 'archive' | 'upload';

function toggle<T>(arr: T[], v: T): T[] {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
}

function preview(id: TimbreId) {
  audio();
  const hz = midiToHz(60);
  const events = [0, 4, 7, 12].map((semi, i) => ({ semi, t: i * 0.28, dur: i === 3 ? 1.2 : 0.3, vel: 0.7, sustain: false }));
  playEvents(events, hz, id);
}

export function SettingsPage() {
  const s = settings.value;
  const g = s.dictation.grammar;
  const [info, setInfo] = useState<Awaited<ReturnType<typeof storageInfo>> | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState<DataJob | null>(null);
  const running = useRef(false);
  const refresh = () => storageInfo().then(setInfo).catch(() => {});
  useEffect(() => void refresh(), []);

  async function run(job: DataJob, work: () => Promise<string>, failMsg: string) {
    if (running.current) return;
    running.current = true;
    setBusy(job);
    setMsg('');
    try {
      setMsg(await work());
    } catch {
      setMsg(failMsg);
    } finally {
      running.current = false;
      setBusy(null);
      void refresh();
    }
  }

  const doUpload = () =>
    run(
      'upload',
      async () => {
        const r = await uploadLog();
        return `올렸어요 (기록 ${r.lines - 1}줄). 스레드에서 Claude에게 올렸다고 알려 주세요`;
      },
      '올리기 실패: 잠시 뒤 다시 시도해 주세요',
    );

  const doExport = () =>
    run(
      'export',
      async () => {
        const day = new Date().toISOString().slice(0, 10);
        if (inViewer()) {
          await saveViaViewer(`stellar-ear-backup-${day}.txt`, await exportBackupText());
          return '백업 파일을 저장했어요';
        }
        const blob = await exportBackup();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `stellar-ear-backup-${day}.jsonl.gz`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        return '백업 파일을 만들었어요';
      },
      '내보내기 실패: 다시 시도해 주세요',
    );

  function doImport(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    void run(
      'import',
      async () => {
        const r = await importBackup(f);
        if (!r.sessions && !r.trials && !r.followups) return '새로 가져온 기록이 없어요 (이미 모두 들어 있어요)';
        const skipped = r.skipped ? ` · 세션이 없는 기록 ${r.skipped}개는 건너뜀` : '';
        return `가져옴: 세션 ${r.sessions}개, 문제 ${r.trials}개${skipped}`;
      },
      '가져오기 실패: Stellar Ear 백업 파일(.jsonl.gz)인지 확인해 주세요',
    );
  }

  const doArchive = () =>
    run(
      'archive',
      async () => {
        const n = await archiveOldTrials(1000);
        return n ? `오래된 문제 ${n}개를 압축 보관했어요` : '압축할 만큼 쌓이지 않았어요 (최근 1000개는 그대로 둠)';
      },
      '압축 실패: 다시 시도해 주세요',
    );

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={() => go('home')}>
          ← 홈
        </button>
        <span>설정 (v0.11)</span>
      </div>

      <div class="card">
        <h2>음색</h2>
        <p class="muted small">켜진 음색 중에서 문제마다 무작위로 골라요. 이름을 누르면 켜고 끄고, ▶로 미리 들어요.</p>
        {TIMBRES.map((t) => (
          <div class="spread">
            <button
              class={`chip ${s.timbres.includes(t.id) ? 'on' : ''}`}
              onClick={() =>
                patch((x) => {
                  const next = toggle(x.timbres, t.id);
                  if (next.length) x.timbres = next;
                })
              }
            >
              {t.name}
              {t.sustained ? ' · 지속음' : ''}
            </button>
            <button class="ghost" onClick={() => preview(t.id)} aria-label={`${t.name} 미리 듣기`}>
              ▶
            </button>
          </div>
        ))}
      </div>

      <div class="card">
        <h2>맥락 · 기준음</h2>
        <div class="row">
          {CONTEXTS.map((c) => (
            <button
              class={`chip ${s.contextKinds.includes(c.id) ? 'on' : ''}`}
              onClick={() =>
                patch((x) => {
                  const next = toggle(x.contextKinds, c.id);
                  if (next.length) x.contextKinds = next;
                })
              }
            >
              {c.name}
            </button>
          ))}
        </div>
        <div class="row">
          <span class="muted small">맥락 들려주기</span>
          {(
            [
              [1, '매 문제'],
              [4, '4문제마다'],
              [6, '6문제마다'],
              [12, '12문제마다'],
            ] as const
          ).map(([n, name]) => (
            <button class={`chip ${s.contextEvery === n ? 'on' : ''}`} onClick={() => patch((x) => (x.contextEvery = n))}>
              {name}
            </button>
          ))}
        </div>
        <label class="field">
          <span>기준음 연속 디튠 (±50센트)</span>
          <input type="checkbox" checked={s.detune} onChange={() => patch((x) => (x.detune = !x.detune))} />
        </label>
        <div class="row">
          <span class="muted small">개별 음 음역</span>
          {[-1, 0, 1, 2].map((o) => (
            <button
              class={`chip ${s.single.octaves.includes(o) ? 'on' : ''}`}
              onClick={() =>
                patch((x) => {
                  const next = toggle(x.single.octaves, o).sort((a, b) => a - b);
                  if (next.length) x.single.octaves = next;
                })
              }
            >
              {o >= 0 ? '+' : ''}
              {o}
            </button>
          ))}
        </div>
      </div>

      <div class="card">
        <h2>직접 고른 디그리</h2>
        <p class="muted small">고르면 개별 음·딕테이션 모두 "직접 선택" 세트를 써요. 홈에서 프리셋을 누르면 돌아갑니다.</p>
        <div class="row">
          {DEGREE_LABELS.map((l, p) => (
            <button
              class={`chip ${s.single.preset === 'custom' && s.single.custom.includes(p) ? 'on' : ''}`}
              onClick={() =>
                patch((x) => {
                  const base = x.single.preset === 'custom' ? x.single.custom : [];
                  const next = toggle(base, p).sort((a, b) => a - b);
                  for (const k of ['single', 'dictation'] as const) {
                    x[k].preset = 'custom';
                    x[k].custom = next;
                  }
                })
              }
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      <div class="card">
        <h2>딕테이션 · 문법 · 조성 선명도</h2>
        <div class="row">
          <span class="muted small">선율 생성</span>
          {(
            [
              [0, '자유 선율'],
              [1, 'Stage 1 (샌드위치)'],
              [2, 'Stage 2 (라인 클리셰)'],
              [3, 'Stage 3 (무앵커)'],
            ] as const
          ).map(([st, label]) => {
            const on = st === 0 ? !g.enabled : g.enabled && g.stage === st;
            return (
              <button
                class={`chip ${on ? 'on' : ''}`}
                onClick={() =>
                  patch((x) => {
                    if (st === 0) x.dictation.grammar.enabled = false;
                    else {
                      x.dictation.preset = 'chromatic';
                      x.dictation.grammar.enabled = true;
                      x.dictation.grammar.stage = st;
                      x.dictation.grammar.maxChromaticNotes = st === 1 ? 1 : 2;
                      x.dictation.grammar.maxKeyRank = st === 1 ? 1 : st === 2 ? 2 : 4;
                      if (st === 1) x.dictation.length = Math.max(4, Math.min(5, x.dictation.length < 4 ? 5 : x.dictation.length));
                      if (st === 2) x.dictation.length = Math.max(4, Math.min(5, x.dictation.length));
                      if (st === 3) x.dictation.length = Math.max(3, Math.min(4, x.dictation.length));
                    }
                  })
                }
              >
                {label}
              </button>
            );
          })}
        </div>

        {!g.enabled && (
          <>
            <label class="field">
              <span>반음계 음 포함 비율 ({Math.round((s.dictation.chromaticShare ?? 0.3) * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.1"
                value={s.dictation.chromaticShare ?? 0.3}
                onInput={(e) => {
                  const v = +(e.target as HTMLInputElement).value;
                  patch((x) => (x.dictation.chromaticShare = v));
                }}
              />
            </label>
            <label class="field">
              <span>조성이 분명한 멜로디 비율 ({Math.round((s.dictation.clearKeyShare ?? 0) * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.1"
                value={s.dictation.clearKeyShare ?? 0}
                onInput={(e) => {
                  const v = +(e.target as HTMLInputElement).value;
                  patch((x) => (x.dictation.clearKeyShare = v));
                }}
              />
            </label>
            <p class="muted small">
              0%는 제한 없음, 50~70%는 조성이 또렷한 선율(1~4위)과 옆 조 끌림을 버티는 선율을 섞어 내고, 100%는 또렷한 선율만 냅니다.
            </p>
          </>
        )}

        <label class="field">
          <span>6문제 문맥 감쇠 블록 (첫 문제만 카덴스, 2~6번 무맥락·무드론)</span>
          <input
            type="checkbox"
            checked={!!g.contextDecayBlock}
            onChange={() => patch((x) => (x.dictation.grammar.contextDecayBlock = !x.dictation.grammar.contextDecayBlock))}
          />
        </label>

        <label class="field">
          <span>드론이 켜져 있어도 으뜸음(1 / do) 출제 허용</span>
          <input
            type="checkbox"
            checked={s.dictation.allowDoWithDrone ?? true}
            onChange={() => patch((x) => (x.dictation.allowDoWithDrone = !(x.dictation.allowDoWithDrone ?? true)))}
          />
        </label>

        <div class="row">
          <span class="muted small">답할 음</span>
          {(
            [
              ['all', '전부'],
              ['last', '마지막 음만'],
              ['mix', '섞기'],
              ['sperling', '사후 단서(부분·역순 20%)'],
            ] as const
          ).map(([v, name]) => (
            <button class={`chip ${(s.dictation.answer ?? 'all') === v ? 'on' : ''}`} onClick={() => patch((x) => (x.dictation.answer = v))}>
              {name}
            </button>
          ))}
        </div>

        <div class="row">
          <span class="muted small">도약</span>
          {(
            [
              [0, '적게'],
              [0.5, '보통'],
              [1, '많이'],
            ] as const
          ).map(([v, name]) => (
            <button class={`chip ${(s.dictation.leapBias ?? 0.5) === v ? 'on' : ''}`} onClick={() => patch((x) => (x.dictation.leapBias = v))}>
              {name}
            </button>
          ))}
        </div>

        <div class="row">
          <span class="muted small">음 사이</span>
          {(
            [
              ['none', '붙여서'],
              ['rest', '쉼'],
              ['tonic', '으뜸음'],
              ['pause', '긴 쉼 2.5초'],
            ] as const
          ).map(([v, name]) => (
            <button class={`chip ${(s.dictation.gap ?? 'none') === v ? 'on' : ''}`} onClick={() => patch((x) => (x.dictation.gap = v))}>
              {name}
            </button>
          ))}
        </div>

        <label class="field">
          <span>옥타브까지 답하기</span>
          <input type="checkbox" checked={!!s.dictation.octave} onChange={() => patch((x) => (x.dictation.octave = !x.dictation.octave))} />
        </label>
        {s.dictation.octave && (
          <label class="field">
            <span>옥타브 모드에서도 최대 도약({s.dictation.maxLeap}반음) 제한 지키기</span>
            <input
              type="checkbox"
              checked={s.dictation.octaveLimitLeap ?? true}
              onChange={() => patch((x) => (x.dictation.octaveLimitLeap = !(x.dictation.octaveLimitLeap ?? true)))}
            />
          </label>
        )}
        <label class="field">
          <span>드론 음량</span>
          <input
            type="range"
            min="0.1"
            max="1"
            step="0.05"
            value={s.dictation.droneLevel}
            onInput={(e) => {
              const v = +(e.target as HTMLInputElement).value;
              patch((x) => (x.dictation.droneLevel = v));
            }}
          />
        </label>
        <label class="field">
          <span>드론을 세션 동안 점점 줄이기 (30문제에 걸쳐)</span>
          <input type="checkbox" checked={s.dictation.droneFade} onChange={() => patch((x) => (x.dictation.droneFade = !x.dictation.droneFade))} />
        </label>
        <label class="field">
          <span>첫 음 힌트</span>
          <input type="checkbox" checked={s.dictation.firstHint} onChange={() => patch((x) => (x.dictation.firstHint = !x.dictation.firstHint))} />
        </label>
      </div>

      <div class="card">
        <h2>화면 · 오디오 · 진행</h2>
        <label class="field" for="label-big">
          <span>음 이름 (크게)</span>
          <select
            id="label-big"
            value={s.label ?? 'degree'}
            onChange={(e) => patch((x) => (x.label = (e.target as HTMLSelectElement).value as LabelKind))}
          >
            {LABEL_KINDS.map((k) => (
              <option value={k.id}>{k.name}</option>
            ))}
          </select>
        </label>
        <label class="field" for="label-small">
          <span>작게 함께 표시</span>
          <select
            id="label-small"
            value={s.smallLabel ?? 'movable0'}
            onChange={(e) => patch((x) => (x.smallLabel = (e.target as HTMLSelectElement).value as LabelKind | 'none'))}
          >
            {LABEL_KINDS.map((k) => (
              <option value={k.id}>{k.name}</option>
            ))}
            <option value="none">없음</option>
          </select>
        </label>
        <label class="field">
          <span>플루트 숨소리</span>
          <input type="checkbox" checked={!!s.fluteBreath} onChange={() => patch((x) => (x.fluteBreath = !x.fluteBreath))} />
        </label>
        <label class="field">
          <span>틀리면 고른 음과 정답을 이어서 들려주기</span>
          <input type="checkbox" checked={s.autoCompare ?? true} onChange={() => patch((x) => (x.autoCompare = !(x.autoCompare ?? true)))} />
        </label>
        <label class="field">
          <span>정답이면 자동으로 다음 문제</span>
          <input type="checkbox" checked={s.autoNext} onChange={() => patch((x) => (x.autoNext = !x.autoNext))} />
        </label>
        <label class="field">
          <span>음량</span>
          <input
            type="range"
            min="0.2"
            max="1.2"
            step="0.05"
            value={s.volume}
            onInput={(e) => {
              const v = +(e.target as HTMLInputElement).value;
              patch((x) => (x.volume = v));
              setVolume(v);
            }}
          />
        </label>
        <button
          class="ghost"
          onClick={() => {
            settings.value = structuredClone(DEFAULTS);
            setKeepAlive(DEFAULTS.keepAlive);
            setVolume(DEFAULTS.volume);
          }}
        >
          설정 기본값으로
        </button>
      </div>

      <details class="card labs">
        <summary>실험실 (Labs · 정신물리학 · 보조 제어)</summary>
        <p class="muted small">
          기존 1,526시행 로그에서 기본 효과가 검증되지 않았거나 개인별 실험용인 옵션들입니다. 켜고 끈 상태는 문제마다 그대로 기록됩니다.
        </p>
        <div class="row">
          <span class="muted small">장·단조 전환</span>
          {(
            [
              [1, '매번 섞기'],
              [6, '6문제 블록 고정'],
            ] as const
          ).map(([n, name]) => (
            <button class={`chip ${(s.modeBlockSize ?? 1) === n ? 'on' : ''}`} onClick={() => patch((x) => (x.modeBlockSize = n))}>
              {name}
            </button>
          ))}
        </div>
        <label class="field">
          <span>3-Up 1-Down 딕테이션 음 간격 계단법 (현재 {g.adaptiveIoiMs}ms)</span>
          <input
            type="checkbox"
            checked={!!g.adaptiveIoi}
            onChange={() => patch((x) => (x.dictation.grammar.adaptiveIoi = !x.dictation.grammar.adaptiveIoi))}
          />
        </label>
        {g.adaptiveIoi && (
          <div class="row">
            <span class="muted small">기준 간격</span>
            {[800, 680, 580, 490, 420, 360].map((ms) => (
              <button
                class={`chip ${g.adaptiveIoiMs === ms ? 'on' : ''}`}
                onClick={() => patch((x) => (x.dictation.grammar.adaptiveIoiMs = ms))}
              >
                {ms}ms
              </button>
            ))}
          </div>
        )}
        <div class="row">
          <span class="muted small">딕테이션 입력 잠금</span>
          {(
            [
              [0, '끔 (즉시 입력)'],
              [400, '0.4초'],
              [700, '0.7초 (에코익 잠금)'],
            ] as const
          ).map(([ms, label]) => (
            <button
              class={`chip ${(g.echoicLockMs ?? 0) === ms ? 'on' : ''}`}
              onClick={() => patch((x) => (x.dictation.grammar.echoicLockMs = ms))}
            >
              {label}
            </button>
          ))}
        </div>
        <label class="field">
          <span>EMA 12×12 볼츠만 혼동 행렬 샘플러 사용</span>
          <input type="checkbox" checked={!!s.useEmaSampler} onChange={() => patch((x) => (x.useEmaSampler = !x.useEmaSampler))} />
        </label>
        <label class="field">
          <span>단음 대조 쌍에서 옥타브(±1)·음색 직교 변경</span>
          <input
            type="checkbox"
            checked={!!s.single.pairOrthogonal}
            onChange={() => patch((x) => (x.single.pairOrthogonal = !x.single.pairOrthogonal))}
          />
        </label>
        <label class="field">
          <span>딕테이션 대조 쌍에서도 음색 직교 변경</span>
          <input
            type="checkbox"
            checked={!!s.dictation.pairOrthogonal}
            onChange={() => patch((x) => (x.dictation.pairOrthogonal = !x.dictation.pairOrthogonal))}
          />
        </label>
        <label class="field">
          <span>블루투스 무음 깨움 유지 (0.0001 Gain keep-alive)</span>
          <input
            type="checkbox"
            checked={!!s.keepAlive}
            onChange={() =>
              patch((x) => {
                x.keepAlive = !x.keepAlive;
                setKeepAlive(x.keepAlive);
              })
            }
          />
        </label>
      </details>

      <div class="card">
        <h2>기록 데이터</h2>
        {info && (
          <p class="muted small">
            세션 {info.sessions}개 · 문제 {info.trials + info.archivedTrials}개 (압축 보관 {info.archivedTrials}개)
            {info.usage !== undefined && ` · 사용량 ${(info.usage / 1024 / 1024).toFixed(1)}MB`}
            <br />
            영구 저장: {info.persisted ? '허용됨 (브라우저가 자동으로 지우지 않음)' : '미허용, 정기적으로 백업을 권장해요'}
            <br />
            저장 위치: {location.origin} (다른 주소나 포트로 열면 기록이 따로 쌓여요)
          </p>
        )}
        <div class="row">
          {inViewer() && (
            <button class="primary" onClick={doUpload} disabled={!!busy}>
              {busy === 'upload' ? '올리는 중…' : '기록을 Claude에게 올리기'}
            </button>
          )}
          <button onClick={doExport} disabled={!!busy}>
            {busy === 'export' ? '내보내는 중…' : '백업 내보내기'}
          </button>
          <label class="chip" style={{ cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.4 : 1 }} aria-disabled={!!busy}>
            {busy === 'import' ? '가져오는 중…' : '백업 가져오기'}
            <input
              type="file"
              accept=".gz,.txt,application/gzip,text/plain"
              style={{ display: 'none' }}
              disabled={!!busy}
              onChange={doImport}
            />
          </label>
        </div>
        <div class="row">
          <button class="ghost" onClick={doArchive} disabled={!!busy}>
            {busy === 'archive' ? '압축 중…' : '오래된 기록 압축'}
          </button>
          {!info?.persisted && (
            <button class="ghost" onClick={() => requestPersistence().then(refresh)}>
              영구 저장 요청
            </button>
          )}
        </div>
        {msg && <p class="small">{msg}</p>}
        <p class="muted small">기록은 지우는 기능 없이 계속 쌓여요. 압축해도 분석에는 모두 포함됩니다.</p>
      </div>
    </div>
  );
}
