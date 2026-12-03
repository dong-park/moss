# Moss Desktop (macOS)

macOS 바탕화면 레이어에 메모지를 직접 띄우고 우클릭으로 새 메모를 추가할 수 있는 Tauri v2 래퍼입니다.

## 기능

- **바탕화면 오버레이 모드 (기본)**:
  - 테두리·그림자 없는 투명 `WKWebView` 창(`?simple=1&desktop=1`)이 배경화면/Finder 바탕화면 바로 위(`kCGDesktopIconWindowLevel + 1`), 모든 일반 앱 창(`kCGNormalWindowLevel = 0`) 아래에 고정됩니다.
  - `NSWindowCollectionBehavior` (`CanJoinAllSpaces | Stationary | IgnoresCycle`) 적용으로 모든 스페이스에 유지되며 Mission Control / Show Desktop / `⌘Tab` 창 순환에 방해되지 않습니다.
  - `accept_first_mouse(true)` + borderless key-window 포커스 지원으로 다른 앱 작업 중에도 메모지 클릭·편집·한글 IME 입력이 바로 동작합니다.
  - 주 모니터의 `visibleFrame`에 맞춰 자동 배치되며, 모니터 연결/해제·해상도·Dock 변경(`NSApplicationDidChangeScreenParametersNotification`) 시 크기를 자동 동기화합니다.
  - macOS 손쉬운 사용(Accessibility) / 화면 기록 권한 없이 동작합니다.
- **바탕화면 우클릭 새 메모 추가**:
  - 투명 바탕화면 빈 공간을 우클릭하면 해당 위치에 새 메모를 바로 추가할 수 있습니다.
  - 메뉴바 트레이 아이콘 → **새 메모 추가** (또는 `⌘N`)로도 즉시 새 메모를 만들 수 있습니다.
- **메뉴바 트레이 컨트롤**:
  - **새 메모 추가**: 클릭 통과 중이면 자동 해제 후 포커스를 확보하고 `window.__mossDesktop.createNote()` 호출
  - **바탕화면 모드**: 바탕화면 오버레이 모드(`?simple=1&desktop=1`) ↔ 일반 창 모드(`?simple=1`) 전환 (현재 보드 경로 유지, 전환 시 클릭 통과 자동 해제)
  - **클릭 통과 (Finder 아이콘 조작)**: 마우스 이벤트를 바탕화면 아래 Finder로 통과시켜 바탕화면 파일/아이콘 조작 가능
  - **새로고침** (`⌘R`), **브라우저에서 열기**, **종료**
- **일반 창 모드**:
  - `--window` / `--mode=window` CLI 플래그, `?desktop=0` URL 파라미터, 또는 트레이 **바탕화면 모드** 해제로 일반 창 모드(`960×680`, **항상 위에 고정** `⌘⇧T` 지원)로 전환 가능
- **주소 재정의**:
  - 우선순위: `--url <URL>` → `MOSS_APP_URL` → `https://moss.dongpark.dev/?simple=1&desktop=1`
  - `simple` 쿼리가 없으면 `simple=1` 자동 보충, 바탕화면 모드에서는 `desktop=1` 자동 적용
- **외부 링크 처리**:
  - Moss · localhost · Google 로그인 경로만 앱 창 안에 유지하고, 외부 링크 카드 클릭·새 창 요청은 기본 브라우저로 엽니다.

## 개발 / 빌드

```bash
cd desktop/src-tauri
cargo test
tauri build --bundles app
```

빌드 산출물: `desktop/src-tauri/target/release/bundle/macos/Moss.app`

로컬 웹 서버(`http://localhost:3099`)로 바로 띄워 확인하려면:

```bash
# 바탕화면 오버레이 모드 (기본)
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop

# 일반 창 모드로 시작
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop --window
```
