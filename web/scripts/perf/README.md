# 캔버스 끊김 측정

판에 카드를 30·200·500장 깔고, 밀기·확대·끌기 같은 동작을 같은 입력으로 되풀이해 프레임 간격을 잰다.
격리된 크롬(임시 프로필)과 로컬 서버만 쓴다. 운영 서버와 사용자의 보드에는 닿지 않는다.

## 필요한 것

Node 22 이상, bun, 구글 크롬. 다른 자리의 크롬은 `CHROME_PATH` 로 준다.

## 돌리기

`web/` 에서 부른다.

```bash
bun install --frozen-lockfile
scripts/perf/build.sh                       # 배포용 빌드(API 주소는 아무도 안 듣는 로컬 포트)
bun scripts/perf/seed.ts                    # 시험 보드 3개 → scripts/perf/out/seed.json
node scripts/perf/measure.mjs --name desktop               # 약 25분
node scripts/perf/measure.mjs --name phone --device phone  # 폰 에뮬레이션, CPU 4배 감속
node scripts/perf/report.mjs scripts/perf/out/desktop.json # 마크다운 표
```

빨리 한 번 보려면 `--cards 200 --views fit --actions dragone,pan --reps 2` 처럼 줄인다.
재는 동안 빌드나 테스트를 같이 돌리지 않는다.

지난 결과와 판정은 [results](results/README.md) 에 있다.

원본 기록(프레임마다의 시각)은 `scripts/perf/out/*.json` 에 남는다. 커밋하지 않는다.

## 원인 실험

`experiments.mjs` 의 조건을 하나씩 켜고 기본과 번갈아 잰다.

```bash
# 스타일만 바꾸는 조건은 보통 빌드에서 된다
node scripts/perf/measure.mjs --name css --cards 200 --views fit --actions dragone --flags base,no-worldlayer,svg-layers
# 코드를 바꾸는 조건은 experiments.patch 를 얹은 임시 빌드가 필요하다
APP=$(scripts/perf/build-experiments.sh | tail -1)
node scripts/perf/measure.mjs --app "$APP" --name exp --cards 200 --actions dragmany --flags base,no-docwrite
node scripts/perf/report.mjs scripts/perf/out/exp.json --compare
```

`--trace` 를 붙이면 프레임당 비용을 스크립트·스타일·층 나누기(layerize)·래스터로 나누고, 크롬 DevTools 로 열 수 있는
트레이스를 `out/` 에 남긴다. 트레이스는 그 자체로 비용이 있어 수치표에는 쓰지 않는다.

`experiments.patch` 는 얹히지 않으면 앱 코드가 바뀐 것이다. 이 폴더의 측정은 그대로 되고, 실험만 다시 맞추면 된다.

## 보드 구성

| | 30장 | 200장 | 500장 |
|---|---|---|---|
| 메모 | 26 | 118 | 301 |
| 사진이 붙은 메모 | 0 | 8 | 19 |
| 할 일 | 1 | 16 | 32 |
| 링크 | 0 | 9 | 30 |
| 텍스트 | 1 | 16 | 33 |
| 사진 | 1 | 19 | 52 |
| 스티커 | 0 | 9 | 22 |
| 메모판(안에 메모 6장씩) | 1 | 5 | 11 |
| 연결선(카드의 15%) | 5 | 30 | 75 |
| 벽 획(카드의 20%, 점 60개씩) | 6 | 40 | 100 |

- 메모 본문은 25% 가 비었고, 45% 는 10~50낱말, 22% 는 문단 3~6개, 8% 는 문단 12~21개다. 메모 12% 쯤에 마카 획이 있다.
- 사진은 셋 중 하나가 4032×3024, 나머지가 1600×1200 이다. 카드마다 파일이 따로다.
- 가운데 18장(판 1, 판 안 메모 6, 끌 메모 1, 묶음 메모 10)은 장수와 상관없이 같다. 그래서 끌기는 장수만 다른 같은 동작이다.

## 재는 법

- **프레임 간격**: 이어진 두 `requestAnimationFrame` 의 vsync 시각 차. 60Hz 에서 제때면 16.7ms, 하나 놓치면 33.3ms 다.
- **놓친 프레임 %**: 그려야 했는데 못 그린 vsync 의 비율.
- **메인 ms/프레임**: 메인 스레드가 프레임마다 평균 일한 시간(CDP `Performance.getMetrics` 의 `TaskDuration`).
- **긴 작업**: `longtask` 가운데 50ms 넘는 것. 래스터·GPU 를 기다려 멈춘 것은 긴 작업에 안 잡히므로 `50ms 넘는 멈춤`(프레임 간격)을 함께 본다.
- **입력**: CDP `Input` 으로 보낸다. 크롬은 휠·마우스·터치 이동을 프레임당 한 번으로 묶어 주는데 디버거가 붙으면 이 묶기를 끈다.
  그래서 기본값은 프레임마다 한 번씩 보낸다. 묶지 않는 환경은 `--input 120` 으로 잰다.
- 배율 `work` 는 100%(폰 50%), `fit` 은 앱이 처음 열 때 맞춰 주는 전체 보기다.
- 탭이 가려진 기록은 버린다. `idle` 은 가만히 둔 기준이다.
