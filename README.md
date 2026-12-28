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

## 안드로이드 앱 (APK)

웹앱을 Capacitor로 감싼 앱이에요. 앱 이름은 Stellar Ear, 패키지는 `io.github.pilgrimofdesna.stellarear`.

- **설치**: `app-debug.apk`를 폰에 옮기고 파일 앱에서 열기. 처음 한 번 "출처를 알 수 없는 앱 설치"를 그 파일 앱에 허용해야 해요. 디버그 키로 서명돼 있어서 Play 프로텍트가 경고를 띄울 수 있어요 (그래도 설치를 누르면 돼요).
- **기록은 앱 안에 따로 쌓여요.** Claude 링크(아티팩트)나 브라우저의 기록과는 별개예요. 링크에서 **설정 → 백업 내보내기**로 파일을 받아 앱의 **백업 가져오기**로 넣으면 합쳐져요. 앱의 **백업 내보내기**는 공유 창을 열어요 (드라이브, 파일, 메신저로 보내기).
- **뒤로 가기**: 어느 화면에서든 홈으로, 홈에서는 앱을 내려요.

빌드 (PC에 Android Studio가 있어야 해요):

```bash
npm run build && npx cap sync android
cd android && ./gradlew assembleDebug   # → android/app/build/outputs/apk/debug/app-debug.apk
```

`JAVA_HOME`은 Android Studio에 든 JDK(`C:\Program Files\Android\Android Studio\jbr`)를 가리키면 돼요. `@capacitor/filesystem`이 Java 21 도구를 요구하지만 `android/build.gradle`이 그 요구를 실행 중인 JDK로 돌려요 (바이트코드는 Java 21 그대로).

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
| `src/music/melody.ts` | 전조를 피하는 멜로디 생성 + Krumhansl–Schmuckler 검증 |
| `src/audio/` | Web Audio 합성 음색 7종(피아노는 `piano.ts`), 재생 엔진 |
| `src/session/question.ts` | 연속 기준음(±50센트), 랜덤/편향 문제 생성 (약점 → 같은 조에서 헷갈리는 짝) |
| `src/adaptive/model.ts` | 4문제 블록(랜덤 2 + 편향 2), 장/단조별 약점 패턴 베타 모델, 혼동 짝, 난이도 조절, 틀린 음 다시 내기 |
| `src/adaptive/stats.ts` | 랜덤 vs 약점 비교, 찍기 보정(오경보율, d′), 음별 숙련 단계, 딕테이션 오류 유형, 신뢰 구간 |
| `src/data/db.ts` | IndexedDB 추가 전용 기록, gzip 보관, 백업과 기기 간 병합 |
| `src/music/chords.ts` | 3화음 성질 6종(Maj, min, dim, aug, sus4, sus2), 자리바꿈, 답 버튼 |
| `src/session/chordQuestion.ts`, `src/adaptive/chord.ts` | 코드 문제 출제(근음·음역·음색·들려주기), 코드별 약점 모델과 통계 |
| `src/music/progression.ts`, `src/music/unfold.ts` | 조 안의 화음 진행과 보이싱, 그 화음을 펼침화음과 두 성부로 풀어 짓기 |
| `src/session/progressionQuestion.ts`, `src/session/progressionScenes.ts`, `src/adaptive/progression.ts` | 화음 진행 문제 출제, 답한 뒤 들려주는 장면, 화음별 약점 모델과 통계 |
| `src/session/keyboard.ts`, `src/session/exam.ts`, `src/session/rescue.ts` | 건반 모드, 시험 모드, 조 되찾기 |
| `src/session/heard.ts` | 들린 대로 답하기: 모르겠음, 답한 뒤 남기는 들린 음 |
| `src/data/native.ts` | 안드로이드 앱에서만: 백업 공유, 뒤로 가기 |
| `src/ui/` | 화면 (홈, 훈련, 코드 훈련, 화음 진행 훈련, 통계, 설정, 밤하늘과 은하) |
