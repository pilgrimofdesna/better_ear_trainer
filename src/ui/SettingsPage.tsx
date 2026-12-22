import { useEffect, useRef, useState } from 'preact/hooks';
import { go, route } from './App';
import { settings, patch, DEFAULTS } from '../settings';
import { TIMBRES, type TimbreId } from '../audio/timbres';
import { audio, playEvents, setVolume } from '../audio/engine';
import { isBowed, loadVoices, playable } from '../audio/strings';
import type { ContextKind } from '../music/context';
import { DEGREE_LABELS, LABEL_KINDS, midiToHz, type LabelKind } from '../music/theory';
import { archiveOldTrials, exportBackup, exportBackupText, importBackup, storageInfo, requestPersistence } from '../data/db';
import { inViewer, saveViaViewer, uploadLog } from '../data/cloud';
import { isNative, shareBackup } from '../data/native';
import { loadStars } from './stars';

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

let asked = 0; // only the last ▶ sounds, however long its recordings take to decode
/** The last note is held; bowed voices play slowly enough to hear the bow and the slides. */
async function preview(id: TimbreId) {
  audio();
  const mine = ++asked;
  await loadVoices([id]);
  if (mine !== asked || !playable([id]).length || route.value !== 'settings') return playable([id]).length > 0;
  const step = isBowed(id) ? 0.5 : 0.28;
  // a cello speaks best an octave lower
  const events = [0, 4, 7, 12].map((semi, i) => ({ semi, t: i * step, dur: i === 3 ? 1.4 : step * 1.05, vel: 0.7, sustain: false }));
  playEvents(events, midiToHz(id === 'cello' ? 48 : 60), id);
  return true;
}

