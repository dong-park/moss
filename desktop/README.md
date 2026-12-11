# Moss Desktop (macOS)

macOS 응용프로그램 창(`Moss`)과 바탕화면 메모 오버레이가 함께 동작하며 Finder 바탕화면과 모드 전환 없이 자동 공존하는 Tauri v2 래퍼입니다.

## 기능

- **2-창 분리 구조 (기본 동시 실행)**:
  - **Moss 응용프로그램 창 (`app`)**: 전체 Moss 웹 UI(로그인 · 보드 관리 · 공유 · 표 보기 · 백업)와 헤더의 **앱 설정** 버튼(`⌘,`)을 제공합니다. `⌘W` 또는 빨간 닫기 버튼으로 창을 닫아도 앱은 종료되지 않고 바탕화면 오버레이가 유지되며, Dock 아이콘 클릭이나 트레이 → **Moss 열기**로 언제든 다시 열립니다.
  - **바탕화면 자동 공존 오버레이 (`desktop`)**: 테두리·그림자 없는 투명 `WKWebView` 창(`?simple=1&desktop=1`)이 배경화면/Finder 바탕화면 바로 위(`kCGDesktopIconWindowLevel + 1`), 모든 일반 앱 창(`kCGNormalWindowLevel = 0`) 아래에 고정됩니다.
  - 같은 앱 내 WebView가 IndexedDB · 쿠키 · `BroadcastChannel`을 공유하므로, 응용프로그램 창에서의 로그인·편집 내용이 바탕화면 오버레이에 실시간 반영됩니다.
- **무권한 자동 공존 (1단계)**:
  - 웹 캔버스에 놓인 메모지·팔레트·팝오버 영역(`rects`)만 마우스를 받고, **빈 바탕화면에서는 자동으로 클릭·드래그·우클릭이 Finder로 통과**하므로 수동 클릭 통과 모드 없이 공존합니다.
  - 메모 드래그 중에는 창 밖으로 빠르게 끌어도 끊기지 않고, Finder에서 시작한 드래그 선택은 메모지 위를 지나가도 중단되지 않습니다.
  - `NSWindowCollectionBehavior` (`CanJoinAllSpaces | Stationary | IgnoresCycle`) 적용으로 모든 스페이스에 유지되며 Mission Control / Show Desktop / `⌘Tab` 창 순환에 방해되지 않습니다.
  - 주 모니터의 `visibleFrame`에 맞춰 자동 배치되며, 모니터 연결/해제·해상도·Dock 변경(`NSApplicationDidChangeScreenParametersNotification`) 시 크기를 자동 동기화합니다.
  - macOS 손쉬운 사용(Accessibility) / 화면 기록 권한 없이 동작합니다.
- **원형 메모 팔레트 (`⌥ Option + 우클릭`)**:
  - 바탕화면 빈 곳에서 **`⌥ Option + 우클릭`**을 누르면 커서 자리에 6슬롯 원형 메모 팔레트(메모 · 할 일 · 링크 · 사진 · 텍스트 · 메모판)가 열립니다. 일반 우클릭은 Finder 기본 메뉴가 그대로 열립니다.
  - 메뉴바 트레이 아이콘 → **메모 팔레트 열기 (⌥+우클릭)** 또는 **새 메모 추가** (`⌘N`)로도 바로 만들 수 있습니다.
- **설정 및 메뉴바 트레이 컨트롤**:
  - **바탕화면 메모 표시**: 바탕화면 오버레이 창 ON/OFF (영구 저장)
  - **앱 실행 시 Moss 창 열기**: 끄면 다음 실행 시 바탕화면 메모만 조용히 시작
  - **Mac 로그인 시 자동 실행**: `~/Library/LaunchAgents/dev.dongpark.moss.plist` 등록/해제
  - **Moss 창 항상 위에 고정** (`⌘⇧T`), **새로고침** (`⌘R`), **브라우저에서 열기**, **설정…** (`⌘,`), **종료**
- **실행 플래그 & 주소 재정의**:
  - CLI 플래그: `--window`(`--mode=window`), `--desktop`(`--mode=desktop`), `--mode=both`, `--url <URL>`
  - 주소 우선순위: `--url <URL>` → `MOSS_APP_URL` → `https://moss.dongpark.dev`
  - 응용프로그램 창은 `desktop`/`simple` 파라미터를 제거한 전체 모드로, 바탕화면 오버레이는 `?simple=1&desktop=1`로 열립니다.
- **외부 링크 처리**:
  - Moss · localhost · Google 로그인 경로만 앱 창 안에 유지하고, 외부 링크 카드 클릭·새 창 요청은 기본 브라우저로 엽니다.

## 개발 / 빌드

```bash
cd desktop
npx tauri build --bundles app,dmg
```

단위 테스트만 돌리려면 `cd desktop/src-tauri && cargo test`를 실행합니다.

빌드 산출물:
- 앱 번들: `desktop/src-tauri/target/release/bundle/macos/Moss.app`
- 설치 이미지(DMG, 비공증 ad-hoc 서명): `desktop/src-tauri/target/release/bundle/dmg/Moss_0.1.0_aarch64.dmg`

> **비공증 DMG 설치 시 참고**:
> - 다른 Mac으로 전송한 경우 Gatekeeper 격리 속성 때문에 첫 실행 시 경고가 뜰 수 있습니다. `Applications`에 복사한 뒤 *시스템 설정 → 개인정보 보호 및 보안 → 확인 없이 열기*를 누르거나 터미널에서 `xattr -cr /Applications/Moss.app`을 실행하세요.
> - DMG로 설치한 앱은 기본으로 `https://moss.dongpark.dev`를 엽니다. 투명 바탕화면 모드·원형 팔레트·자동 공존·앱 내 설정 UI를 사용하려면 `web/` 변경사항도 운영 서버에 함께 배포되어 있어야 합니다.

로컬 웹 서버(`http://localhost:3099`)로 바로 띄워 확인하려면:

```bash
# 응용프로그램 창 + 바탕화면 오버레이 함께 실행 (기본)
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop

# 일반 응용프로그램 창만 실행
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop --window

# 바탕화면 오버레이만 실행
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop --desktop
```
