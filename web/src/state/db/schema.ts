import Dexie, { type Table } from "dexie";
import { migratedContent } from "../markdownMigration";
import { blocksToMarkdown } from "../cardContent";
import { markOpfsPurgePending } from "./opfs";
import { encodeFrameContent } from "../frameContent";
import type { MarkerColor, MarkerWidth } from "../marker/tokens";
import { planFolderMigration, trashBoardCardIds } from "../folderMigration";
import { SYSTEM_BOARD_ID, normalizeBoardId } from "../boardIds";

/**
 * 카드 종류. spec FEAT-storage §5 정의.
 * - text: 일반 텍스트 카드 (기본). comment(작성자+시간 메타 포함)도 text로 보관.
 * - checklist: todo 입력칸이 있는 카드.
 * - handwriting/mindmap/highlight/code: 본문 텍스트
 * - image/audio/file: attachmentRef + 메타. preview UI는 image|file로 매핑.
 * - link: URL 본문 + OG 메타
 */
export type NoteKind =
  | "text"
  | "handwriting"
  | "mindmap"
  | "highlight"
  | "checklist"
  | "image"
  | "link"
  | "audio"
  | "file"
  | "code"
  // 옛 파일함 카드. finder-folders N2 마이그레이션이 지운다. 옛 백업·옛 행을 읽을 때만 만난다
  // — 캔버스에는 싣지 않는다(workspace.isLegacyBoardNote).
  | "board"
  // FEAT-sticky-redesign: 메모판 틀. content = JSON.stringify({name}). width/height 필수, rotation 0.
  | "frame"
  // FEAT-text-tool: 종이·제목 없이 캔버스에 적는 평문 텍스트. content는 평문 그대로.
  | "textbox"
  // FEAT-photo-card: 메모 종이 없이 사진 자체가 카드. attachmentRef=OPFS 참조,
  // mediaType=MIME, content=캡션 평문(빈 값이면 그냥 사진, 있으면 폴라로이드).
  | "photo"
  // spec 210: 벽에 붙이는 스티커. content=이모지 문자 그대로(옛 앱도 글자로 보인다) 또는 `moss:<이름>`.
  // width/height는 32~480px, 비율 고정. rotation은 아무 각도나.
  | "sticker";

/**
 * FEAT-text-tool: textbox 글자 크기 4단. px는 [[TEXT_SIZE_PX]]에 있다.
 */
export type TextSize = "s" | "m" | "l" | "xl";

/** textbox 글 정렬. */
export type TextAlign = "left" | "center" | "right";
/** textbox 배경. "none"이면 종이·그림자·기울기 없이 글자만 그린다. */
export type TextPaper = "white" | "none";

/** moss/250: 메모 앞면 제목 자리. 왼쪽 위(기본), 한가운데(가로·세로), 오른쪽 위. */
export type MemoTitleAlign = "topLeft" | "center" | "topRight";

