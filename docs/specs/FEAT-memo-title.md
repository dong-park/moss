# FEAT-memo-title · 메모 제목

> 메모마다 본문과 따로 제목을 단다. 캔버스에서 멀리 훑어봐도 어느 메모가 무슨 내용인지 알아볼 수 있다.

**Status**: 구현 완료(브라우저 수동 확인 대기 — AC-1·4·5·7)
**Owner**: dong-park
**Estimated**: M
**상위 스펙**: [[FEAT-sticky-redesign]]
**Started**: 2026-09-19

---

## 1. 목표 (Job Statement)

캔버스에 메모가 여럿 붙어 있으면 앞면이 본문 첫 줄부터 그대로 보여서 서로 구분하기 어렵다. 메모마다 본문과 따로 한 줄 제목을 달아, 앞면 맨 위에 굵게 보이게 한다. 제목은 창에서 고치고, 검색과 AI 연결 찾기에도 쓰인다.

## 2. 범위

### 포함 (in-scope)

- 메모 행에 제목 필드를 새로 둔다. 제목은 한 줄 글자이고 비어 있어도 된다.
- 제목이 있으면 앞면 맨 위에 제목 줄을 그린다. 본문은 그 아래에서 시작한다.
- 메모 창의 본문 위에 제목 입력 줄을 둔다. 창에서 제목을 쓰고 고치고 지운다.
- 제목 줄은 앞면과 창에서 같은 위치, 같은 높이, 같은 글꼴로 그린다.
- 펜 선의 기준 상자는 본문 상자로 고정한다. 제목을 달거나 지워도 기존 펜 선이 본문 글자에서 어긋나지 않는다.
- 전문 검색이 제목도 찾는다.
- AI 임베딩 입력에 제목을 넣는다.
- 여러 탭 동기화가 제목 변경도 옮긴다.
- 새 글자는 전부 i18n 키로 둔다.

### 제외 (비목표)

- 제목 위에 펜으로 그리기. 펜은 본문 상자 안에서만 그린다.
- 제목 서식. 굵게·링크·위키링크·마크다운 문법을 제목에 넣지 않는다. 제목은 평문이다.
- 본문 첫 줄을 제목으로 자동 채우기. 사용자 결정 D2가 뒤집기 전까지 하지 않는다.
- 옛 메모 이관. 제목이 없는 메모는 지금처럼 보인다.
- 메모판·파일함·코멘트 카드의 제목. 메모 종류만 대상이다.
- 내보내기와 외부 브리지가 제목을 싣는 일. 다음 iteration으로 미룬다.
- 제목으로 정렬하거나 목록 보기를 만드는 일.

## 3. 수용 기준 (Acceptance Criteria)

### AC-1 — 창에서 제목을 단다
- **Given** 제목이 없는 메모의 창을 연다.
- **Then** 본문 위에 빈 제목 입력 줄이 있고, 흐린 "제목" 안내 글자가 보인다.
- **When** 제목 줄에 "주간 회고"를 쓰고 창을 닫는다.
- **Then** 앞면 맨 위에 "주간 회고"가 본문보다 크고 굵게 보인다.
- **And** 새로고침해도 제목이 남아 있다.

### AC-2 — 제목이 없으면 앞면은 지금과 같다
- **Given** 제목이 비었거나 공백뿐인 메모다.
- **Then** 앞면에 제목 줄이 없다. 본문이 지금처럼 맨 위에서 시작한다.
- **And** 저장된 제목 값은 비어 있다. 공백 문자열을 저장하지 않는다.

### AC-3 — 안내 글자는 겹치지 않는다
- **Given** 제목도 본문도 빈 메모의 창을 연다.
- **Then** 제목 줄에는 "제목" 안내가, 본문에는 "무슨 생각이 드나요?" 안내가 따로 보인다.
- **And** 앞면에는 제목 안내가 보이지 않는다. 본문 안내는 [[FEAT-memo-learnability]]의 규칙 그대로다.

### AC-4 — 펜 선이 어긋나지 않는다
- **Given** 본문 "회의록" 글자 위에 펜으로 동그라미를 그린 메모다. 제목은 없다.
- **When** 창에서 제목 "9월 회의"를 단다.
- **Then** 창과 앞면 모두에서 동그라미가 여전히 "회의록" 글자 위에 있다.
- **When** 제목을 다시 지운다.
- **Then** 동그라미가 여전히 "회의록" 글자 위에 있다.

