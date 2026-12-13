# moss-mcp

외부 에이전트(Claude 등)가 **실행 중인 moss를 데이터 레벨로 다루는** MCP(stdio) 서버.

moss의 사용자 데이터는 브라우저 IndexedDB(Dexie)에만 산다 — Node 프로세스가 직접 못 읽는다.
그래서 이 서버는 **WS 릴레이를 호스팅**하고, 실행 중인 moss 탭이 클라이언트로 접속해
데이터 op를 받아 처리한다. UI/DOM 시뮬레이션이 아니라 순수 데이터 RPC다.

```
외부 에이전트 ──stdio──▶ moss-mcp ──ws://127.0.0.1:7333──▶ 실행 중 moss 탭
                                                          └─ useWorkspace 액션 → 화면 반영 + Dexie 영속
```

## 도구

### 데이터 (브리지 — moss 탭 필요)

| 도구 | 설명 |
|---|---|
| `ping` | 브리지 연결 상태 + 현재 보드 id |
| `notes_list` | 현재 보드의 카드 목록 |
| `notes_get` | id로 카드 단건 조회 |
| `notes_create` | text 메모 생성(`title` 앞면 제목, `blocks[]`로 이미지·녹음·파일·링크 본문 블록; `width`/`height`) |
| `notes_create_link_preview` | URL의 OG(제목·요약·썸네일)로 미리보기 메모 생성 |
| `notes_create_image` | 이미지를 본문 블록으로 넣은 메모 생성(path 또는 dataBase64 → OPFS 저장) |
| `photos_create` | 사진 카드 생성(앞면이 사진, 원본 비율, 큰 사진은 긴 변 1600px로 줄임) |
| `notes_create_audio` | 녹음을 본문 블록으로 넣은 메모 생성(audio/*, OPFS) |
| `notes_create_file` | 파일을 본문 블록으로 넣은 메모 생성(임의 타입, OPFS) |
| `notes_create_comment` | 코멘트(주석) 카드 생성(author/time 메타) |
| `notes_update` | 카드 본문·제목·위치·크기 교체(준 항목만) |
| `notes_delete` | 카드 삭제 |
| `boards_list` | 사용자 캔버스(보드) 목록(`folderId` 포함) + 현재 보드 id |
| `boards_create` | 새 캔버스 생성(그 보드로 전환, `folderId`로 폴더 지정) |
| `boards_move` | 캔버스를 폴더로(생략 시 root) 옮김 |
| `boards_rename` | 보드 이름 변경 |
| `boards_delete` | 보드 삭제 |
| `boards_switch` | 현재 보드 전환(이후 `notes_*`가 이 보드 기준) |
| `folders_list` | Finder 폴더 목록(`parentFolderId` 포함) |
| `folders_create` | 폴더 생성(`parentFolderId` 생략 시 root) |
| `folders_rename` | 폴더 이름 변경 |
| `folders_move` | 폴더를 다른 폴더 아래로(생략 시 root) 옮김 |
| `folders_delete` | 폴더와 안의 폴더·캔버스 삭제 |
| `connections_list` | 연결 목록(noteId 필터 가능) |
| `connections_create` | 두 노트 사이 연결선 생성(라벨, 붙는 변 선택). 현재 보드면 바로 그려진다 |
| `map_create` | 생각 지도: 중심-갈래-세부 나무와 관계선을 받아 마인드맵으로 배치해 메모·연결선을 한 번에 만든다 |
| `map_groups` | 주제별 메모판에 메모를 격자로 놓고 상태를 색으로(확정 연두·할 일 분홍·확인 필요 보라), 판을 넘는 관계만 선으로 잇는다 |
| `connections_delete` | 연결 삭제 |

> ⚠️ 메모 본문은 **720px 고정 컬럼**이라 카드가 좁으면 우측이 잘린다. 제목/요약이 긴 글은
> `notes_create`에 `width: 720`(+필요시 `height`)을 줘서 넓혀야 안 잘린다. 짧은 한 줄 메모는 기본 폭으로 OK.
>
> notes op는 기본 **현재 보드**(또는 `boardId`로 타 보드). 브리지가 만드는 카드는 **text 하나**다 —
> 이미지·녹음·파일·링크는 `blocks[]`로 본문 블록이 되고, `notes_create_{image,audio,file}`도 같은
> text 메모를 만든다. 코드/체크리스트/인용은 text 카드에 마크다운으로. 링크는 `[제목](url "moss-link")`,
> 녹음은 `[녹음](opfs://.. "moss-audio")`, 파일은 `[파일명](opfs://.. "moss-file")` 블록 문법을 쓴다.
>
> ⚠️ 첨부 저장(image/audio/file)은 OPFS `createWritable`을 쓴다 — Chromium 계열 브라우저에서 동작하고
> WebKit(WKWebView/pharos webview/Safari)에서는 실패한다(moss 전반의 webview 한계).
> connections는 캔버스에 렌더되지 않는 데이터(현재 AI 파이프라인이 사용).

### AI (브리지 경유 — moss 탭과 로그인 필요)

| 도구 | 라우트 |
|---|---|
| `ai_embed` | `POST /api/ai/embed` (탭의 로그인 세션으로 호출) |
| `ai_summarize` | `POST /api/ai/summarize` (kind: flow/cluster/rhythm) |
| `ai_connection_label` | `POST /api/ai/connection-label` |
| `ai_preview` | `GET /api/preview` — same-origin 가드 때문에 **브리지 경유**(moss 탭 필요) |

### dev / 프로젝트 (fs + child_process — 서버 불필요)

| 도구 | 동작 |
|---|---|
| `dev_test` | `vitest run [pattern]` (web) |
| `dev_lint` | `eslint .` (web) |
| `dev_typecheck` | `tsc --noEmit` (web) |
| `dev_build` | `next build` (web, 느림) |
| `dev_read_doc` | 레포 내 문서 읽기(경로 가드) |
| `dev_list_docs` | 주요 문서/스펙 목록 |

> **요약**: 데이터·`ai_*`는 moss 탭(브리지)이 필요하고, `dev_*`는 서버 없이도 동작한다.
> AI 라우트는 로그인이 필요하다. `ai_embed/summarize/connection_label`은 탭이 가진 로그인 세션으로
> 호출하며 토큰은 도구 인자·로그·결과에 나오지 않는다. 탭이 없으면 "실행 중인 moss 탭이 브리지에
> 접속하지 않았습니다" 오류가 나고, 탭이 로그아웃 상태면 `embed 401` 처럼 상태 코드 오류가 난다.

## 실행

1. **moss를 브리지 플래그로 띄운다** (브라우저 탭이 열려 있어야 함):
   ```bash
   cd web && NEXT_PUBLIC_MOSS_BRIDGE=1 npm run dev   # localhost:3000
   ```
   프로덕션 빌드에서 이 플래그 없이 빌드하면 브리지는 비활성(보안 게이트).

2. **MCP 클라이언트에 등록** (예: Claude Code `.mcp.json`):
   ```json
   {
     "mcpServers": {
       "moss": { "command": "bun", "args": ["run", "/ABS/PATH/moss/mcp/src/server.ts"] }
     }
   }
   ```

## 환경 변수

| 변수 | 기본 | 설명 |
|---|---|---|
| `MOSS_BRIDGE_PORT` | `7333` | WS 릴레이 포트 (서버) |
| `MOSS_BRIDGE_HOST` | `127.0.0.1` | WS 릴레이 바인드 호스트 |
| `MOSS_HTTP_BASE` | `http://localhost:3000` | AI 도구가 칠 dev 서버 베이스 URL |
| `NEXT_PUBLIC_MOSS_BRIDGE` | (off) | moss 측. `1`이면 브리지 클라이언트 활성 |
| `NEXT_PUBLIC_MOSS_BRIDGE_URL` | `ws://127.0.0.1:7333` | moss 측. 접속할 릴레이 URL |

## 개발

```bash
bun install
bun test          # BridgeCore 단위 테스트
bunx tsc --noEmit # 타입체크
bun run scripts/smoke.ts   # 브라우저 e2e 스모크(moss 탭 접속 대기 → notes 왕복)
```

> 주의: Bun 1.2.6의 `ws` 빌트인은 WebSocketServer teardown에서 세그폴트가 있다.
> 그래서 상관/타임아웃 로직은 전송 계층과 분리된 `BridgeCore`로 소켓 없이 단위 테스트하고,
> 실제 소켓 왕복은 `scripts/smoke.ts`(브라우저 e2e)로 검증한다.