export interface Note {
  id: string;
  boardId: string | null;
  kind: NoteKind;
  x: number;
  y: number;
  width: number;
  /** 사용자가 모서리 리사이즈로 지정한 카드 높이. 미정의면 콘텐츠 자동 높이. */
  height?: number;
  rotation: number;
  content: string;
  attachmentRef?: string;
  /** FEAT-capture: image/audio/file 카드의 첨부 MIME (예: "image/png", "audio/webm"). */
  mediaType?: string;
  color?: string;
  /**
   * FEAT-markdown-memo-pen: 펜 모드로 카드 위에 덧그린 손글씨 레이어.
   * JSON `{paths:[[{x,y}...]...]}` (좌표는 카드 content box 기준 상대좌표).
   * 비인덱스 optional — 없으면 그림 없음. Dexie stores() 변경 불필요.
   */
  overlay?: string;
  /**
   * FEAT-sticky-redesign: 메모판 소속. 같은 boardId의 kind="frame" 행 id.
   * frame 행 자신은 항상 undefined.
   */
  frameId?: string;
  /**
   * spec 220: 스티커가 붙은 카드 id(같은 boardId, 스티커·메모판이 아닌 카드). 카드를 옮기면 같은
   * 거리만큼 따라가고, 카드를 지우면 함께 휴지통에 간다. 벽에 붙은 스티커는 undefined.
   */
  stickerOn?: string;
  /** 앞뒤 순서. 클수록 앞. 없으면 0. 메모판끼리, 나머지끼리 견준다. 비인덱스 optional. */
  z?: number;
  /**
   * FEAT-memo-title: 메모 제목. 평문 한 줄, 최대 80자. normalizeTitle 통과 값만
   * 저장되고 비면 undefined다. 비인덱스 optional — Dexie stores() 변경 불필요.
   */
  title?: string;
  /**
   * FEAT-text-tool: textbox 글자 크기. 기본 "m". 비인덱스 optional — stores() 변경 불필요.
   */
  textSize?: TextSize;
  /**
   * textbox 글자 크기 px(8~120). 있으면 textSize보다 먼저 쓴다. 옛 행은 없다 — textSize로 그린다.
   * textSize는 옛 클라이언트를 위해 가장 가까운 단계로 함께 둔다. 비인덱스 optional.
   */
  textSizePx?: number;
  /** textbox 글 정렬. 없으면 왼쪽. 비인덱스 optional. */
  textAlign?: TextAlign;
  /** textbox 배경. 없으면 흰 종이. 비인덱스 optional. */
  textPaper?: TextPaper;
  /** moss/250: 메모 앞면 제목 자리. 없으면 왼쪽 위. 비인덱스 optional. */
  titleAlign?: MemoTitleAlign;
  /** moss/250: 메모 앞면 제목 크기 단계. 없으면 "m"(카드 폭 기준 지금 크기). 비인덱스 optional. */
  titleSize?: TextSize;
  /**
   * textbox 칸의 최소 높이. 새로 만든 텍스트는 220×130 칸으로 시작하고, 글이 넘치면 높이만 는다.
   * 옛 행은 없다 — 내용 높이 그대로. 비인덱스 optional.
   */
  minHeight?: number;
  /**
   * FEAT-text-tool: true(기본)면 width는 측정값 캐시, false면 사용자 고정 폭.
   * 비인덱스 optional — stores() 변경 불필요.
   */
  autoWidth?: boolean;
  /** 메모·텍스트를 손잡이로 크기 조절하면 true — height를 그대로 그린다. 없으면 정사각·자동 높이. */
  fixedHeight?: boolean;
  aiOptOut: boolean;
  createdAt: number;
  updatedAt: number;
  lastVisitedAt: number;
}

/**
 * FEAT-sticky-redesign: 메모판(frame) 행 생성 헬퍼.
 * content 규약: JSON.stringify({name}). rotation 항상 0. 최소 240×160.
 */