### AC-5 — 앞면과 창의 제목 줄이 같다
- **Given** 제목이 있는 메모다.
- **Then** 창의 스크롤을 맨 위에 두면, 앞면은 창을 위에서부터 자른 모습과 같다.
- **And** 제목 줄 높이는 앞면과 창에서 같은 픽셀 값이다. 제목 길이와 무관하게 한 줄 높이로 고정된다.

### AC-6 — 긴 제목
- **Given** 제목 입력 줄에 90자를 붙여 넣는다.
- **Then** 제목에는 앞의 80자만 남고, 넘친 글은 본문 첫머리로 간다(2027-01 보강). 글자를 버리지 않는다.
- **And** 원래 본문은 그 뒤에 빈 줄로 갈라 그대로 남는다. 넘친 글의 줄바꿈은 본문에서 산다.
- **And** 「제목 80자를 넘은 글은 본문에 넣었어요」를 편집마다 처음 한 번, 그리고 붙여넣을 때 알린다.
- **And** 제목 칸에서 ⌘Z 한 번이면 제목과 본문이 함께 돌아간다.
- **And** 인덱스·할 일 앞면과 메모 표의 제목 칸은 이 규칙을 따르지 않는다. 지금처럼 80자에서 자른다.
- **And** 앞면에서 컬럼 폭을 넘는 제목은 한 줄에서 말줄임표로 끝난다. 두 줄로 넘어가지 않는다.
- **And** 줄바꿈이 섞인 글을 붙여 넣으면 줄바꿈이 공백 한 칸으로 바뀐다.

### AC-7 — 키보드
- **Given** 창의 제목 줄에 커서가 있다.
- **When** Enter를 누른다.
- **Then** 커서가 본문 맨 앞으로 간다. 본문에 줄이 생기지 않는다.
- **When** 본문 맨 앞에서 위 화살표를 누른다.
- **Then** 커서가 제목 줄 끝으로 간다.

### AC-8 — 검색이 제목을 찾는다
- **Given** 제목이 "주간 회고"이고 본문에 "회고"라는 말이 없는 메모다.
- **When** 검색창에 "회고"를 친다.
- **Then** 그 메모가 결과에 나오고 캔버스에서 강조된다.

### AC-9 — 임베딩이 제목을 쓴다
- **Given** AI 옵트아웃이 꺼진 메모다.
- **When** 본문은 그대로 두고 제목만 바꾼다.
- **Then** 그 메모가 임베딩 큐에 한 번 들어간다.
- **And** 제목과 본문이 모두 그대로면 큐가 캐시 적중으로 건너뛴다.
- **And** 옵트아웃이 켜진 메모는 제목이 바뀌어도 서버로 나가지 않는다.

### AC-10 — 다른 탭
- **Given** 같은 메모를 두 탭에서 열어 두었다.
- **When** 한 탭에서 제목을 바꾼다.
- **Then** 다른 탭의 앞면 제목이 따라 바뀐다.

## 4. 경계 조건

### 입력 범위

- 제목은 평문 한 줄이다. 최대 80자다.
- 앞뒤 공백은 저장할 때 잘라낸다. 자른 뒤 비면 제목이 없는 것으로 저장한다.
- 줄바꿈과 탭은 공백 한 칸으로 바꾼다.
- 이모지와 한글 조합 입력은 그대로 받는다. 한글 조합 중에는 글자 수 자르기를 미룬다.

### 저장

- 제목 저장은 본문 저장과 같은 300ms 디바운스 경로를 탄다.
- 창을 닫거나 탭을 떠날 때 남은 저장을 바로 내보낸다. 본문 자동저장 가드와 같은 방식이다.
- 되돌리기는 본문 편집과 같은 수준으로 둔다. 본문이 전역 되돌리기에 안 잡히면 제목도 안 잡힌다.

### 호환

- 옛 메모 행에는 제목 필드가 없다. 없는 값은 빈 제목으로 읽는다.
- 인덱스 없는 필드라서 DB 버전을 올리지 않는다. 이관 코드도 없다.
- 옛 백업 파일을 가져오면 제목 없는 메모로 들어온다.

### 동시성

- 두 탭이 같은 메모의 제목을 동시에 고치면 나중 저장이 이긴다. 본문과 같은 규칙이다.

### 실패 모드

- 저장이 실패하면 본문 저장 실패와 같은 알림을 쓴다. 제목 전용 알림은 만들지 않는다.

