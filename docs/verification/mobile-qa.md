# 모바일 점검표 · 보드 캔버스와 메모 편집

- 점검한 코드: `main` `199066d` (fix(server): V13이 boards.parent_id 를 지우지 않아 배포를 되돌릴 수 있게 한다)
- 브라우저 엔진: Chromium 158.0.8127.18 (Playwright Chrome for Testing, headless). `isMobile`·`hasTouch`·deviceScaleFactor 2, 터치는 CDP `Input.dispatchTouchEvent`
- 실기기: 없음. `adb devices`에 기기가 없어 N 크기도 에뮬레이션으로 했다. 실기기만 판정할 수 있는 항목은 UNVERIFIED
- iPhone Safari: UNVERIFIED. Playwright WebKit 이 설치돼 있지 않다(새로 설치하지 않음)
- 점검일: 2026-12-13~14 (카드 moss/130). 스크린샷 폴더 이름은 스펙대로 `mobile-qa/2026-12-08/`
- 점검 보드: 새로 만든 로컬 보드 「QA130 모바일 점검 보드 긴 이름이 머리줄 밖으로 넘치는지 보는 용도」(40자). 끝난 뒤 지웠다
- 로그인: 가짜 세션(IndexedDB `moss-session`)으로 로컬 벽만 열었다. 서버 동기화는 없다
- 판 이동은 시험 도구로 마우스 휠을 썼다(한 손가락 팬이 안 돼서, C1). 휠 이동은 판정 대상이 아니다

모든 PASS·FAIL 은 흉내 낸 터치로 얻었다. 표의 판정에 「에뮬레이션」을 뜻하는 `(E)`를 붙인다.

## 판정 표

### R 반응형 · 크기 6개

| 항목 | S 360×740 | P 390×844 | N 411×915 | L 844×390 | T 768×1024 | W 1024×768 |
|---|---|---|---|---|---|---|
| R1 가로 스크롤 없음 | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) |
| R2 헤더·도크·줌 안·안 겹침 | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) |
| R3 도크 모드 | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) |
| R4 단추 44×44 이상 | FAIL(E) | FAIL(E) | FAIL(E) | FAIL(E) | FAIL(E) | FAIL(E) |
| R5 긴 이름·긴 제목 안 넘침 | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) |
| R6 돌려도 카드·도크 유지 | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) | PASS(E) |

### C 보드 조작 · P·L·T

| 항목 | P 390×844 | L 844×390 | T 768×1024 |
|---|---|---|---|
| C1 한 손가락 팬 | FAIL(E) | FAIL(E) | FAIL(E) |
| C2 두 손가락 확대·축소 | FAIL(E) | FAIL(E) | FAIL(E) |
| C3 탭 선택 → 조작 바, 빈 곳 탭 → 도크 | FAIL(E) | FAIL(E) | FAIL(E) |
| C4 이동 단추·길게 누르기로 옮기기 | FAIL(E) | FAIL(E) | FAIL(E) |
| C5 메모·할 일·사진 만들기 | PASS(E) | PASS(E) | PASS(E) |
| C6 더 보기 열고 닫기 | PASS(E) | PASS(E) | 해당 없음(넓은 도크) |
| C7 링크 탭·열기·주소 수정 | PASS(E) | PASS(E) | PASS(E) |
| C8 연결 | PASS(E) | PASS(E) | PASS(E) |
| C9 크기 | PASS(E) | PASS(E) | PASS(E) |
| C10 뒤로가기는 모드만 닫음 | PASS(E) | PASS(E) | PASS(E) |

### M 메모 편집 · P·L

| 항목 | P 390×844 | L 844×390 |
|---|---|---|
| M1 편집·새로고침 뒤 남음 | PASS(E) | PASS(E) |
| M2 뒤로가기로 닫아도 남음 | PASS(E) | PASS(E) |
| M3 키보드 위 입력 줄·닫기 단추 | PASS(E) | PASS(E) |
| M4 긴 메모 안만 스크롤 | PASS(E) | PASS(E) |
| M5 제목 고치면 앞면 바뀜 | PASS(E) | PASS(E) |
| M6 빈 새 메모 정책 | PASS(E) | PASS(E) |
| M7 한국어 조합 중 닫기 | UNVERIFIED(실기기 없음) | UNVERIFIED(실기기 없음) |

## 증거

경로는 이 파일 기준 `mobile-qa/2026-12-08/`이다.

### R

