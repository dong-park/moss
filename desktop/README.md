# Moss Desktop (macOS)

macOS에서 Moss를 간편모드(`?simple=1`) 기반의 가벼운 메모지 창으로 띄우는 Tauri v2 래퍼입니다.

## 기능

- 기본 진입 주소: `https://moss.dongpark.dev/?simple=1`
- 주소 재정의: `MOSS_APP_URL` 환경 변수 또는 `--url` CLI 인자 (`simple` 쿼리가 없으면 자동으로 `?simple=1` 추가)
- macOS 기본 편집 메뉴 (`⌘C` / `⌘V` / `⌘X` / `⌘A` / `⌘Z`), 새로고침 (`⌘R`), 항상 위에 고정 (`⌘⇧T`), 브라우저에서 열기
- 외부 링크 카드 클릭·새 창 요청은 기본 브라우저로 위임하고, Moss와 Google 로그인 경로만 앱 창 안에 유지
- Dock 아이콘 클릭 시 닫힌 창 다시 열기 (`Reopen`)

## 개발 / 빌드

```bash
cd desktop/src-tauri
cargo test
tauri build --bundles app
```

빌드 산출물: `desktop/src-tauri/target/release/bundle/macos/Moss.app`

로컬 웹 서버(`http://localhost:3099`)로 바로 띄워 확인하려면:

```bash
MOSS_APP_URL=http://localhost:3099 ./desktop/src-tauri/target/release/bundle/macos/Moss.app/Contents/MacOS/moss-desktop
```