export function SettingsPage() {
  const s = settings.value;
  const [info, setInfo] = useState<Awaited<ReturnType<typeof storageInfo>> | null>(null);
  const [msg, setMsg] = useState('');
  const [silent, setSilent] = useState(''); // a voice this browser cannot decode
  const [busy, setBusy] = useState<DataJob | null>(null);
  const running = useRef(false); // state alone lets a fast double tap through
  const refresh = () => storageInfo().then(setInfo).catch(() => {});
  useEffect(() => void refresh(), []);

  /** One data job at a time; the export, import and archive buttons are disabled while it runs. */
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
        const day = new Date().toLocaleDateString('sv-SE'); // local date, YYYY-MM-DD
        if (isNative()) {
          // the Android WebView ignores download links: write the file and hand it to the share sheet
          const r = await shareBackup(`stellar-ear-backup-${day}.txt`, await exportBackupText());
          return r === 'shared' ? '백업 파일을 보냈어요' : '보내기를 취소했어요';
        }
        if (inViewer()) {
          // the artifact viewer blocks plain download links; it saves the file itself after asking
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
    input.value = ''; // so picking the same file again still fires onChange
    if (!f) return;
    void run(
      'import',
      async () => {
        const r = await importBackup(f);
        void loadStars().catch(() => {});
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
        <span>설정</span>
      </div>

      <div class="card">
        <h2>음색</h2>
        <p class="muted small">켜진 음색 중에서 문제마다 무작위로 골라요. 이름을 누르면 켜고 끄고, ▶로 미리 들어요.</p>
        {TIMBRES.map((t) => (
          <div class="spread">
            <button class={`chip ${s.timbres.includes(t.id) ? 'on' : ''}`} onClick={() => patch((x) => (x.timbres = toggle(x.timbres, t.id)))}>
              {t.name}
              {t.sustained ? ' · 지속음' : ''}
            </button>
            <button class="ghost" onClick={() => void preview(t.id).then((ok) => setSilent(ok ? '' : t.name))} aria-label={`${t.name} 미리 듣기`}>
              ▶
            </button>
          </div>
        ))}
        {silent && <p class="small">{silent} 녹음을 이 브라우저가 풀지 못해서, 문제에는 나오지 않아요.</p>}
        <p class="muted small">코드 문제는 글래스 벨을 빼고 골라요. 이 음색은 음마다 장10도 위 배음이 강해서 코드 성질이 흐려져요.</p>
        <p class="muted small">
          바이올린, 첼로, 합주, 기타는 실제 녹음이에요. 바이올린에 없는 낮은 음(G3 아래)과 건반 모드의 바이올린은 첼로가 대신 켜고, 코드 문제는 바이올린과 첼로 대신 합주가 켜요. 기록에도 실제로 켠 악기로 남아요.
        </p>
      </div>

      <div class="card">
        <h2>현악기 켜는 법</h2>
        <p class="muted small">위에서 바이올린, 첼로, 현악 합주를 켰을 때 쓰여요. 바꾼 뒤 위의 ▶를 누르면 바로 비교해 들을 수 있어요.</p>
        <div class="row">
          <span class="muted small">음 사이 미끄러지기</span>
          {(
            [
              ['off', '끊어서'],
              ['some', '살짝'],
              ['more', '길게'],
            ] as const
          ).map(([v, name]) => (
            <button class={`chip ${s.strings.slide === v ? 'on' : ''}`} onClick={() => patch((x) => (x.strings.slide = v))}>
              {name}
            </button>
          ))}
        </div>
        <label class="field">
          <span>비브라토</span>
          <input type="checkbox" checked={s.strings.vibrato} onChange={() => patch((x) => (x.strings.vibrato = !x.strings.vibrato))} />
        </label>
        <p class="muted small">미끄러지는 건 쉼 없이 이어지는 한 줄 선율에서만이에요. 새 음은 제 박자에 거의 다 도착해 있어서, 답할 음높이는 정확해요. 합주는 다섯 대가 최대 9센트씩 위아래로 어긋나 있고, 그 한가운데가 문제의 음이에요.</p>
      </div>

      <div class="card">
        <h2>맥락과 기준음</h2>
        <div class="row">
          {CONTEXTS.map((c) => (
            <button class={`chip ${s.contextKinds.includes(c.id) ? 'on' : ''}`} onClick={() => patch((x) => (x.contextKinds = toggle(x.contextKinds, c.id)))}>
              {c.name}
            </button>
          ))}
        </div>
        <div class="row">
          <span class="muted small">맥락 들려주기 (버튼)</span>
          {[
            [1, '매 문제'],
            [4, '4문제마다'],
            [12, '12문제마다'],
          ].map(([n, name]) => (
            <button class={`chip ${s.contextEvery === n ? 'on' : ''}`} onClick={() => patch((x) => (x.contextEvery = n as number))}>
              {name}
            </button>
          ))}
        </div>
        <label class="field">
          <span>두 번 이어 틀리면 맥락 다시 들려주기</span>
          <input type="checkbox" checked={!!s.rescue} onChange={() => patch((x) => (x.rescue = !x.rescue))} />
        </label>
        <p class="muted small">
          맥락을 한 번 듣고 여러 문제를 풀 때, 두 번 이어 틀리면 조를 놓친 것으로 보고 같은 맥락을 다시 들려줘요. 꺼 두면 그때 버튼으로 물어봐요. 멜로디와 화음 진행은 절반도 못 맞혀야 틀린 것으로 쳐요. 시험에서는 하지 않아요.
        </p>
        <label class="field">
          <span>기준음 연속 디튠 (±50센트, 버튼으로 답할 때)</span>
          <input type="checkbox" checked={s.detune} onChange={() => patch((x) => (x.detune = !x.detune))} />
        </label>
        <div class="row">
          <span class="muted small">개별 음 음역 (버튼)</span>
          {[-1, 0, 1, 2].map((o) => (
            <button
              class={`chip ${s.single.octaves.includes(o) ? 'on' : ''}`}
              onClick={() => patch((x) => (x.single.octaves = toggle(x.single.octaves, o).sort()))}
            >
              {o >= 0 ? '+' : ''}
              {o}
            </button>
          ))}
        </div>
      </div>

      <div class="card">
        <h2>직접 고른 디그리</h2>
        <p class="muted small">고르면 두 훈련 모두 "직접 선택" 세트를 써요. 홈에서 프리셋을 누르면 다시 프리셋으로 돌아갑니다.</p>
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
        <h2>딕테이션 구성</h2>
        <label class="field">
          <span>반음계 음이 든 멜로디 비율 ({Math.round((s.dictation.chromaticShare ?? 0.3) * 100)}%)</span>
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
        <p class="muted small">크로매틱처럼 음계 전체에 반음계 음을 더한 세트에만 적용돼요. 나머지 멜로디는 음계음만으로 나와요.</p>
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
        <div class="row">
          <span class="muted small">답할 음</span>
          {(
            [
              ['all', '전부'],
              ['last', '마지막 음만'],
              ['mix', '섞기'],
            ] as const
          ).map(([v, name]) => (
            <button class={`chip ${(s.dictation.answer ?? 'all') === v ? 'on' : ''}`} onClick={() => patch((x) => (x.dictation.answer = v))}>
              {name}
            </button>
          ))}
        </div>
        <label class="field">
          <span>옥타브까지 답하기</span>
          <input type="checkbox" checked={!!s.dictation.octave} onChange={() => patch((x) => (x.dictation.octave = !x.dictation.octave))} />
        </label>
        <p class="muted small">
          켜면 건반이 세 옥타브로 늘어나 좌우로 넘겨요. 음마다 위로 갈지 아래로 갈지가 반반이라(sol 다음 re가 올라갈 수도 내려갈 수도 있어요) 이름만으로는 방향을 알 수 없어요. 첫 음은 어느 옥타브에 눌러도 되고, 그 뒤 음은 첫 음 기준으로 맞는 옥타브에 눌러야 정답이에요.
        </p>
        <p class="muted small">"쉼"과 "으뜸음"은 앞 음의 기억을 흐리게 해서, 다음 음을 앞 음이 아니라 으뜸음에 대고 듣게 도와요. "마지막 음만"은 앞 음은 흘려듣고 끝 음의 자리만 답하는 연습이에요.</p>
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
        <h2>코드 구성</h2>
        <label class="field">
          <span>sus4와 sus2 나눠 답하기</span>
          <input type="checkbox" checked={s.chord.splitSus} onChange={() => patch((x) => (x.chord.splitSus = !x.chord.splitSus))} />
        </label>
        <p class="muted small">켜면 sus 버튼이 둘로 나뉘고, sus 코드는 늘 기본 위치로 나와요. Csus2와 Gsus4는 같은 세 음이라, 자리바꿈이 섞이면 귀로 가를 수 없어요.</p>
        <div class="row">
          <span class="muted small">근음 음역</span>
          {(
            [
              [0, '가운데 (F3–E4)'],
              [1, '높게 (F4–E5)'],
            ] as const
          ).map(([o, name]) => (
            <button
              class={`chip ${s.chord.octaves.includes(o) ? 'on' : ''}`}
              onClick={() =>
                patch((x) => {
                  // a chord needs a register: the last one stays on
                  const next = toggle(x.chord.octaves, o).sort((a, b) => a - b);
                  if (next.length) x.chord.octaves = next;
                })
              }
            >
              {name}
            </button>
          ))}
        </div>
        <p class="muted small">자리바꿈과 들려주기 방식은 홈 화면에서 바꿔요.</p>
      </div>

      <div class="card">
        <h2>화면과 진행</h2>
        <label class="field" for="label-big">
          <span>음 이름 (크게)</span>
          <select id="label-big" value={s.label ?? 'degree'} onChange={(e) => patch((x) => (x.label = (e.target as HTMLSelectElement).value as LabelKind))}>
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
          <span>틀리면 정답과 고른 답을 이어서 들려주기</span>
          <input type="checkbox" checked={s.autoCompare ?? true} onChange={() => patch((x) => (x.autoCompare = !(x.autoCompare ?? true)))} />
        </label>
        <label class="field">
          <span>누를 때와 틀렸을 때 진동</span>
          <input type="checkbox" checked={!!s.vibrate} onChange={() => patch((x) => (x.vibrate = !x.vibrate))} />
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
        <button class="ghost" onClick={() => (settings.value = structuredClone(DEFAULTS))}>
          설정 기본값으로
        </button>
      </div>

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
        {isNative() && (
          <p class="small">
            앱의 기록은 Claude 링크의 기록과 따로 쌓여요. 링크에서 백업을 내보내 여기서 가져오면 합쳐져요 (같은 기록은 한 번만 들어가요). 진단을 받으려면 여기서 백업을 보내고 그 파일을 Claude 대화에 올려 주세요.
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
            <input type="file" accept=".gz,.txt,application/gzip,text/plain" style={{ display: 'none' }} disabled={!!busy} onChange={doImport} />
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