| 항목 | 증거 |
|---|---|
| R1 | 6 크기 모두 `scrollWidth` = `innerWidth` (360·390·411·844·768·1024). [S](mobile-qa/2026-12-08/R-S-360x740.png) · [P](mobile-qa/2026-12-08/R-P-390x844.png) · [N](mobile-qa/2026-12-08/R-N-411x915.png) · [L](mobile-qa/2026-12-08/R-L-844x390.png) · [T](mobile-qa/2026-12-08/R-T-768x1024.png) · [W](mobile-qa/2026-12-08/R-W-1024x768.png) |
| R2 | 사각형 x·y·w·h. 겹침 0건, 모두 화면 안. S: 머리 158,11,191×38 · 탭줄 11,60,338×41 · 줌 53,605,295×52 · 도크 31,664,299×56 · 간편모드 15,626,30×30. P: 머리 188,11 · 탭줄 11,60,368×41 · 줌 83,709 · 도크 46,768,299×56. N: 줌 104,780 · 도크 56,839. L: 머리 642,11 · 탭줄 11,60,822×41 · 줌 537,255,295×52 · 도크 273,314,299×56. T: 탭줄 11,11,284×30 · 줌 535,908,215×32 · 도크 127,948,454×56. W: 줌 791,716 · 도크 296,692,454×56. 단 카드를 고르면 간편모드 단추가 조작 바 첫 단추와 겹친다([C3-P](mobile-qa/2026-12-08/C3-P-selected.png), 카드 190) |
| R3 | `data-compact`: S·P·N·L true, T·W false. `(pointer: coarse)` 6 크기 모두 true. L 은 폭 1024 미만·높이 500 이하 규칙으로 좁은 화면 |
| R4 | 6 크기 공통 미달: 공유 52×24, 캔버스 48×24, 표 29×24, 계정 28×28, 탭 높이 26, 탭 닫기 19×19, 새 캔버스(+) 26×26, 마카 38×38, 간편모드 30×30, 카드 안 할 일 체크 12×12, 링크 「미리보기 가져오기」 97×23. 폰(S·P·N·L)은 Finder 열기 41×41. T·W 는 줌 막대 축소·확대 23×25, 100% 48×21, 내용 보기 37×25, 전체 보기·원점 26×25, 도크 도구 10개 40×40. 스크린샷은 R1 과 같다 |
| R5 | 탭 속 보드 이름(40자)이 말줄임으로 잘리고 탭 폭 141(폰)·156(T·W)px 로 화면 안. 긴 메모 카드(241×241) 밖으로 나간 글 요소 0개, 앞면은 「…」로 끝난다 |
| R6 | 「연결 대상 메모」를 가운데 둔 뒤 폭·높이를 바꿨다. 돌린 뒤 카드가 화면에 보이는 비율: S→740×360 0.71, P→844×390 0.67, N→915×411 0.65, L→390×844 0.39, T→1024×768 1.00, W→768×1024 1.00. 도크는 모두 화면 안, 폰은 좁은 화면 그대로, T·W 는 넓은 도크 그대로. 판 위치는 왼쪽 위 기준으로 남아 L→P 는 카드가 오른쪽으로 반쯤 잘린다. [P 전](mobile-qa/2026-12-08/R6-P-before.png) · [P→L](mobile-qa/2026-12-08/R6-P-rotated-844x390.png) · [L→P](mobile-qa/2026-12-08/R6-L-rotated-390x844.png) · [S](mobile-qa/2026-12-08/R6-S-rotated-740x360.png) · [N](mobile-qa/2026-12-08/R6-N-rotated-915x411.png) · [T](mobile-qa/2026-12-08/R6-T-rotated-1024x768.png) · [W](mobile-qa/2026-12-08/R6-W-rotated-768x1024.png) |

### C

