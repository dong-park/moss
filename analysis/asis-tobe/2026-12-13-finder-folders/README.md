# Finder 폴더와 캔버스 탭 — AS-IS / TO-BE

- 질문: `/asis-tobe` (인자 없음). 대상은 [spec/finder-folders.md](../../../spec/finder-folders.md) 설계 초안이다.
- 유형: 빌드 전 확인. 장면 보드 5장이다.
- 결론: 폴더가 캔버스 위 카드에서 Finder 창 안의 트리로 옮겨간다. 캔버스는 탭으로 열린다. 그래서 폴더를 캔버스를 돌아다니지 않고 찾는다.
- 만든 시각: 2026-12-13 11:55 KST. 기준 커밋: moss `ba8421a`.

## 장면

| 장면 | 파일 | 번호 |
|---|---|---|
| 1 폴더를 찾는다 | png/s1.png | ① ② ③ |
| 2 캔버스를 연다 | png/s2.png | ④ ⑤ |
| 3 메모를 다른 캔버스로 옮긴다 | png/s3.png | ⑥ ⑦ |
| 4 기존 데이터와 공유가 바뀌는 모습 | png/s4.png | ⑧ ⑨ |
| 5 모바일에서 폴더를 찾고 옮긴다 | png/s5.png | ⑩ ⑪ |

## 출처

- 장면 1 AS-IS의 배경은 사용자가 준 실화면 스크린샷 `screens/canvas.png`다. 도크는 시안이다.
- 장면 2~5 AS-IS는 코드(`Breadcrumb.tsx`, `BoardPicker.tsx`, `cards/board/Content.tsx`)를 읽고 다시 그린 시안이다.
- TO-BE는 모두 미구현 제안이다.

## 확인 안 됨

- 헤더, 도크, 탭의 실제 배치와 색.
- 모바일 Finder 모양. 설계자 판단으로 그린 시안이다.

## 다시 찍기

`python3 board/gen.py` 다음에 `shot.sh`로 `board/*.dc.html`을 1840×880으로 찍는다.
