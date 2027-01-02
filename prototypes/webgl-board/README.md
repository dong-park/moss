# 그래픽 칩으로 그린 판 — 버릴 시험판

질문: 메모판을 WebGL로 그리면 아이패드 에어 4 사파리에서 확실히 부드러운가? 제품 코드가 아니다. 머지하지 않는다.

```bash
bun build.ts                                                  # dist/moss-webgl-board.html 한 장
python3 -m http.server 3145 --bind 127.0.0.1 --directory dist
node tools/check.mjs                                          # 크롬 터치 흉내 (PW=<playwright 폴더>)
swiftc -O tools/wk.swift -o tools/wk && tools/wk "http://127.0.0.1:3145/moss-webgl-board.html?auto=gl&n=200"
```

- `src/gl.ts` 그래픽 칩, `src/dom.ts` 지금 방식 흉내, `src/scene.ts` 시험 자료, `src/main.ts` 손동작·자동 시험.
- 라이브러리는 쓰지 않았다. 텍스처를 언제 올리고 버리는지가 시험의 핵심이라 PixiJS에 맡기면 무엇을 쟀는지 흐려진다.
- 사진과 달력은 `tools/gen-assets.mjs`가 그렸다. 종이와 글꼴은 `web/`의 파일을 빌드할 때 읽는다.

## 실제 앱과 다른 점

- DOM 방식은 React와 앱 저장소 없이 손으로 쓴 흉내다. 카드 모양과 화면 밖 카드 떼기 규칙만 같다.
- 멀리서 제목을 키우는 기능, 배지, 본문, 연결선, 선택, 공동 편집이 없다. 그래서 실제 앱이 이 흉내보다 무겁다.
- 확대는 5%~400%다. 앱은 2%~25600%다.
- 사진은 1200x900 JPEG 30장이다. 실제 사진은 더 클 수 있다.

## 맥에서 잰 참고값 (MacBook Air M3, 메모 200장, 1180x820 2배율)

아이패드 값이 아니다. 다른 작업이 함께 돌던 맥에서 쟀다. 방식마다 따로 연 값이고, CPU 가 절반 넘게 비었을 때다.

| | 그래픽 칩 | 지금 방식 흉내 |
|---|---|---|
| WKWebView 초당 장면 | 60 | 41 |
| WKWebView 느린 편(p95) / 가장 느린 장면 | 18 / 29ms | 72 / 188ms |
| 멀리서 밀기 · 확대 · 가까이 밀기 · 축소 p95 | 18 · 18 · 18 · 18ms | 127 · 141 · 18 · 97ms |
| 웹 프로세스 메모리 최대 / GPU 프로세스 최대 | 454 / 276MB | 1543 / 224MB |
| Chromium 초당 장면 / p95 | 60 / 18ms | 49 / 34ms |

맥이 더 바쁠 때도 WKWebView 그래픽 칩은 p95 18~20ms, 흉내는 63~79ms 였다. 메모리 최대는 그래픽 칩 454~552MB, 흉내 1457~1543MB.
실제 아이패드에서는 아직 재지 않았다(UNVERIFIED).