| 항목 | 증거 |
|---|---|
| C1 | 빈 곳을 한 손가락으로 100,120 끌었다. 판 이동 P 14,16 · L 13,16 · T 13,16 에서 멈춤. 카드 좌표는 그대로. 끄는 중 `pointercancel`. 캔버스 루트 `touch-action: manipulation`(Canvas.tsx) 탓으로 보인다. [P](mobile-qa/2026-12-08/C1-P-after-pan.png) · [L](mobile-qa/2026-12-08/C1-L-after-pan.png) · [T](mobile-qa/2026-12-08/C1-T-after-pan.png) |
| C2 | 3배 벌리고 3배 오므렸다. 판 배율 P 1→1→0.94, L 1→1.67→1.39, T 1→1.67→1.39. 벌린 뒤 페이지 확대(visualViewport.scale) P 3.37, L 1.45, T 1.46. 두 손가락 모두 `pointercancel`. [P](mobile-qa/2026-12-08/C2-P-after-pinch-out.png) · [L](mobile-qa/2026-12-08/C2-L-after-pinch-out.png) · [T](mobile-qa/2026-12-08/C2-T-after-pinch-out.png) |
| C3 | 카드 탭 → 조작 바(`data-mobile-card-controls`) 뜸. 빈 곳 탭 → 조작 바 그대로(세 크기 모두). P 에서는 바가 넘쳐 「편집」이 x −32~16 으로 잘리고 밀어도 안 보인다(카드 190). [P](mobile-qa/2026-12-08/C3-P-selected.png) · [L](mobile-qa/2026-12-08/C3-L-selected.png) · [T](mobile-qa/2026-12-08/C3-T-selected.png) |
| C4 | 「↔ 이동」 단추 끌기: P 490,156→550,76, L 560,88→620,8 로 놓은 자리에 남음. T 는 이동 단추가 없다. 길게 누르기(650ms) 뒤 50,60 끌기: P·L·T 모두 10,12 만 움직이고 `pointercancel`. [P](mobile-qa/2026-12-08/C4-P-after-hold.png) · [L](mobile-qa/2026-12-08/C4-L-after-hold.png) · [T](mobile-qa/2026-12-08/C4-T-after-hold.png) |
| C5 | 메모·할 일·사진 각 1장씩 생김. P 에서 화면 가운데 기준 카드 중심 거리 메모 −137,40 · 할 일 −2,214 · 사진 0,48(모두 화면 안). 메모는 P·L 에서 편집 대화창이 열리고 제목 칸에 포커스, T 는 대화창 없이 카드 제목 칸에 포커스. [P 메모](mobile-qa/2026-12-08/C5-P-memo.png) · [P 생성](mobile-qa/2026-12-08/C5-P-created.png) · [L](mobile-qa/2026-12-08/C5-L-memo.png) · [T](mobile-qa/2026-12-08/C5-T-memo.png) |
| C6 | P·L: 더 보기 → 메모판·링크·텍스트·폴더 메뉴, 다시 누르면 메뉴 0개. T 는 넓은 도크라 더 보기가 없고 도구 10개(마카·메모판·메모·할 일·링크·사진·텍스트·인덱스·폴더·휴지통)가 다 보인다. [P](mobile-qa/2026-12-08/C6-P-more.png) · [L](mobile-qa/2026-12-08/C6-L-more.png) |
| C7 | 링크 카드 탭 → 새 탭 0개, 조작 바만 뜸. 「열기」 → 새 탭 1개(주소 그 카드 주소). 주소 수정 → 시트, 완료로 `p./l./t.example.org` 저장, 다음 시트에서 다른 주소 입력 뒤 취소 → 저장된 주소 그대로. [P](mobile-qa/2026-12-08/C7-P-link-edit.png) · [L](mobile-qa/2026-12-08/C7-L-link-edit.png) · [T](mobile-qa/2026-12-08/C7-T-link-edit.png) |
| C8 | 선택 → 연결 → 「연결할 카드를 누르세요」. 빈 곳 탭: 선 수 그대로, 연결 모드 유지. 자기 자신 탭: 그대로. 다른 카드 탭: P 1→2, L 2→3, T 3→4. 이미 이어진 두 카드는 다시 이어도 선이 늘지 않았다(중복 막힘). [P](mobile-qa/2026-12-08/C8-P-connected.png) · [L](mobile-qa/2026-12-08/C8-L-connected.png) · [T](mobile-qa/2026-12-08/C8-T-connected.png) |
| C9 | 크기 → 「폭 늘리기」 +16, 수치 300 입력. 폭 P 240→256→300, L 300→316→300, T 300→316→300. 판 위치·배율은 전후 같음(P 0.4823,−229,123). [P](mobile-qa/2026-12-08/C9-P-resize.png) · [L](mobile-qa/2026-12-08/C9-L-resize.png) · [T](mobile-qa/2026-12-08/C9-T-resize.png) |
| C10 | 주소 시트·연결 모드·크기 모드 각각 열고 `history.back()`: 세 모드 모두 닫힘, 주소는 같은 보드 `/b/…` 그대로(P·L·T). [P](mobile-qa/2026-12-08/C10-P-after-back.png) · [L](mobile-qa/2026-12-08/C10-L-after-back.png) · [T](mobile-qa/2026-12-08/C10-T-after-back.png) |

### M

조작 바의 「편집」이 P 에서 잘려(C3) M 은 카드의 「펼쳐서 편집」 → 대화창 「편집」 길로 열었다.