## 5. 상태 모델

해당 없음. 제목은 있음과 없음 두 값뿐이고, 없음은 빈 값으로 표현한다. "공백만 있는 제목"은 저장소에 있을 수 없다.

## 6. 기술 결정

- **제목은 메모 행의 새 필드에 둔다.** 본문 첫 줄 헤딩을 제목으로 보면 사용자가 쓴 헤딩과 구분이 안 된다. 앞면에서 제목만 따로 굵게 보이거나 따로 검색 가중치를 주기도 어렵다.
- 새 필드는 인덱스를 걸지 않는다. 펜 overlay와 메모판 소속 필드가 이미 같은 방식으로 들어갔다. DB 버전을 올리지 않아도 된다.
- **펜 선은 본문 상자 기준이다.** 제목 줄은 펜 상자 바깥, 바로 위에 둔다. 기존 본문 컬럼 상자는 폭·여백·글자 크기를 하나도 바꾸지 않는다. 그래서 제목을 달거나 지워도 펜 좌표 원점이 본문 글자와 같이 움직인다.
- **제목 줄은 공용 컴포넌트 하나로 그린다.** 앞면과 창이 같은 컴포넌트를 쓰고, 높이를 상수로 고정한다. 글자는 한 줄에서 자르고 줄바꿈하지 않는다. 그래서 제목 길이가 높이를 바꾸지 않는다.
- 제목 줄은 창의 스크롤 영역 안, 본문 컬럼 바로 위에 둔다. 서식 툴바 아래다. 앞면이 "창을 위에서부터 자른 모습"이 되려면 제목이 본문과 같이 스크롤돼야 한다.
- 제목이 빌 때 앞면은 제목 줄을 그리지 않고, 창은 입력 줄을 그린다. 펜은 본문 기준이라 이 차이가 펜 위치에 영향을 주지 않는다.
- 제목 편집 조작은 메모판 이름표와 맞춘다. 한 줄 입력, Enter로 확정, 글자 수 상한이 같다. 다만 이름표는 판 위에 뜨는 칩이고, 메모 제목은 종이 안의 첫 줄이다. 겉모양은 따로 간다.
- 검색은 제목과 본문 평문을 이어 붙인 글에서 찾는다. 점수 규칙은 그대로다.
- 임베딩 입력은 "제목 + 빈 줄 + 본문"이다. 해시가 이 입력 전체로 계산되므로 제목만 바뀌어도 한 번 다시 임베딩된다.

## 7. 시각·인터랙션

- 앞면 제목 줄은 본문보다 한 단계 큰 굵은 글씨다. 종이 질감 배경 위에 그대로 올린다. 구분선이나 칩 배경은 두지 않는다.
- 제목 줄은 본문 컬럼과 같은 720px 폭, 같은 좌우 여백을 쓴다. 그래서 제목과 본문 왼쪽 끝이 맞는다.
- 앞면 아래쪽 배지는 지금 자리 그대로다. 제목은 위쪽이라 서로 겹치지 않는다.
- 창 헤더의 "메모 편집" 글자는 그대로 둔다. 제목 입력 줄은 헤더가 아니라 본문 위에 있다.
- 앞면에서 제목 줄을 누르면 본문 글자를 누를 때와 같다. 카드 선택과 끌기로 남는다.

## 8. 비기능 요구사항

- 제목 줄을 더해도 메모 100개 캔버스의 첫 그리기 시간이 지금보다 5% 넘게 늘지 않는다.
- 제목 입력 줄에는 접근성 이름이 있다. 스크린리더가 "메모 제목"으로 읽는다.
- 제목 입력 한 글자마다 캔버스 전체가 다시 그려지지 않는다. 해당 메모만 다시 그린다.

## 9. 사용자 결정 필요

> 2026-09-20 확정: D1 "v1은 창에서만", D2 "안 한다" — 아래 추천대로.

- **D1 — 앞면에서 바로 고치기.** 확정: **v1은 창에서만**. 앞면 편집 모드에 제목 입력까지 넣으면 본문 에디터의 포커스·Esc·blur 확정 흐름과 얽힌다. 창만 쓰면 이 흐름을 건드리지 않는다. 앞면 편집이 꼭 필요하면 다음 iteration에서 붙인다.
- **D2 — 제목 자동 채움.** 확정: **안 한다**. 본문 첫 줄을 제목으로 보여주면 제목 없는 메모도 굵은 줄이 생겨 구분이 쉬워진다. 하지만 사용자가 쓰지 않은 제목이 보이고, 본문 첫 줄이 두 번 보인다.

