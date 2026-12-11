# Spec: 맥 앱(Tauri) — 바탕화면 메모지 오버레이 & 간편모드 래퍼
Started: 2026-12-03

## 목적

`spec/simple-mode.md`의 2단계 확장. macOS 바탕화면 배경 바로 위에 투명한 메모지 오버레이를 띄워 일반 앱 창들 아래에서 메모지를 직접 붙이고 편집하며, 바탕화면 우클릭으로 원하는 위치에 새 메모를 추가할 수 있게 한다.

## 구조

- 위치: `desktop/` (`web/`·Docker·웹 CI와 분리)
- 번들 ID: `dev.dongpark.moss`, 앱 이름: `Moss`
- 진입 주소 우선순위: `--url <URL>` → `MOSS_APP_URL` → `https://moss.dongpark.dev/?simple=1&desktop=1`
  - `simple` 쿼리가 없으면 `simple=1` 자동 보충(명시적 `simple=0` 존중)
  - 기본 시작 모드는 **바탕화면 모드**(`desktop=1` 적용); `--window` / `--mode=window` 플래그 또는 `?desktop=0` 쿼리 지정 시 **일반 창 모드**로 시작
- **바탕화면 오버레이 모드 (`desktop_layer.rs`)**:
  - `tauri.conf.json` `macOSPrivateApi: true` + `WebviewWindowBuilder` `.transparent(true).decorations(false).shadow(false).resizable(false).accept_first_mouse(true)` (`wry`가 `WKWebView` `drawsBackground=false` 및 투명 `underPageBackgroundColor` 적용)
  - `NSWindow` 레벨: `CGWindowLevelForKey(DesktopIconWindowLevelKey) + 1` (`-2147483602`) — 배경화면(`-2147483624`)·Finder 바탕화면(`-2147483603`) 바로 위, 모든 일반 앱 창(`0`) 아래에 고정 (손쉬운 사용/화면 기록 권한 불필요)
  - `NSWindowCollectionBehavior`: `CanJoinAllSpaces | Stationary | IgnoresCycle` + `setHidesOnDeactivate(false)` + `setHasShadow(false)` / `invalidateShadow()` + `orderBack(None)`
  - 창 프레임: primary `NSScreen.visibleFrame`에 맞추고 `NSApplicationDidChangeScreenParametersNotification`으로 해상도/모니터/Dock 변경 시 자동 재조정
  - 키보드/한글 IME: `TaoWindow`의 borderless `canBecomeKeyWindow == true` + `accept_first_mouse(true)`로 즉시 클릭·입력 가능, 트레이 "새 메모 추가" 시에도 `-2147483602` 레이어를 유지한 채 키 포커스 확보
  - 첫 페인트 화이트 플래시 방지: `desktop=1` URL 한정 `initialization_script`로 `html[data-desktop="1"]` 및 `html`/`body` 투명만 보강(`--color-bg` 미변경, Google OAuth 등 외부 호스트 미적용)
- **웹 ↔ 네이티브 계약**:
  - 쿼리 파라미터: `?simple=1&desktop=1` (일반 창 모드 전환 시 `desktop` 파라미터 제거)
  - 빈 바탕화면 우클릭: `web/`에서 클릭 좌표에 불투명 컨텍스트 메뉴("새 메모 추가") 표시 → zoom/pan 보정된 월드 좌표에 메모 생성 + 편집 포커스
  - 네이티브 트레이/메뉴 "새 메모 추가": 클릭 통과가 켜져 있으면 자동 해제 → 창 포커스 → `window.__mossDesktop?.createNote?.()` (fallback `CustomEvent("moss:create-note")`) 호출
- **트레이(메뉴바) & 앱 메뉴**:
  - 트레이 메뉴(`32x32.png` 아이콘, 좌클릭 메뉴 표시): 새 메모 추가 / 바탕화면 모드 토글 / 클릭 통과(Finder 아이콘 조작, `set_ignore_cursor_events`) 토글 / 새로고침 / 브라우저에서 열기 / 종료
  - 앱 메뉴: macOS 편집(`⌘C/V/X/A/Z`), 파일(새 메모 추가 `⌘N`), 보기(바탕화면 모드, 클릭 통과, 항상 위에 고정 `⌘⇧T` — 일반 창 모드 전용, 새로고침 `⌘R`, 브라우저에서 열기), 창, Dock Reopen(현재 모드 유지)
  - 모드 전환 시 현재 Moss 보드 경로를 유지하고 클릭 통과를 `false`로 초기화한 뒤 새 라벨로 창을 깔끔하게 재생성
- **보안 & 외부 링크**:
  - `frame-ancestors 'none'` CSP와 충돌하지 않도록 최상위 `WebviewUrl::External` 유지
  - Moss·localhost·Google OAuth 외 `http/https` 이동과 새 창(`target="_blank"`)은 기본 브라우저로 위임

## 검증

- `cargo test` (`desktop/src-tauri`): 13/13 단위 테스트 통과 (URL/모드/외부 브라우저 URL 파싱, 외부 링크 필터링, macOS `desktop_window_level` `kCGDesktopIconWindowLevel + 1 < kCGNormalWindowLevel`, `NSWindowCollectionBehavior` 플래그 검증), Rust 컴파일 경고 0개
- `tauri build --bundles app`: `desktop/src-tauri/target/release/bundle/macos/Moss.app` 번들 생성 및 ad-hoc(`-`) 서명 완료
- macOS 실행 확인 (`CGWindowListCopyWindowInfo` 실측):
  - 기본 실행(바탕화면 모드): `Moss` 창 `layer=-2147483602` (`kCGDesktopIconWindowLevel + 1`), `bounds={ X=0, Y=31, Width=1920, Height=1049 }` (주 모니터 `visibleFrame` 일치)
  - `--window` 실행(일반 창 모드): `Moss` 창 `layer=0`, `bounds={ X=480, Y=215, Width=960, Height=680 }`
  - 참고: headless 실행 환경의 macOS 화면 기록·손쉬운 사용 권한 미허용으로 `screencapture`·`osascript` 자동 캡처는 수행하지 않았으나, 앱 자체는 해당 권한 없이 정상 동작함
