# Spec: 맥 앱(Tauri) — 간편모드 데스크톱 래퍼
Started: 2026-12-03

## 목적

`spec/simple-mode.md`의 2단계. macOS Dock에 두고 띄우는 가벼운 Tauri v2 창으로 Moss를 열어, 웹 브라우저 탭 없이 메모지 판만 바로 쓰게 한다.

## 구조

- 위치: `desktop/` (`web/`·Docker·웹 CI와 분리)
- 번들 ID: `dev.dongpark.moss`, 앱 이름: `Moss`
- 진입 주소 우선순위: `--url <URL>` → `MOSS_APP_URL` → `https://moss.dongpark.dev/?simple=1` (`simple` 쿼리가 없으면 `?simple=1` 자동 보충)
- 창 설정: 기본 macOS 타이틀바(`decorations: true`, 960×680, 최소 360×320). `frame-ancestors 'none'` CSP와 충돌하지 않도록 iframe이 아닌 최상위 `WebviewUrl::External` 사용.
- 메뉴: macOS 편집(`⌘C/V/X/A/Z`), 새로고침(`⌘R`), 항상 위에 고정(`⌘⇧T`), 브라우저에서 열기, 창 닫기/Dock Reopen 지원.
- 외부 링크: Moss·localhost·Google OAuth 외 `http/https` 이동과 새 창(`target="_blank"`)은 기본 브라우저로 연다.

## 검증

- `cargo test` (`desktop/src-tauri`): 6/6 단위 테스트 통과, 컴파일 경고 0개
- `tauri build --bundles app`: `desktop/src-tauri/target/release/bundle/macos/Moss.app` 번들 생성 및 ad-hoc(`-`) 서명 완료
- macOS 실행 확인:
  - `MOSS_APP_URL="http://localhost:3099/?simple=1"` 실행 시 `Moss` 창(`960×680`, `CGWindowListCopyWindowInfo` 확인) 및 WebKit XPC 프로세스 정상 구동
  - 기본 URL(`https://moss.dongpark.dev/?simple=1`) 실행 시 `Moss` 창(`960×680`, `CGWindowListCopyWindowInfo` 확인) 정상 구동
  - 참고: headless 실행 환경의 macOS 화면 기록·손쉬운 사용 권한 미허용으로 `screencapture`와 `osascript` 자동 UI 캡처·제어는 수행하지 못함