## 10. 검증 방법 (DOD)

- `pnpm tsc --noEmit` 오류 0.
- `pnpm vitest run` 전부 통과. 새 테스트는 아래를 덮는다.
  - 제목 정규화: 공백 자르기, 줄바꿈 치환, 80자 자르기, 빈 값.
  - 행과 카드 변환, 저장 경로, 여러 탭 동기화에서 제목이 빠지지 않는다.
  - 검색이 제목만 맞는 메모를 찾는다.
  - 임베딩 입력이 제목을 포함하고, 제목만 바뀌면 해시가 달라진다.
  - 제목 줄 컴포넌트가 제목 길이와 무관하게 같은 높이 상수를 쓴다.
- 수동 확인. AC-1, AC-4, AC-5, AC-7을 브라우저에서 직접 본다. AC-4는 제목 달기 전후 스크린샷을 남긴다.

## 11. 구현 메모

### 조사 근거

- 메모 행 타입: `web/src/state/db/schema.ts:31-62`. `overlay`(:51)와 `frameId`(:57)가 인덱스 없는 선택 필드 선례다. stores 정의는 :153-159, 최신 버전 v5(:207)는 `storesV4`를 그대로 쓴다. `title?: string`을 더해도 stores 변경이 없다.
- 카드 타입: `web/src/state/workspace.ts:100`(`overlay` :120). 행→카드 변환 :846, 카드→행 저장 `persistCard` :952-984, 임베딩 enqueue :962.
- 여러 탭 동기화 변환: `web/src/state/db/liveSync.ts:253`.
- 앞면 렌더: `web/src/components/workspace/cards/text/Content.tsx:103-123`. 본문 컬럼 div가 `relative` + 폭 `MEMO_CONTENT_WIDTH` + padding `6px 9px` + `text-[13px]`이고 `DrawingLayer`의 기준 상자다. 배지는 :126, 컬럼 바깥 박스 기준.
- 창 렌더: `web/src/components/workspace/cards/_shared/MarkdownEditor.tsx:144-187`의 `ExpandedMarkdownEditor`. 스크롤 영역 :175, 본문 컬럼 :177-183. SSR 폴백 :156-166도 같은 구조다. 호출자는 `MemoExpandDialog.tsx:122-138`.
- 펜 레이어: `DrawingLayer.tsx:68-69`가 `absolute inset:0` — 가장 가까운 `relative` 조상, 즉 본문 컬럼 div를 덮는다.
- 컬럼 폭 상수와 1:1 규칙: `web/src/components/workspace/cards/_shared/memoLayout.ts:12`. 상위 스펙 [[FEAT-sticky-redesign]] §6 첫 항목과 AC-8.
- 본문 placeholder: `web/src/components/workspace/cards/_shared/markdownPlaceholder.ts:27-53`, 키 `workspace.memo.placeholder.hint`(`web/src/i18n/messages/ko.json:13-15`).
- 검색: `web/src/state/memoSearch.ts:87-120` `searchMemos`, 평문 캐시 `cachedPlainText` :51. 현재 `card.content`만 읽는다.
- 임베딩: `persistCard`가 `enqueueEmbedRaw(card.id, content, aiOptOut)`로 본문만 넘긴다. 해시는 `web/src/state/ai/embeddingQueue.ts`가 입력 문자열로 계산한다.
- 메모판 이름표: `web/src/components/workspace/cards/frame/Content.tsx:46-89`. `maxLength={40}`, Enter 확정, Esc 취소, 더블클릭 진입.

### 설계 요지 — 펜 1:1

```
앞면 박스(overflow hidden)
└ 폭 720 래퍼
  ├ MemoTitleRow        ← 제목 있을 때만. 고정 높이 MEMO_TITLE_ROW_HEIGHT
  └ 본문 컬럼 div(relative, padding 6/9, 13px)  ← 지금 그대로
     ├ MarkdownEditor
     └ DrawingLayer(absolute inset 0)  ← 좌표 원점 = 본문 컬럼

창 스크롤 영역(overflow auto)
└ 폭 720 래퍼
  ├ MemoTitleRow(editable) ← 항상. 같은 높이 상수
  └ 본문 컬럼 div  ← 지금 그대로
```