export function makeFrameNote(
  boardId: string | null,
  x: number,
  y: number,
  width: number,
  height: number,
  name?: string,
): Note {
  const now = Date.now();
  return {
    id: `frame-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    boardId,
    kind: "frame",
    x,
    y,
    width: Math.max(240, width),
    height: Math.max(160, height),
    rotation: 0,
    content: encodeFrameContent(name),
    aiOptOut: false,
    createdAt: now,
    updatedAt: now,
    lastVisitedAt: now,
  };
}

/**
 * finder-folders N9: 옛 보드 행. 캔버스 밑 캔버스의 부모(parentBoardId)가 있던 때의 모양이다.
 * N2 마이그레이션(Dexie v9)과 옛 백업 불러오기만 읽는다. 지금 Board 에는 이 칸이 없다.
 */
export type LegacyBoard = Board & { parentBoardId?: string | null };

export interface Board {
  id: string;
  name: string;
  isSystem: boolean;
  templateId?: string;
  /**
   * finder-folders N1: 이 캔버스가 든 폴더 id. 없거나 null이면 root다.
   * 기본 캔버스(SYSTEM_BOARD_ID)는 늘 root다 — 옮기기 API가 거부한다.
   */
  folderId?: string | null;
  /**
   * FEAT-collab-auth n9: `/me/boards`가 이 기기에 열어 준 공유 보드(편집자·다른 기기).
   * true 면 이 기기에 원본이 없고 서버에서 사라지면 로컬 사본을 지운다. 비인덱스 optional.
   */
  remote?: boolean;
  /**
   * glass-surface: 벽 바탕 재질("glass" | "whiteboard" | "cork"). 보드 문서로 동기화된다.
   * 없거나 모르는 값이면 유리로 읽는다(`wallMaterialFor`). 비인덱스 optional이라 Dexie 버전은 그대로.
   */
  wallMaterial?: string;
  /**
   * moss/130: 마지막으로 서버와 맞춘 이름. 로컬 이름과 다르면 이 기기에서 바꾼 것이라 서버에 올리고,
   * 같은데 서버 이름이 다르면 다른 멤버가 바꾼 것이라 따른다. 비인덱스 optional.
   */
  serverName?: string;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
}

/**
 * finder-folders N1 (B안): Finder 폴더. 보드와 따로인 목록이다. 폴더는 폴더와 캔버스만 담는다.
 * parentFolderId가 null이면 root 바로 아래다. 사이클은 workspace 옮기기 API가 막는다.
 */
export interface Folder {
  id: string;
  name: string;
  parentFolderId: string | null;
  /** 공유받은 폴더의 원격 사본(N5). 서버에서 사라지면 로컬 사본을 지운다. */
  remote?: boolean;
  /**
   * finder-folders N5: 서버 공유 폴더 줄에 있는 폴더면 마지막으로 받은 공유 정보. 비인덱스 optional.
   * 공유 폴더 안에 새로 만들어 아직 서버에 없는 폴더는 없다 — 다음 동기화가 올린다.
   */
  share?: FolderShare;
  /** moss/130: 마지막으로 서버와 맞춘 이름. Board.serverName 과 같은 규칙이다. 비인덱스 optional. */
  serverName?: string;
  createdAt: number;
  updatedAt: number;
}

/** finder-folders N5: 폴더의 서버 공유 정보 (`/me/folders` 한 줄). */
export interface FolderShare {
  role: "owner" | "editor";
  /** 공유 꼭대기를 연 사람. Finder 가 공유받은 항목 옆에 쓴다(N6). */
  ownerName: string;
  /** 이 정보를 받은 계정. 다른 계정의 기록은 이 계정의 서버 목록으로 지우지 않는다. */
  userId: string;
  /** 공유 꼭대기(서버 parentId 가 null)면 true. 내 root 트리 어디에 있든 서버는 모른다. */
  top: boolean;
}

/** FEAT-connectors: 선이 카드의 어느 변에 붙는가. */
export type ConnectionSide = "top" | "right" | "bottom" | "left";

export interface Connection {
  id: string;
  sourceNoteId: string;
  targetNoteId: string;
  source: "manual" | "ai-suggested";
  status: "active" | "rejected" | "pending";
  label?: string;
  /**
   * FEAT-connectors: 선이 붙는 변(source→target). 없으면(AI 추천·레거시) 두 카드의
   * 가장 가까운 변을 매 렌더 계산한다. 비인덱스 optional — Dexie stores() 변경 불필요.
   */
  sourceSide?: ConnectionSide;
  targetSide?: ConnectionSide;
  createdAt: number;
}

/** wall-marker n1: 벽 획의 점. 보드 좌표다 — 줌·팬과 무관하다. */
export interface StrokePoint {
  x: number;
  y: number;
}

/**
 * wall-marker n1 (D1=A): 벽에 그은 획 하나 = 한 행. 보드 좌표로 저장한다.
 * 색·굵기는 이름이다(`state/marker/tokens`) — 화면 값은 그리는 쪽이 정한다.
 * 포스트잇 위 획은 이 행이 아니라 노트 `overlay`에 붙는다(D2=A).
 */
export interface WallStroke {
  id: string;
  boardId: string;
  points: StrokePoint[];
  color: MarkerColor;
  width: MarkerWidth;
  /**
   * 획이 속한 메모판(같은 보드의 kind="frame" 노트 id). 메모판을 옮기면 같이 옮겨진다.
   * 카드의 frameId 와 같은 규칙으로 판정한다(획 경계 상자 가운데가 든 판). 없으면 벽에 그은 획이다.
   */
  frameId?: string;
  /** 쌓임 순서의 기준이다(createdAt, 같으면 id) — 조각·복원은 원본 값을 이어받는다. */
  createdAt: number;
  updatedAt: number;
}

export interface EmbeddingCacheEntry {
  noteId: string;
  contentHash: string;
  vector: Float32Array;
  updatedAt: number;
}

/**
 * FEAT-trash: 지운 메모의 스냅샷 한 건. 별도 테이블에 보관해 기존 notes 조회
 * 경로를 건드리지 않는다(spec §5). 임베딩은 담지 않는다 — 복구 뒤 AI 파이프라인이
 * 다시 만든다. 첨부 blob은 OPFS에 그대로 두고 영구 삭제 때만 지운다.
 */
export interface TrashEntry {
  /** 원래 note.id 그대로. 복구 시 id 보존. */
  id: string;
  /** 지울 때의 행 전체 스냅샷. boardId·frameId·x·y 포함. */
  note: Note;
  /** 지울 때의 보드 이름. 보드가 사라져도 목록에 이름을 남긴다. */
  boardName: string | null;
  deletedAt: number;
}

export interface Settings {
  id: "singleton";
  aiOptOutGlobal: boolean;
  persistGranted: boolean | null;
  storageQuotaShown: { at80: boolean; at95: boolean };
  uiLocale: "ko";
  installPromptShown: boolean;
  /**
   * FEAT-collab-auth n2: Dexie → Yjs 이전을 이미 마친 문서 키. 부트마다 이전이
   * 다시 돌지 않게 한다. 키는 문서 이름 규칙과 같다 — 보드 id, 시스템 보드는
   * "system"(SYSTEM_BOARD_ID). 스키마 변경 없이 기존 settings 행에 얹는다.
   */
  migratedDocs?: string[];
  /**
   * FEAT-collab-auth n2: 문서별 이전 실패 횟수(문서 키 → 연속 실패 수).
   * `MIGRATION_FAILURE_LIMIT`에 닿으면 자동 재시도를 멈추고 내보내기 버튼 대상이 된다.
   */
  migrationFailures?: Record<string, number>;
  /**
   * FEAT-collab-auth n2: 이전을 끝낸 스키마 버전(`MIGRATION_VERSION`). 같으면
   * 부팅 시 Dexie 스캔(toArray)을 건너뛴다. 문서 쓰기 경로가 바뀌어 이미 이전된
   * 보드도 다시 옮겨야 하면 `MIGRATION_VERSION`을 올린다.
   */
  dexieMigrationVersion?: number;
  /**
   * FEAT-onboarding-routes n1: 시스템 보드의 UUID id. 4절 D3 — 시스템 보드도
   * 예외 없는 보드 행이다. 마이그레이션이 이 값을 채우고, 라우팅·문서 키가 쓴다.
   */
  systemBoardId?: string;
  /**
   * FEAT-onboarding-routes n1: 시스템 보드 UUID 이전을 끝낸 시각. 있으면 다시 돌지 않는다.
   * 중간에 끊기면 없으므로 다음 부팅에 재개된다(멱등).
   */
  systemBoardMigratedAt?: number;
  /**
   * FEAT-onboarding-routes n2: 이 기기 로컬 데이터의 주인 계정 id. 처음 로그인한
   * 계정으로 한 번 기록하고, 다른 계정이 로그인하면 안내 카드를 띄운다 (D5-2).
   * 계정별 저장소 분리는 미룬 질문이라 여기서는 소유자 표시만 남긴다.
   */
  ownerUserId?: string | null;
  /**
   * 주인을 기록하던 시점에 로그인하기 전에 쓴 메모가 이 기기에 있었다.
   * 첫 벽 공유 시트가 한 번 확인을 받고 이 표시를 지운다.
   */
  anonymousDataAtClaim?: boolean;
  /**
   * 계정별로 서버에 올릴 보드 고르기를 끝낸 시각. 없으면 아직 고르지 않았다.
   */
  serverStoreSince?: Record<string, number>;
  /**
   * P1 AC-8: 이 기기에서 지운 보드 id(최근 순, 상한 있음). 보드 행을 지우는 순간
   * 남겨, `/b/<id>`로 다시 들어올 때 "찾을 수 없는 보드예요"를 띄운다. 휴지통
   * 복원으로 보드가 돌아오면 목록에서 뺀다. optional — 없으면 판정에 영향 없다.
   */
  deletedBoardIds?: string[];
  /**
   * finder-folders N2: 파일함 카드를 Y.Doc 에서도 지워야 하는 보드 id. Dexie v9 업그레이드가
   * 미러에서 카드를 지우며 채우고, 부팅 이전(`cleanupBoardCardDocs`)이 문서를 고친 뒤 뺀다.
   */
  folderDocCleanup?: string[];
  /**
   * finder-folders N2: v9 가 미러에서 지운 파일함 카드 id. 다른 캔버스 문서에 사는, 그 카드를 가리키는
   * 연결선을 지우는 데 쓴다. 문서 정리가 다 끝나면 비운다.
   */
  folderRemovedNoteIds?: string[];
}

/**
 * remote-mcp n1: 이 기기에서 이 계정이 지운 보드. 보드 행을 지우기 직전에 남기고, 서버 사본이
 * 지워졌거나(서버에 없음·404) 소유자가 아니거나(403) 실행 취소로 돌아오면 뺀다. 남아 있는 동안
 * syncMyBoards는 그 보드를 서버 목록만 보고 되살리지 않는다. 계정별 행이라 다른 계정의
 * 동기화에는 영향이 없고, 행 하나씩 쓰므로 표시·정리가 동시에 돌아도 서로 덮어쓰지 않는다.
 */
export interface ServerDeleteMark {
  userId: string;
  boardId: string;
  /**
   * D9: "다른 멤버의 보드에서도 사라진다"를 확인할 때 있던 멤버 id(소유자 제외). 서버 사본을 지우기
   * 직전에 지금 멤버와 비교해, 여기에 없던 멤버가 있으면 지우지 않는다. 확인 없이 지운 보드는 [].
   */
  approvedMemberIds: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  id: "singleton",
  aiOptOutGlobal: false,
  persistGranted: null,
  storageQuotaShown: { at80: false, at95: false },
  uiLocale: "ko",
  installPromptShown: false,
  ownerUserId: null,
};

export class MossDB extends Dexie {
  notes!: Table<Note, string>;
  boards!: Table<Board, string>;
  connections!: Table<Connection, string>;
  embeddings!: Table<EmbeddingCacheEntry, string>;
  settings!: Table<Settings, "singleton">;
  trash!: Table<TrashEntry, string>;
  /** 휴지통 메모에 닿아 있던 연결선. 양 끝이 다시 살아나면 connections로 돌아간다. */
  trashConnections!: Table<Connection, string>;
  /** remote-mcp n1: 이 기기에서 계정별로 지운 서버 저장 보드. */
  serverDeletes!: Table<ServerDeleteMark, [string, string]>;
  /** finder-folders N1: Finder 폴더 목록. */
  folders!: Table<Folder, string>;

  constructor(name = "moss") {
    super(name);
    const stores = {
      notes: "id, boardId, kind, createdAt, lastVisitedAt, aiOptOut",
      boards: "id, isSystem, lastOpenedAt",
      connections: "id, sourceNoteId, targetNoteId, status",
      embeddings: "noteId, updatedAt",
      settings: "id",
    };
    this.version(1).stores(stores);
    // FEAT-markdown-memo-pen: code/checklist/highlight 카드를 text(마크다운)로 전환.
    // 인덱스 스키마는 동일 — overlay는 비인덱스라 stores() 변경 없음.
    this.version(2)
      .stores(stores)
      .upgrade(async (tx) => {
        await tx
          .table<Note, string>("notes")
          .toCollection()
          .modify((note) => {
            const md = migratedContent(note.kind, note.content);
            if (md !== null) {
              note.kind = "text";
              note.content = md;
            }
          });
      });
    // v3: CardBlock[] JSON content를 markdown 문자열로 통일 — 카드와 모달이
    // 같은 Milkdown 렌더러로 렌더해 펜 overlay 좌표 정렬 회복(heading/list 등).
    // text 카드만 영향. JSON 배열이 아니면 no-op(원문 보존).
    this.version(3)
      .stores(stores)
      .upgrade(async (tx) => {
        await tx
          .table<Note, string>("notes")
          .where("kind")
          .equals("text")
          .modify((note) => {
            const md = blocksToMarkdown(note.content);
            if (md !== note.content) note.content = md;
          });
      });
    // v4 (FEAT-subcanvas): boards에 parentBoardId 인덱스 추가 — 서브 캔버스 트리 조회용.
    // 기존 보드는 parentBoardId가 undefined(=루트)로 남는다. 데이터 modify 불필요.
    const storesV4 = {
      ...stores,
      boards: "id, isSystem, lastOpenedAt, parentBoardId",
    };
    this.version(4).stores(storesV4);
    // v5 (FEAT-sticky-redesign n3): 이관 대신 새 DB로 시작 — 2단계 리뷰에서 이관
    // 경로의 XSS·깊은 마인드맵 무한실패·되돌리기 미연결이 드러나 사용자가 뒤집음
    // (2026-09-13). notes/boards/connections/embeddings를 전부 비운다. settings는
    // 사용자 설정(언어·AI 옵트아웃 등)이라 남긴다. stores 인덱스는 v4와 동일 —
    // storesV4를 그대로 써야 한다(되돌리면 parentBoardId 인덱스 소실로 SchemaError).
    // OPFS 첨부 비우기는 여기서 하지 않는다 — upgrade 트랜잭션 안에서 비동기 OPFS
    // 호출을 하면 안 되므로, 대기 플래그만 남기고 실제 삭제는 DB open 성공 후
    // storage.ts의 init()이 한 번 실행한다.
    this.version(5)
      .stores(storesV4)
      .upgrade(async (tx) => {
        await Promise.all([
          tx.table("notes").clear(),
          tx.table("boards").clear(),
          tx.table("connections").clear(),
          tx.table("embeddings").clear(),
        ]);
        markOpfsPurgePending();
      });
    // v6 (FEAT-trash): trash 테이블 추가 — 지운 메모 스냅샷 전용. 기존 테이블·데이터는
    // 그대로 둔다(무손실). trashConnections는 휴지통 메모에 닿은 연결선을 평평하게 보관.
    const storesV6 = {
      ...storesV4,
      trash: "id, deletedAt",
      trashConnections: "id, sourceNoteId, targetNoteId",
    };
    this.version(6).stores(storesV6);
    // v7 (remote-mcp n1): serverDeletes 테이블 추가 — 계정별 "이 기기에서 지운 보드" 표시.
    // 기존 테이블·데이터는 그대로 둔다. settings.pendingServerDeletes는 이 브랜치에서만 있었고
    // 배포되지 않아 옮기지 않는다. v7은 되돌릴 수 없는 마이그레이션이다 — 한 번 올린 브라우저는
    // v6 코드로 DB를 열지 못한다.
    const storesV7 = {
      ...storesV6,
      serverDeletes: "[userId+boardId], userId, boardId",
    };
    this.version(7).stores(storesV7);
    // v8 (finder-folders N1): folders 테이블과 boards.folderId 인덱스. 기존 보드는 folderId가
    // 없어 root에 있다. parentBoardId 인덱스는 N2 마이그레이션이 쓰므로 남긴다. 데이터 변환 없음.
    this.version(8).stores({
      ...storesV7,
      boards: "id, isSystem, lastOpenedAt, parentBoardId, folderId",
      folders: "id, parentFolderId, updatedAt",
    });
    // v9 (finder-folders N2): 캔버스 밑 캔버스(parentBoardId)를 폴더로 바꾸고 파일함 카드와 그 카드에
    // 붙은 연결선을 지운다(state/folderMigration). 인덱스는 v8 그대로다. 미러 밖 원본(Y.Doc)의
    // 파일함 카드는 upgrade 안에서 못 지우므로 settings.folderDocCleanup 에 보드 id 를 남긴다.
    this.version(9)
      .stores({
        ...storesV7,
        boards: "id, isSystem, lastOpenedAt, parentBoardId, folderId",
        folders: "id, parentFolderId, updatedAt",
      })
      .upgrade(async (tx) => {
        const boardsT = tx.table<LegacyBoard, string>("boards");
        const foldersT = tx.table<Folder, string>("folders");
        const notesT = tx.table<Note, string>("notes");
        const connsT = tx.table<Connection, string>("connections");
        const trashT = tx.table<TrashEntry, string>("trash");
        const trashConnsT = tx.table<Connection, string>("trashConnections");
        const settingsT = tx.table<Settings, "singleton">("settings");

        const boards = await boardsT.toArray();
        const boardNotes = await notesT.where("kind").equals("board").toArray();
        const removedIds = boardNotes.map((n) => n.id);
        const touching =
          removedIds.length > 0
            ? [
                ...(await connsT.where("sourceNoteId").anyOf(removedIds).toArray()),
                ...(await connsT.where("targetNoteId").anyOf(removedIds).toArray()),
              ]
            : [];
        const plan = planFolderMigration({
          boards,
          folders: await foldersT.toArray(),
          notes: boardNotes,
          connections: touching,
        });
        if (plan.newFolders.length > 0) await foldersT.bulkPut(plan.newFolders);
        if (plan.changedBoards.length > 0) await boardsT.bulkPut(plan.changedBoards);
        if (plan.removedNoteIds.length > 0) {
          await notesT.bulkDelete(plan.removedNoteIds);
          await tx.table("embeddings").bulkDelete(plan.removedNoteIds);
        }
        if (plan.removedConnectionIds.length > 0) await connsT.bulkDelete(plan.removedConnectionIds);

        const trashed = trashBoardCardIds(await trashT.toArray(), await trashConnsT.toArray());
        if (trashed.trashIds.length > 0) await trashT.bulkDelete(trashed.trashIds);
        if (trashed.trashConnectionIds.length > 0) {
          await trashConnsT.bulkDelete(trashed.trashConnectionIds);
        }

        // 파일함 카드가 살던 문서: 미러에 카드가 있던 보드 + 하위 캔버스를 품었던 보드 + 기본 캔버스.
        const docs = new Set<string>([SYSTEM_BOARD_ID]);
        for (const n of boardNotes) docs.add(normalizeBoardId(n.boardId));
        // 연결선은 시작 메모의 문서에 산다 — 파일함 카드를 가리키는 선의 문서도 정리한다.
        const sourceIds = [...new Set(touching.map((c) => c.sourceNoteId))];
        for (const n of await notesT.bulkGet(sourceIds)) {
          if (n) docs.add(normalizeBoardId(n.boardId));
        }
        for (const b of boards) {
          const p = b.parentBoardId;
          if (p && p !== "system") docs.add(p);
        }
        const existing = await settingsT.get("singleton");
        // 설정 행도 파일함도 없던 빈 DB 면 설정 행을 만들지 않는다(첫 실행 판정을 건드리지 않게).
        if (!existing && docs.size === 1) return;
        const current = existing ?? { ...DEFAULT_SETTINGS };
        await settingsT.put({
          ...current,
          id: "singleton",
          folderDocCleanup: [...new Set([...(current.folderDocCleanup ?? []), ...docs])],
          folderRemovedNoteIds: [
            ...new Set([...(current.folderRemovedNoteIds ?? []), ...plan.removedNoteIds]),
          ],
        });
      });
    // v10 (finder-folders N9): 캔버스 밑 캔버스가 없어졌다. boards.parentBoardId 인덱스를 빼고
    // 행에 남은 빈 parentBoardId 칸(null)도 지운다. 부모가 있던 행은 v9 가 이미 폴더로 바꿨다.
    this.version(10)
      .stores({
        ...storesV7,
        boards: "id, isSystem, lastOpenedAt, folderId",
        folders: "id, parentFolderId, updatedAt",
      })
      .upgrade(async (tx) => {
        await tx
          .table<LegacyBoard, string>("boards")
          .toCollection()
          .modify((b) => {
            if ("parentBoardId" in b) delete b.parentBoardId;
          });
      });
  }
}

let _db: MossDB | null = null;

export function getDB(): MossDB {
  if (!_db) _db = new MossDB();
  return _db;
}

/** 테스트에서 격리된 DB 인스턴스를 만들 때 사용. */
export function createDB(name: string): MossDB {
  return new MossDB(name);
}

/** 테스트 격리용 — 현재 싱글톤을 닫고 다음 getDB()가 새로 만들도록 한다. */
export async function resetDB(): Promise<void> {
  if (!_db) return;
  const db = _db;
  _db = null;
  db.close();
  try {
    await db.delete();
  } catch {
    /* noop */
  }
}