| 항목 | 증거 |
|---|---|
| M1 | 「옮길 메모」 본문에 `M1 P 저장 확인`·`M1 L 저장 확인` 입력 → 완료 → 새로고침 → 다시 열어 본문에 있음. [P](mobile-qa/2026-12-08/M1-P-typed.png) · [L](mobile-qa/2026-12-08/M1-L-typed.png) |
| M2 | 입력 뒤 `history.back()` → 대화창 닫힘, 주소 그대로, 다시 열면 `M2 P 뒤로`·`M2 L 뒤로` 있음 |
| M3 | `visualViewport.height`를 화면의 55%로 줄였다. P: 키보드 위 464, 대화창 8~456, 완료 단추 20~64, 커서 줄 167~186, 제목 칸 114~158. L: 키보드 위 215, 대화창 8~207, 완료 16~60, 커서 102~121(「보드로」는 짧은 화면에서 숨김). [P](mobile-qa/2026-12-08/M3-P-keyboard.png) · [L](mobile-qa/2026-12-08/M3-L-keyboard.png) |
| M4 | 40줄 메모를 위로 끌었다. 메모 스크롤 영역 scrollTop P 0→358(높이 1080/658), L 0→194(1080/204). 판 위치·배율은 그대로. [P](mobile-qa/2026-12-08/M4-P-scrolled.png) · [L](mobile-qa/2026-12-08/M4-L-scrolled.png) |
| M5 | 새 메모 제목을 `M5 P 새 제목`·`M5 L 새 제목`으로 바꾸고 완료 → 카드 앞면 글이 같은 제목. [P](mobile-qa/2026-12-08/M5-P-face.png) · [L](mobile-qa/2026-12-08/M5-L-face.png) |
| M6 | 도크 메모 → 바로 완료: 카드 1장 남고 새로고침 뒤에도 남음. `docs/specs/FEAT-memo-empty-keep.md` 「빈 메모를 지우지 않는다」와 같다 |
| M7 | 한국어 IME 조합은 CDP 키 입력으로 흉내 낼 수 없다. 실기기가 없어 UNVERIFIED |

## U 사용성 과업 · P 390×844

기준값이 없어 판정 대신 측정값만 쓴다. 탭 수는 스크립트가 최단 길로 누른 수, 시간은 자동 실행 시간이다(사람 시간이 아니고, 시험용 휠 이동 시간이 들어 있다).

| 과업 | 탭 수 | 걸린 시간 | 막힌 곳 | 증거 |
|---|---|---|---|---|
| U1 메모 쓰고 저장 | 2 (메모, 완료) + 키 입력 2번 | 3.1초 | 없음. 「이 기기에 저장됨」 표시 | [U1](mobile-qa/2026-12-08/U1-P.png) |
| U2 화면 밖 카드 찾아 열기 | 3 (끌기 시도, 전체 보기, 펼쳐서 편집) | 4.9초 | 한 손가락 끌기로 판이 15px 만 움직여 「전체 보기」로만 갈 수 있다. 전체 보기 뒤 카드가 33px 로 작다 → 카드 140 | [U2](mobile-qa/2026-12-08/U2-P.png) |
| U3 잘못 옮긴 카드 되돌리기 | 3 (선택, 이동 끌기, 반대로 끌기) | 19.8초 | 화면에 되돌리기 단추가 없다. 손으로 반대로 끌어 돌렸다(820,380 → 899,261 → 820,380, 시험은 같은 거리로 끌어 정확히 돌아왔지만 사람 손으로는 어렵다) → 카드 200 | [U3](mobile-qa/2026-12-08/U3-P.png) |
| U4 두 카드 선으로 잇기 | 3 (선택, 연결, 대상) | 18.2초 | 두 카드를 한 화면에 두려면 줌 막대 축소 2번이 더 필요하다(팬이 안 돼서, 카드 140). 선 4 → 5 | [U4](mobile-qa/2026-12-08/U4-P.png) |
| U5 링크 붙이고 열기 | 4 (더 보기, 링크, 완료, 열기) + 붙여넣기 1번 | 4.3초 | 없음. 새 탭 example.com | [U5](mobile-qa/2026-12-08/U5-P.png) |

## 찾은 문제와 질문 카드

고치지 않고 질문 카드로 올렸다.

| 문제 | 근거 항목 | 카드 |
|---|---|---|
| 한 손가락 끌기로 판이 거의 안 움직인다 | C1, U2, U4 | moss/140 |
| 두 손가락이 판 대신 페이지를 확대한다 | C2 | moss/150 |
| 빈 곳 탭으로 선택이 안 풀린다 | C3 | moss/160 |
| 길게 눌러 옮기기가 끊기고 T 에 이동 단추가 없다 | C4 | moss/170 |
| 44×44 미만 단추 | R4 | moss/180 |
| 폰 조작 바의 「편집」이 잘리고 간편모드 단추와 겹친다 | C3·M 중 발견 | moss/190 |
| 폰에 되돌리기 단추가 없다 | U3 | moss/200 |

## 하지 못한 것

- 실기기(Android·iPhone) 확인. C1·C2·C4 의 `pointercancel`은 Chromium 에뮬레이션에서 본 것이라 실기기에서 다시 봐야 한다
- iPhone Safari(WebKit 없음), M7 한국어 조합
- 실제 화면 회전 이벤트(`orientationchange`). R6 은 창 크기 바꾸기로 흉내 냈다