- `MemoTitleRow`는 `_shared/`에 새로 둔다. 높이 상수 `MEMO_TITLE_ROW_HEIGHT`는 `memoLayout.ts`에 둔다. `white-space: nowrap` + `text-overflow: ellipsis`로 높이를 고정한다.
- 본문 컬럼 div의 className·style은 바꾸지 않는다. 이것이 기존 overlay 좌표를 보존하는 조건이다.

### 건드릴 파일

- `web/src/state/db/schema.ts` — `Note.title?`.
- `web/src/state/workspace.ts` — `Card.title?`, 행↔카드 변환, `persistCard`, 새 액션 `setTitle(id, title)`. 임베딩 입력을 제목+본문으로.
- `web/src/state/db/liveSync.ts` — 변환에 `title`.
- `web/src/state/memoSearch.ts` — 제목 포함.
- 새 `web/src/state/memoTitle.ts` — `normalizeTitle` 순수 함수(자르기·치환·80자).
- 새 `web/src/components/workspace/cards/_shared/MemoTitleRow.tsx`.
- `web/src/components/workspace/cards/_shared/memoLayout.ts` — 높이 상수.
- `web/src/components/workspace/cards/text/Content.tsx` — 래퍼 + 읽기 전용 제목 줄.
- `web/src/components/workspace/cards/_shared/MarkdownEditor.tsx` — `ExpandedMarkdownEditor`에 `titleSlot` prop. 폴백 경로도 같이.
- `web/src/components/workspace/cards/MemoExpandDialog.tsx` — 편집 가능한 제목 줄 연결, Enter/위 화살표 포커스 이동.
- `web/src/i18n/messages/ko.json` — `workspace.memo.title.placeholder`("제목"), `workspace.memo.title.label`("메모 제목").

### 작업 DAG

| ID | 작업 | deps |
|---|---|---|
| n1 | 데이터: `Note`/`Card.title`, 변환 3곳, `setTitle`, `normalizeTitle` + 테스트 | — |
| n2 | 렌더: `MemoTitleRow`, 높이 상수, 앞면·창 래퍼, i18n 키 | n1 |
| n3 | 창 편집: 입력·포커스 이동·저장 flush | n2 |
| n4 | 검색·임베딩에 제목 포함 + 테스트 | n1 |
| n5 | 합본 게이트: tsc·vitest, 브라우저 AC-1·4·5·7 | n3, n4 |

n2와 n4는 n1 뒤에 나란히 돌 수 있다.

### 구현 기록 (2026-09-20)

- n1(n4 포함) `0c74423`: `Note.title`·`Card.title`, noteToCard·liveSync·persistCard 변환, `setTitle`(디바운스 persist), `normalizeTitle`, 임베딩 입력 `제목+빈줄+본문`. 테스트 7건.
- n4 `5e8e850`·`6219e56`: 검색 haystack에 제목 포함 — 매칭 카운트를 `haystack`으로 잡는 버그를 테스트로 잡아 수정. AC-8 3건. 경계 걸친 토큰("회의"+"록"→"회의록")은 공백 결합 규약상 매칭 안 되는 게 맞아 케이스 제거.
- n2·n3 `cfd667d`: `MemoTitleRow`(읽기 전용/편집 공용, 높이 `MEMO_TITLE_ROW_HEIGHT`=30 고정), 앞면은 컬럼 바깥 위 형제(본문 컬럼 div 불변 — 펜 1:1), `ExpandedMarkdownEditor` `titleSlot`(스크롤 영역 안), `focusMemoBodyStart`(Enter → 본문 맥 앞), i18n 2키. 컴포넌트 테스트 4건.
- n5 `55c9709`: 게이트 — `tsc --noEmit` 0 오류, `vitest run` 787 통과/1 실패(기준선 `Canvas.virtualization` — 스펙 전 커밋에서도 동일 실패, 무관 확인).
- DOD 수동 확인(AC-1·4·5·7 브라우저) 완료(2026-09-20). AC-7 Enter는 Milkdown `TextSelection.atStart`로 본문 커서 동기화, ArrowUp은 `memoTitleArrowUpPlugin`+`focusMemoTitleEnd`.
- 앞면 편집 확장 `547d6af`([[FEAT-memo-title-front-edit]]): AC-7의 "본문 맨 앞 위 화살표 → 제목 줄"이 앞면 카드에서도 성립 — 키맵을 `extensions.ts` 공통 등록 + `focusMemoTitleEnd`를 카드 스코프화.
