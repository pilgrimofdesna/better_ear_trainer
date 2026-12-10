# Stellar Ear — 기능 청음 트레이너

조성 맥락을 듣고 음의 자리(스케일 디그리)를 맞히는 웹앱. 개발 계획은 [docs/02-dev-plan.md](docs/02-dev-plan.md).

## 폰(S25)에서 쓰기

1. PC에서 `start-phone.bat`을 더블클릭 (빌드 후 서버가 켜짐)
2. 처음 한 번 Windows 방화벽 창이 뜨면 **개인 네트워크 허용**
3. 같은 와이파이의 폰 크롬에서 창에 나온 `Network` 주소로 접속 (지금 PC는 `http://192.168.0.4:5173`)
4. 무음 모드여도 소리가 나도록 미디어 볼륨을 올려 주세요

지금은 http로 열리기 때문에 홈 화면 설치(오프라인)와 "영구 저장"은 안 돼요. 기록은 폰 브라우저에 쌓이니, 가끔 **설정 → 백업 내보내기**를 눌러 두세요. HTTPS로 올리면(GitHub Pages 등) 설치와 영구 저장이 켜집니다.

**늘 같은 주소로 접속하세요.** 브라우저는 기록을 주소(IP와 포트)마다 따로 저장해서, 주소가 바뀌면 기록이 빈 것처럼 보여요 (지워진 건 아니고 옛 주소에 그대로 있어요). 지금 쓰는 주소는 **설정 → 기록 데이터**에 나와요.

- 포트는 5173으로 고정이에요. 이미 서버(다른 `start-phone.bat` 창이나 `npm run dev`)가 켜져 있으면 다른 포트로 옮기지 않고 `Port 5173 is already in use` 오류를 내니, 켜져 있는 창을 닫고 다시 실행하세요.
- 공유기가 PC의 IP를 바꾸지 않도록 공유기 설정에서 PC에 **고정 IP(DHCP 예약)**를 걸어 두세요.

기록은 **기기별 브라우저에** 저장돼요. PC에서 푼 기록과 폰에서 푼 기록은 따로 쌓이고, 한쪽에서 백업을 내보내 다른 쪽에서 가져오면 합쳐져요. 같은 백업을 여러 번 가져와도 중복되지 않아요.

## 개발

```bash
npm install
npm run dev:local   # PC 안에서만 (http://localhost:5173)
npm run dev         # 같은 와이파이의 폰에서도 접속
npm test            # 음악 이론, 멜로디 생성기, 키 판정, 적응형 출제 시뮬레이션, 기록 DB(가져오기 병합, 압축)
npm run build
```

## 구조

| 경로 | 내용 |
|---|---|
| `src/music/theory.ts` | 디그리, 스케일, 해결 선율 |
| `src/music/context.ts` | 맥락 풀 (카덴스, 드론, 스케일, 아르페지오; 보이싱·음역·최상단 음 무작위) |
| `src/music/keyfinder.ts` | Krumhansl–Schmuckler 상관 + Temperley 정규화 베이지안 24조 로그 우도 판정 |
| `src/music/melody.ts` | 전조를 피하는 자유 선율 생성기 + 조성 선명도(`requireClearKey`) 제어 |
| `src/music/grammar.ts` | 3단계 크로매틱 오퍼레이터 문법(다이아토닉 샌드위치·라인 클리셰·무앵커) + 패리티 최소 대조쌍 |
| `src/music/poly2.ts` | 2성부 외성 대위(`poly2`: 파르티멘토 스키마, 이종/동일 음색, 저음 선점 입력) |
| `src/music/pad.ts` | 4성부 현악 패드 화성 기능 청킹 & 내청 아르페지오 분해(`pad`) |
| `src/music/guidetone.ts` | 연속 현악 패드 내 반음계 가이드톤 실핏줄 추적(`guidetone`) |
| `src/audio/` | Web Audio 합성 음색 6종 + `string_pad` 4성부 엔벨로프, keep-alive, 재생 엔진 |
| `src/session/question.ts` | 5종목 통합 문제 생성 (문맥 감쇠 6문항 블록, 선법 블록, 대조 쌍 직교화, 스펄링 부분 보고) |
| `src/adaptive/` | 베타 약점 모델, `sInt:` 방향·크기 음정 패턴, EMA 12×12 볼츠만 샘플러, 3-Up 1-Down 속도 계단법, 통계 |
| `src/data/db.ts` | IndexedDB `schema: 3` 추가 전용 기록(v2 하위 호환), gzip 보관, 백업 병합 |
| `src/ui/` | 화면 (5종목 홈, 훈련, 통계, 설정, 밤하늘 배경) |
