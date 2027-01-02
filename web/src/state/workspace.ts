"use client";

import { canvasControlInsets } from "@/design/canvasControls";
import { memoFace } from "./memoFace";
import { INDEX_CONTENT, INDEX_HEIGHT, INDEX_WIDTH } from "./indexContent";
import { loadTextLook, saveTextLook, textLook, type TextLook } from "./textLook";
import { awaitFirstContent, countFilledMemos, countReopenedMemo } from "./usage";
import { create } from "zustand";
import type { AINoteRef } from "./aiGate";
import { noRows, useStorage, type RemovedBoardRows } from "./storage";
import { SYSTEM_BOARD_ID, newBoardId, normalizeBoardId } from "./boardIds";
import {
  FolderOpError,
  canMoveBoardTo,
  canMoveFolderTo,
  folderSubtreeIds,
  wouldCreateFolderCycle,
} from "./folders";
import {
  getDB,
  makeFrameNote,
  type Board,
  type Connection,
  type ConnectionSide,
  type Folder,
  type Note,
  type NoteKind,
  type MemoTitleAlign,
  type TextSize,
  type StrokePoint,
  type WallStroke,
  type TextAlign,
  type TextPaper,
} from "./db/schema";
import { migratedContent } from "./markdownMigration";
import { enqueueEmbed as enqueueEmbedRaw } from "./ai/embeddingQueue";
import {
  schedulePersist,
  cancelPersist,
  flushCard,
  flushAll,
  isPersistInFlight,
  persistSettled,
  trackConnectionMirrorWrite,
  trackPersist,
} from "./cardPersist";
import {
  initLiveSync,
  attachLiveDoc,
  broadcastDocWrite,
  isChannelOrigin,
  notifyNoteChanges,
} from "./db/liveSync"; // W8/n3: 다중 탭 동기화
import {
  getActiveBoardDoc,
  getOrOpenBoardDoc,
  closeBoardDoc,
  discardBoardDocByKey,
  isActiveBoard,
  setActiveBoardDoc,
  docKeyForBoard,
  destroyBoardDocs,
  scheduleInactiveClose,
} from "./ydoc/activeDoc";
import {
  putNote as putNoteDoc,
  updateNoteField,
  updateNoteFields,
  deleteNote as deleteNoteDoc,
  deleteConnection as deleteConnectionDoc,
  putConnection as putConnectionDoc,
  putBoard as putBoardDoc,
  notesMap,
  connectionsMap,
  metaMap,
  readNote,
  readNotes,
  readConnection,
  readConnections,
  readBoard,
  readStroke,
  readStrokes,
  strokesMap,
  applyStrokeChanges,
  compareStrokeOrder,
  toSharedNote,
  type SharedNote,
} from "./ydoc/model";
import {
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH,
  resolveMarkerColor,
  resolveMarkerWidth,
} from "./marker/tokens";
import type { MarkerColor, MarkerWidth } from "./marker/tokens";
import {
  isPhoneViewport,
  MARKER_HISTORY_LIMIT,
  type HeldTool,
  type MarkerHistoryEntry,
} from "./marker/heldTool";
import { isWallInputBlocked } from "./marker/inputGate";
import { enterMode } from "./marker/modes";
import { isPenDevice } from "./marker/penInput";
import { redoStickyEdit, stickyEditEntry, undoStickyEdit } from "./marker/stickyHistory";
import {
  MAX_WALL_STROKES,
  clampBoardCoord,
  sanitizeStrokePoints,
} from "./marker/limits";
import { isWallMaterialId, wallMaterialFor, type WallMaterialId } from "./wallMaterials";
import {
  currentWriteOrigin,
  isRemoteTransaction,
  LOCAL_ORIGIN,
  transactLocal,
  UNTRACKED_ORIGIN,
  withWriteOrigin,
  type WriteOrigin,
} from "./ydoc/origin";
import { runBoardLeave, runEditFlush } from "./editFlush";
import {
  addFileStep,
  addTrashStep,
  applyBoardStep,
  beginUndoGroup,
  captureUndoStep,
  createBoardUndo,
  disposeActiveBoardUndo,
  disposeAllBoardUndo,
  dropTrashStep,
  endUndoGroup,
  getBoardUndoKey,
  isBoardUndoManager,
  openUndoStep,
  readFileStep,
  readTrashStep,
  registerUndoStepHooks,
  trashActionFor,
  type TrashStepEntry,
  type UndoDirection,
  type UndoGroupToken,
  type UndoStackItem,
} from "./ydoc/undo";
import { liveFileRefs, setPendingFileRefs } from "./undoFiles";
import {
  applyUndoTrash,
  archiveMirror,
  enqueueTrashJob,
  parkVanishedConnections,
  runTrashJob,
  trackTrashWrite,
  trashIdle,
  trashNotesFromDoc,
  untrashConnections,
  untrashOnBoard,
  type DocTrashEntry,
} from "./undoTrash";
import type { MemoColor } from "@/components/workspace/memoVariety";
import {
  clearSharedSnapshots,
  forgetSharedSnapshot,
  getSharedSnapshot,
  setSharedSnapshot,
} from "./ydoc/sharedSnapshot";
import { readBoardContents, writeToBoardDoc, type BoardContents } from "./ydoc/writeThrough";
import type * as Y from "yjs";
import {
  parseCode,
  parseHandwriting,
  parseStrokes,
  PHOTO_INK_WIDTH,
  serializeBlocks,
  serializeStrokes,
  type CardBlock,
} from "./cardContent";
import {
  encodeFrameContent,
  normalizeFrameBg,
  readFrameContent,
  type FrameContentJson,
} from "./frameContent";

// FEAT-memo-fulltext-search (W4): 본문 평문 검색 — 셀렉터/액션이 위임.
import { searchMemos as searchMemosImpl } from "./memoSearch";
import { normalizeTitle, normalizeTitleTyping } from "./memoTitle";
import { getTemplate } from "@/templates";
import { t, type Translator } from "@/i18n";
import { useToasts } from "./notifications";
import { systemBoardName } from "./systemBoardName";
import { canEditCanvas, notifyCanvasMoveFailed, notifyCanvasViewOnly } from "./canvasEdit";
import {
  anchorPoint,
  nearestSide,
} from "@/components/workspace/connectors/geometry";
import { useAuth } from "./auth";
import { STICKER_DEFAULT_SIZE, newStickerTilt, normalizeStickerAngle, stickerSize } from "./sticker";

/**
 * 시스템 보드 "머무는 생각"의 가상 id. DB에는 row를 두지 않고
 * 실제 노트는 boardId=null로 저장한다 (FEAT-boards 결정 1).
 * 단일 출처는 leaf 모듈 boardIds.ts — ydoc 문서 키도 여기서 파생한다.
 */
export { SYSTEM_BOARD_ID };
export type CurrentBoardId = string;

/**
 * FEAT-memo-table-view: 워크스페이스 표시 모드. 캔버스 ↔ 전체 메모 표 전환(spec §5).
 * 표 모드에서는 Canvas·Dock·캔버스 단축키를 숨긴다(spec §4 영향).
 */
export type WorkspaceView = "canvas" | "table";

/**
 * spec/simple-mode: 간편모드 — 화면 고정 UI를 숨기고 메모지만 남긴다.
 * 표 보기와 같이 켜지지 않는다(표로 바꾸면 풀린다). 저장하지 않는다.
 */
export type SimpleMode = boolean;

/**
 * 캔버스 카드 종류. [[NoteKind]]에서 옛 파일함 카드("board")만 뺐다 — 그 행은 마이그레이션이
 * 지우고, 남은 것이 있어도 캔버스에 싣지 않는다([[isLegacyBoardNote]]).
 */
export type CardKind = Exclude<NoteKind, "board">;

/** finder-folders N9: 옛 파일함 카드 행. 폴더는 Finder 안에만 있어 캔버스에 싣지 않는다. */
export function isLegacyBoardNote(note: { kind: NoteKind }): boolean {
  return note.kind === "board";
}

/**
 * 사이드바 도구 식별자.
 * - 앞쪽 10종은 FEAT-capture 캡처 도구 — CardKind와 1:1.
 * - 나머지는 다른 FEAT(canvas/boards/AI) 담당.
 */
export type ToolId =
  // capture 10종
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
  // FEAT-text-tool: 평문 텍스트 도구 — 카드 생성이지만 capture 10종과 별개(독 항목).
  | "textbox"
  // non-capture (다른 FEAT)
  | "line"
  | "board"
  | "column"
  | "more"
  | "trash"
  // FEAT-sticky-redesign n7/n8: 메모판 — 독에서 끌어 addFrameAt으로 생성.
  | "frame";

/**
 * 캡처 도구 — 독 노출 순서. 단축키는 dockTools.TOOL_KEYS 글자 키다(moss/110).
 * spec FEAT-capture §3 AC-1 의존.
 *
 * FEAT-sticky-redesign: 메모는 한 종류(text)로 통합 — image·link·audio·mindmap·file은
 * 메모 안 블록이 되어 독립 캡처 도구에서 제외(6→1종). CardKind/NoteKind에는
 * 호환·마이그레이션 타겟으로 남는다. 기존 Cmd+2~ 단축키는 대상이 사라져 no-op —
 * 재매핑은 후속(brief §9).
 */
export const CAPTURE_TOOLS = [
  "text",
] as const satisfies readonly ToolId[];

export type CaptureToolId = (typeof CAPTURE_TOOLS)[number];

export interface Card {
  id: string;
  kind: CardKind;
  x: number;
  y: number;
  width: number;
  /** 사용자가 리사이즈한 높이. 미정의면 콘텐츠 자동 높이. */
  height?: number;
  content: string;
  /**
   * FEAT-text-tool: textbox 사용자 색. 미지정이면 기본 잉크 톤.
   * 메모(text)는 해시 색조(memoVariety)를 쓰므로 이 칸을 쓰지 않는다.
   */
  color?: string;
  /** FEAT-text-tool: textbox 글자 크기. 없으면 "m". */
  textSize?: TextSize;
  /** textbox 글자 크기 px(8~120). 있으면 textSize보다 먼저 쓴다. */
  textSizePx?: number;
  /** moss/250: 메모 앞면 제목 자리. 없으면 왼쪽 위. */
  titleAlign?: MemoTitleAlign;
  /** moss/250: 메모 앞면 제목 크기 단계. 없으면 "m". */
  titleSize?: TextSize;
  /** textbox 글 정렬·배경. 없으면 왼쪽·흰 종이([[textLook]]). */
  textAlign?: TextAlign;
  textPaper?: TextPaper;
  /** textbox 칸의 최소 높이. 새 텍스트는 130으로 시작하고 넘치면 높이만 는다. */
  minHeight?: number;
  /**
   * FEAT-text-tool: textbox 폭 모드. true(기본)면 width는 측정값 캐시,
   * false면 사용자 고정 폭. 다른 kind에는 의미 없다.
   */
  autoWidth?: boolean;
  /** 메모·텍스트를 손잡이로 크기 조절하면 true — 정사각·자동 높이 대신 height를 그린다. */
  fixedHeight?: boolean;
  attachmentRef?: string;
  mediaType?: string;
  /**
   * FEAT-markdown-memo-pen: 펜 모드로 이 카드 위에 덧그린 손글씨 레이어(JSON `{paths}`).
   * content와 독립 — 마크다운 본문 위에 겹쳐 그린다. 없으면 그림 없음.
   */
  overlay?: string;
  /**
   * FEAT-sticky-redesign: 메모판 소속. 같은 보드의 kind="frame" 카드 id.
   * frame 카드 자신은 항상 undefined. [[resolveMembership]]이 갱신한다.
   */
  frameId?: string;
  /** spec 220: 붙은 카드 id(스티커만). [[resolveMembership]]이 스티커를 놓을 때 정한다. */
  stickerOn?: string;
  /** FEAT-memo-title: 메모 제목. 평문 한 줄(최대 80자). 비면 undefined. */
  title?: string;
  /**
   * 저장된 기울기(도). 없거나 0이면 id 해시 각도(memoVariety)를 쓴다. MCP의 "손으로 붙인 벽"
   * 배치가 메모·사진에 쓴다. 사진은 이 값이 있을 때만 기운다.
   */
  rotation?: number;
  /** 앞뒤 순서([[paintOrder]]). 없으면 0. */
  z?: number;
  author?: string;
  time?: string;
  aiOptOut?: boolean;
  /**
   * FEAT-home: 재노출 가치 휴리스틱('지금 머무는 생각')의 기준 시각.
   * createdAt 또는 마지막 편집/뷰 시각. Note.lastVisitedAt에서 매핑된다.
   * 신규 카드는 생성 시각으로 초기화된다.
   */
  lastVisitedAt?: number;
}

/**
 * FEAT-privacy AC-3: AI 호출 직전 사용자 동의 대기 중인 요청.
 */
export interface PendingAIGate {
  reason: string;
  notes: AINoteRef[];
  resolve: (confirmed: boolean) => void;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

/**
 * FEAT-connectors: 연결점에서 끌어 선을 잇는 동안의 휘발 상태.
 * pointer는 월드 좌표 — 미리보기 곡선이 포인터를 따라간다.
 */
export interface ConnectionDraft {
  sourceId: string;
  sourceSide: ConnectionSide;
  pointer: { x: number; y: number };
  /** 포인터 아래 연결 대상 카드(자기 자신 제외). */
  targetId: string | null;
  /** 대상 위에 놓이면 강조할 변. */
  targetSide: ConnectionSide | null;
}

/**
 * 사이드바 도구를 마우스로 끌고 있는 동안의 상태.
 * 마우스 클라이언트 좌표는 DockDragPreview가 따라가는 데 쓰인다.
 */
export interface DockDrag {
  toolId: ToolId;
  /** 도크 전용 버튼의 프리뷰 모양 — 할 일·링크는 흰 카드, 사진은 빈 사진 카드(spec/card-faces.md). */
  face?: "todo" | "link" | "photo" | "index";
  screenX: number;
  screenY: number;
}

/** FEAT-boards §8: 보드 삭제 5초 후 영구 폐기 전까지 보관하는 스냅샷. */
export interface PendingBoardUndo {
  board: Board;
  affectedNoteIds: string[];
  /** 지우며 걷어 낸 행. 메모는 이미 휴지통에 있다 — 새로고침으로 이 값이 사라져도 메모는 남는다. */
  rows: RemovedBoardRows;
  expiresAt: number;
  /** 행 지우기가 끝났는가. false인 동안은 실행 취소·닫기를 받지 않는다(지우기가 이어서 행을 지운다). */
  ready: boolean;
}

export const BOARD_UNDO_MS = 5000;

/**
 * finder-folders N1: 폴더 지우기를 5초간 되돌릴 스냅샷. 지운 폴더·캔버스·메모·연결선·임베딩
 * 행 전부다. 메모는 이미 휴지통에 있다. 만료되면 아무도 안 가리키는 파일을 파일 규칙으로 치우고
 * 공유 사본을 정리한다.
 */
export interface PendingFolderUndo extends RemovedBoardRows {
  folders: Folder[];
  boards: Board[];
  expiresAt: number;
  /** 되돌리는 중이다. 행이 돌아올 때까지 실행 취소 기간을 이어 두되 누르기와 만료는 받지 않는다. */
  undoing?: boolean;
}

/** 새 벽 획 입력. id·보드·시각은 스토어가 채운다. */
export interface NewWallStroke {
  id?: string;
  points: StrokePoint[];
  color: MarkerColor;
  width: MarkerWidth;
  createdAt?: number;
}

/** 손으로 줌하는 범위. 피그마와 같은 2%~25600%다. */
export const MIN_SCALE = 0.02;
/** 전체 보기·첫 화면 자동 맞춤은 25% 밑으로 줄이지 않는다. 메모가 점처럼 보이지 않게 한다. */
export const FIT_MIN_SCALE = 0.25;

export type ZoomTier = "near" | "mid" | "far";
export function zoomTier(scale: number): ZoomTier {
  if (scale >= 0.8) return "near";
  if (scale >= 0.4) return "mid";
  return "far";
}
export const MAX_SCALE = 256;

/** 카드 리사이즈 한계. SPEC AC-3. */
export const CARD_MIN_WIDTH = 120;
export const CARD_MIN_HEIGHT = 60;
export const CARD_MAX_WIDTH = 1200;
export const CARD_MAX_HEIGHT = 1200;

/**
 * FEAT-sticky-redesign §4: 메모판 최소/기본 크기. 최소는 schema.makeFrameNote의
 * 클램프 값과 같은 소스여야 한다(240×160) — 여기서도 리사이즈 하한으로 재사용.
 */
export const FRAME_MIN_WIDTH = 240;
export const FRAME_MIN_HEIGHT = 160;

/** 판 폭 한계: 최소 240만 둔다. 최대는 없다. */
export function clampFrameWidth(nextWidth: number): number {
  return Math.max(FRAME_MIN_WIDTH, nextWidth);
}

/** 배경 원본 크기에 맞춘 판 높이 — 폭 × h ÷ w, 최소·최대 높이로 자른다. */
function fitFrameHeight(width: number, bg: { w: number; h: number }): number {
  return Math.max(FRAME_MIN_HEIGHT, Math.round((width * bg.h) / bg.w));
}

/**
 * cmd-z-undo n6: 사진 파일 청소 — 파일 규칙(undoFiles.liveFileRefs) 넷 가운데 아무도 안 가리키는
 * 파일만 지운다. 규칙을 보기 전에 예약 미러 쓰기를 먼저 내보낸다 — 안 내보내면 낡은 미러가 옛
 * ref를 0.3초 더 가리켜 옛 파일을 못 지운다. 휴지통 쓰기 차례에 넣어 앞서 건 휴지통 쓰기가 끝난
 * 뒤 본다. 실패는 무시하고 고아로 둔다.
 */
function sweepFiles(refs: readonly (string | undefined)[]): void {
  const list = [...new Set(refs.filter((r): r is string => !!r))];
  if (list.length === 0) return;
  if (!useStorage.getState().initialized) return;
  void enqueueTrashJob(async () => {
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    await flushAll();
    const live = await liveFileRefs(list);
    const dead = list.filter((r) => !live.has(r));
    if (dead.length === 0) return;
    await storage.purgeAttachments(dead.map((ref) => ({ attachmentRef: ref }) as Note));
  });
}

/**
 * 웨이브 5 리뷰(W5-1): 폴더 삭제는 미러 행을 지우고 메모를 5초 되돌리기 스냅샷에만 둔다. 그 스냅샷과,
 * 지우기·되살리기가 도는 동안의 틈이 가리키는 사진 파일을 파일 규칙 5번으로 건다. 스냅샷을 버릴
 * 때는 그 파일을 sweepFiles로 넘겨 파일 규칙으로 다시 판정한다 — 남은 기록 단계가 쥔 파일은 남는다.
 */
const filesInFlight = new Set<readonly (string | undefined)[]>();

setPendingFileRefs(function* () {
  const boardPending = useWorkspace.getState().pendingBoardUndo;
  if (boardPending) yield* boardPending.rows.notes.map((n) => n.attachmentRef);
  const folderPending = useWorkspace.getState().pendingFolderUndo;
  if (folderPending) yield* folderPending.notes.map((n) => n.attachmentRef);
  for (const refs of filesInFlight) yield* refs;
});

/**
 * cmd-z-undo n6: 동작이 놓은 사진 파일. 기록 단계에 들었으면 그 단계가 쥐고(되살릴 ref까지),
 * 단계가 기록에서 빠질 때 청소한다. 기록에 안 들었으면(기록 안 하는 동작, 기록 없음) 놓은
 * 파일을 바로 청소한다.
 */
function holdOrSweepFiles(
  item: UndoStackItem | null,
  held: readonly (string | undefined)[],
  released: readonly (string | undefined)[],
): void {
  if (item) addFileStep(item, held);
  else sweepFiles(released);
}
export const FRAME_DEFAULT_WIDTH = 320;
export const FRAME_DEFAULT_HEIGHT = 220;

/**
 * FEAT-text-tool §5: textbox 글자 크기 4단의 px. spec의 14/18/28/44.
 * Content·TextStyleToolbar·자동 폭 측정이 공유하는 단일 소스.
 */
export const TEXT_SIZE_PX: Record<TextSize, number> = {
  s: 14,
  m: 18,
  l: 28,
  xl: 44,
};

/** textbox 기본 글자 크기. */
export const TEXT_DEFAULT_SIZE: TextSize = "m";

/** textbox 글자 크기 px 입력 범위. */
export const TEXT_PX_MIN = 8;
export const TEXT_PX_MAX = 120;

/** px 입력을 정수로 반올림해 8~120에 맞춘다. 숫자가 아니면 undefined. */
export function clampTextPx(px: number): number | undefined {
  if (!Number.isFinite(px)) return undefined;
  return Math.min(TEXT_PX_MAX, Math.max(TEXT_PX_MIN, Math.round(px)));
}

/** px에 가장 가까운 단계 — 옛 클라이언트가 textSize만 읽어도 비슷하게 보이게. */
export function nearestTextSize(px: number): TextSize {
  let best: TextSize = "m";
  for (const size of Object.keys(TEXT_SIZE_PX) as TextSize[]) {
    if (Math.abs(TEXT_SIZE_PX[size] - px) < Math.abs(TEXT_SIZE_PX[best] - px)) best = size;
  }
  return best;
}

/** textbox가 그릴 글자 px. textSizePx가 먼저, 없으면 옛 textSize 단계. */
export function textboxFontPx(card: { textSize?: TextSize; textSizePx?: number }): number {
  const px = card.textSizePx === undefined ? undefined : clampTextPx(card.textSizePx);
  return px ?? TEXT_SIZE_PX[card.textSize ?? TEXT_DEFAULT_SIZE];
}

/** 도크에서 새로 만드는 텍스트 칸 — 고정 폭 220, 최소 높이 130(시안 값). */
export const TEXTBOX_NEW_WIDTH = 220;
export const TEXTBOX_NEW_HEIGHT = 130;


/**
 * textbox 자동 폭의 하한(px) — 한 글자만 있어도 담기는 작은 값. 짧은 라벨을
 * CARD_MIN_WIDTH(120)로 부풀리지 않기 위해 고정 폭 리사이즈 하한과 분리한다(§0).
 */
export const TEXTBOX_MIN_AUTO_WIDTH = 16;

/** textbox 자동 폭 좌우 여백(px) — 측정 글자 폭에 더한다(Content와 동일 값). */
export const TEXTBOX_PADDING_X = 14;

/** FEAT-photo-card: 새 사진 카드의 폭(px). 높이는 원본 비율로 계산한다(spec 성공 기준 3). */
export const PHOTO_DEFAULT_WIDTH = 240;

/** 사진의 짧은 변 하한(px) — 가로로 긴 화면 캡처도 잡을 수 있는 높이. */
const PHOTO_MIN_SIDE = 24;
/** 이보다 길쭉한 사진만 끝이 잘린다 — 긴 변 1200에서 짧은 변이 하한에 닿는다. */
const PHOTO_MAX_RATIO = CARD_MAX_WIDTH / PHOTO_MIN_SIDE;
const photoRatio = (ratio: number) => clamp(ratio, 1 / PHOTO_MAX_RATIO, PHOTO_MAX_RATIO);

/** 폭을 한계 안으로 맞추되 비율(가로÷세로)은 지킨다. 높이만 따로 자르면 사진 양옆이 잘린다. */
export function photoSize(width: number, ratio: number): { width: number; height: number } {
  const r = photoRatio(ratio);
  const max = Math.min(CARD_MAX_WIDTH, CARD_MAX_HEIGHT * r);
  const w = clamp(width, Math.min(max, Math.max(CARD_MIN_WIDTH, PHOTO_MIN_SIDE * r)), max);
  return { width: w, height: w / r };
}

/** FEAT-photo-card: 캡션 최대 길이(자). 한 줄만 저장한다(spec 경계 조건). */
export const PHOTO_CAPTION_MAX = 200;

/**
 * FEAT-pen-drawing-engine: 펜 굵기 한계·기본값. 단일 소스는 [[useDrawing]]
 * (handwriting 카드와 메모 overlay 공통). 기존 import 경로 호환을 위해 재노출한다.
 */

/** 카드 PNG (/cards/v2/{kind}.png)의 trim된 종이 가로/세로 비율. resize는 이 비율을 강제한다. */
const CARD_ASPECT_BY_KIND: Record<CardKind, number> = {
  // 메모(text)는 정사각형이 아이덴티티 — 리사이즈·생성이 항상 정사각을 유지한다.
  text: 1,
  checklist: 836 / 1169,
  code: 1114 / 811,
  file: 1062 / 1064,
  handwriting: 1148 / 1171,
  highlight: 1039 / 895,
  audio: 933 / 521,
  mindmap: 1150 / 1147,
  image: 941 / 1081,
  link: 806 / 1151,
  // FEAT-sticky-redesign: 메모판 틀 — PNG 없음, 정사각 비율로 폴백.
  frame: 1,
  // FEAT-text-tool: 텍스트는 종이가 없다 — 비율 강제하지 않음(정사각 폴백은 미사용).
  textbox: 1,
  // FEAT-photo-card: 사진은 원본 비율을 height에 저장한다. addPhotoAt이 실제 비율을
  // 쓰고, 리사이즈는 card.width÷card.height를 쓴다 — 이 표의 값은 미사용 폴백.
  photo: 1,
  // spec 210: 스티커는 card.width÷card.height를 지킨다(state/sticker.ts).
  sticker: 1,
};

export function aspectForKind(kind: CardKind): number {
  return CARD_ASPECT_BY_KIND[kind] ?? 1;
}

/**
 * 메모 높이 보장 — 앞면은 제목만 absolute로 겹쳐 그려 내용 높이가 0이다. 높이 없는
 * 메모는 띠처럼 납작해지므로 폭과 종이 비율로 채운다. 불러오기·저장·시드가 모두
 * 이 함수를 지나 DB에도 화면에도 높이 없는 메모가 남지 않는다.
 */
function memoHeight(kind: CardKind, width: number, height: number | undefined) {
  if (kind !== "text" || height !== undefined) return height;
  return clamp(width / aspectForKind(kind), CARD_MIN_HEIGHT, CARD_MAX_HEIGHT);
}

interface WorkspaceState {
  cards: Card[];
  selectedIds: string[];
  editingId: string | null;
  /**
   * FEAT-memo-expand: 펼치기 모달로 크게 편집 중인 카드 id (없으면 null).
   * inline 편집(editingId)과 상호배타 — 모달 진입 시 editingId를 닫는다.
   */
  expandedCardId: string | null;
  expandedCardMode: "read" | "edit" | null;
  /**
   * FEAT-connectors: 현재 보드 카드에 닿은 active 연결선. 보드 로드 시
   * `storage.loadConnections(cardIds)`로 채운다.
   */
  connections: Connection[];
  /**
   * wall-marker n1 (D1=A): 지금 벽의 벽 획. 획 하나 = 한 행이고, 원본은 보드 Y.Doc의
   * `strokes` 맵이다(Dexie `strokes`는 미러). 그린 순서로 정렬돼 있다. 보드 좌표다.
   */
  wallStrokes: WallStroke[];
  /**
   * wall-marker n6: 고르기 상자로 묶인 벽 획 id. 카드 선택(selectedIds)과 별개 묶음이다 — 포스트잇
   * 획은 포스트잇을 따라다니므로 여기 들어오지 않는다. 마카·천을 집으면 비워진다(불가능한 조합).
   * 그 사이 지워진 획 id가 남아 있을 수 있어 읽는 쪽이 `wallStrokes`와 겹쳐 본다.
   */
  selectedWallStrokeIds: string[];
  /**
   * FEAT-connectors: 선택된 연결선 id. 카드 선택(selectedIds)과 상호 배타 —
   * 한쪽을 고르면 다른 쪽은 비운다.
   */
  selectedConnectionId: string | null;
  /** FEAT-connectors: hover 중인 연결 가능 카드 — 연결점을 띄울 대상. transient. */
  hoveredCardId: string | null;
  /** FEAT-connectors: 연결 드래그 세션 중 미리보기 상태. null이면 드래그 아님. */
  connectionDraft: ConnectionDraft | null;
  viewport: Viewport;
  pendingAIGate: PendingAIGate | null;
  /** FEAT-capture T-6: Cmd+Shift+N에서 사용할 마지막 도구. addCardAt마다 갱신. */
  lastToolId: CaptureToolId;

  /** 사용자 보드 목록 (시스템 보드는 포함하지 않음). 최근 수정 순. */
  boards: Board[];
  /** finder-folders N1: Finder 폴더 목록(B안). 이름 순. */
  folders: Folder[];
  /** 현재 표시 중인 보드 id — 시스템 보드도 예외 없는 UUID id다(n1, "system" 센티널 없음). */
  currentBoardId: CurrentBoardId;
  /** Cmd+B 토글용 — 가장 최근에 머물렀던 사용자 보드 id. */
  lastNonSystemBoardId: string | null;
  /** 보드별 viewport memory — 보드 전환 시 줌·팬 복원용. in-memory only. */
  viewportByBoard: Record<string, Viewport>;
  /** 보드 전환 페이드 (200ms ease-out) 진행 중 표시. UI 레이어가 구독. */
  boardTransitioning: boolean;
  /**
   * n23 작업 4: 부팅 예산(3초)을 넘긴 Dexie→Yjs 이전이 백그라운드에서 계속되는 동안
   * true. UI가 로딩 표시를 띄운다. 이전이 끝나면 스토어를 다시 읽고 false.
   */
  migrationPending: boolean;
  /**
   * 앱이 열리며 첫 보드를 아직 준비하는 중인가. 이때 만든 카드는 불러오기가 덮거나 다른 보드에
   * 놓인다 — 화면의 만들기 입구(canCreateCards)가 받지 않는다. 부팅이 켜고, 주소의 보드를 열거나
   * 열지 못하면 끈다.
   */
  firstBoardPending: boolean;
  /**
   * n3: 부팅(마이그레이션 + loadFromStorage)이 끝났는가. `/b/[boardId]` 동기화가
   * 이전이 끝난 뒤에만 보드를 열도록 하는 신호 — 이전 중 열면 빈/낡은 문서를 읽는다.
   */
  bootstrapComplete: boolean;
  /**
   * first-wall n5: 저장소 초기화·불러오기가 실패했는가. true면 셸이 빈 화면 대신
   * 안내 한 줄과 다시 시도 버튼을 보여 준다. 부팅이 성공하면 false로 돌아온다.
   */
  bootstrapFailed: boolean;
  /** FEAT-memo-table-view: 현재 표시 모드. 기본 캔버스. */
  view: WorkspaceView;
  /** spec/simple-mode: 간편모드. 켜면 도구 줄·경로·독·줌바·이름표를 숨긴다. */
  simpleMode: SimpleMode;
  /** macOS 데스크톱 오버레이 모드(?desktop=1). 켜면 캔버스 배경을 투명하게 두고 간편모드를 함께 켠다. */
  desktopMode: boolean;
  /**
   * FEAT-memo-table-view D1: 표 진입 시점의 보드. 행 클릭이 보드를 바꾼 뒤
   * 메모창을 닫거나 캔버스로 돌아갈 때 이 보드로 복원한다(뷰포트는
   * viewportByBoard가 이미 복원). "캔버스에서 보기"는 의도적 이동이라 비운다.
   */
  tableReturnBoardId: CurrentBoardId | null;
  /**
   * 이 벽에서 이미 화면(뷰포트)을 정했다 — 불러온 직후 최초 fit을 돌렸거나(빈 벽이면 돌릴 게
   * 없어 소진), 검색 점프(panToCard)·fitToCards가 자리를 잡았다. 벽(보드) 단위다: 한 벽에서
   * 정했다고 다른 벽의 최초 fit을 막지 않는다. 표↔캔버스 재마운트에서도 남도록 Canvas 로컬 ref가
   * 아니라 스토어가 든다. 빈 벽으로 열려 소진됐어도 원격 카드가 처음 들어오면 풀린다(W7).
   */
  viewSettledBoardIds: string[];
  /** TemplatePicker 모달 열림 상태 — Cmd+N / "+ 새 보드" 진입점이 공유. */
  templatePickerOpen: boolean;
  /**
   * 직전에 삭제된 보드를 5초간 복구할 수 있도록 보관하는 스냅샷.
   * UI(BoardUndoToast)가 구독하고, expiresAt 시점에 자동으로 null로 비워진다.
   * remote-mcp n1 서버 삭제 보호도 이 값을 본다.
   */
  pendingBoardUndo: PendingBoardUndo | null;
  /** 삭제 확인 다이얼로그 대상 보드 id (null이면 닫힘). */
  deleteDialogBoardId: string | null;
  /** 우클릭 메뉴 → "이름 변경" 시 BoardPicker가 인플레이스 편집을 시작할 신호. */
  pendingRenameBoardId: string | null;

  loadFromStorage: () => Promise<void>;

  setTemplatePickerOpen: (open: boolean) => void;
  /** 삭제 확인 다이얼로그 열기/닫기. */
  openDeleteDialog: (boardId: string | null) => void;
  /** "이름 변경" 컨텍스트 액션 — 해당 보드로 전환 후 인플레이스 편집 시작 신호. */
  requestRenameBoard: (boardId: string) => Promise<void>;
  /** BoardPicker가 편집 모드 진입을 확인했음을 알리는 acknowledge. */
  clearRenameRequest: () => void;
  /**
   * 보드 전환. opts.touchLastOpened=false면 lastOpenedAt을 갱신하지 않는다 —
   * 표 행 열기처럼 맥락 점프일 때 "최근 연 보드" 순서를 흔들지 않기 위함(D1).
   */
  setCurrentBoard: (
    id: CurrentBoardId,
    opts?: { touchLastOpened?: boolean },
  ) => Promise<void>;
  /**
   * n3 D8: 보드 전환 "요청". URL이 원본이라 스토어는 라우터 sink로 push만 하고,
   * 실제 상태 반영은 `/b/[boardId]` 페이지의 effect가 setCurrentBoard로 한다.
   * sink가 없으면(라우터 없는 테스트 환경) setCurrentBoard로 폴백한다.
   */
  navigateToBoard: (id: CurrentBoardId) => Promise<void>;
  /**
   * 새 캔버스를 만들고 연다. finder-folders N6: opts.folderId 면 그 폴더 안에 만들고(공유 폴더면
   * 그 멤버에게 열린다), opts.navigate=false 면 지금 캔버스에 머문다. 만들지 못하면 지금 보드 id 다.
   */
  createBoard: (name?: string, opts?: { folderId?: string | null; navigate?: boolean }) => Promise<string>;
  /**
   * FEAT-templates: 새 보드 생성 + 템플릿의 초기 카드 자동 배치 + 그 보드로 전환.
   * 빈 이름은 i18n 기본명("이름 없는 보드")으로 폴백.
   */
  createBoardFromTemplate: (
    templateId: string,
    name: string,
    t: Translator,
    now?: Date,
  ) => Promise<string>;
  renameBoard: (id: string, name: string) => Promise<void>;
  /**
   * glass-surface: 벽 재질을 바꾼다. 보드 행과 보드 문서에 쓴다. 지금 재질과 같으면 아무것도
   * 쓰지 않고, 모르는 보드·모르는 값은 무시한다. 카드·획 좌표는 건드리지 않는다.
   */
  setWallMaterial: (boardId: string, id: WallMaterialId) => Promise<void>;
  removeBoard: (id: string) => Promise<void>;
  /**
   * UI용 삭제 — 5초 동안 undo 가능. 메모는 boardId=null로 이미 보존된다(spec §8).
   * undo 시 보드 row + 그 보드에 있던 메모들의 boardId 복원.
   */
  removeBoardWithUndo: (id: string) => Promise<void>;
  undoBoardRemove: () => Promise<void>;
  clearBoardUndo: () => void;
  /** 시스템 보드 ↔ 마지막 사용자 보드 토글. 사용자 보드가 없으면 no-op. */
  toggleSystemBoard: () => Promise<void>;

  /* ─────────── FEAT-memo-table-view: 전체 메모 표 ─────────── */
  /** 캔버스 ↔ 표 전환. 표 진입 시 보드를 기억하고, 캔버스 복귀 시 복원한다(D1). */
  setView: (view: WorkspaceView) => void;
  /** spec/simple-mode: 간편모드 켜기/끄기. */
  setSimpleMode: (on: SimpleMode) => void;
  toggleSimpleMode: () => void;
  /** macOS 데스크톱 오버레이 모드 켜기/끄기. 켜면 간편모드도 함께 켠다. */
  setDesktopMode: (on: boolean) => void;
  /** 표 진입 시점 보드로 복원(메모창 닫힘·캔버스 복귀). 없으면 no-op. */
  restoreTableReturn: () => Promise<void>;
  /** P2-4: 캔버스가 자리 잡았음을 표시 — 재마운트 시 최초 fit을 건너뛰게 한다. */
  markViewSettled: (boardId: string) => void;
  /**
   * 표에서 메모로 점프(AC-6) — 메모가 속한 보드로 전환하고 그 카드를 화면 중앙에
   * 선택 상태로 놓은 뒤 캔버스 뷰로 돌아간다. 메모가 없으면 no-op.
   */
  openCardOnCanvas: (noteId: string) => Promise<void>;
  /**
   * 검색 결과로 날아가기(KS-5 T5) — 모든 벽 검색에서 고른 포스트잇의 벽으로 바꾸고
   * 가운데로 옮긴 뒤 둘레를 반짝인다. 고르는 사이 지워진 메모면 아무것도 하지 않는다.
   */
  jumpToCardWithFlash: (noteId: string) => Promise<void>;
  /** 반짝이는 중인 카드(D5). 1.2초 뒤 null. 선택은 그대로 남는다. */
  flashCardId: string | null;
  /** 반짝임 시작 시각(ms) — 같은 카드를 다시 골라도 애니메이션이 처음부터 돈다. */
  flashStartedAt: number | null;

  addCardAt: (toolId: ToolId, x: number, y: number) => string;
  /**
   * FEAT-photo-card: 지정 좌표에 사진 카드를 만든다(기존 addCardAt과 분리한 이유는
   * 첨부 참조·원본 비율이 필요하고 인라인 편집 모드로 들어가면 안 되기 때문).
   * 폭은 [[PHOTO_DEFAULT_WIDTH]], 높이는 `240 × naturalH ÷ naturalW`로 저장한다. 한계를 넘으면 [[photoSize]]를 따른다.
   * 원본 크기를 못 읽으면 정사각형.
   */
  addPhotoAt: (
    x: number,
    y: number,
    /** ref가 없으면 빈 사진 카드 — 카드를 눌러 사진을 고른다(spec/card-faces.md). */
    opts?: {
      ref: string;
      mediaType?: string;
      naturalW?: number;
      naturalH?: number;
      /** 붙여넣기를 시작한 보드. 사진을 저장하는 사이 보드를 바꿨으면 그 보드에 놓는다. */
      boardId?: string;
    },
  ) => string;
  /**
   * 카드 복제(⌘C → ⌘V). source 카드마다 새 id로 (dx, dy)만큼 비켜 만들고 복제본을 고른다.
   * 연결선은 복제하지 않는다.
   * 소속 판은 복제본 자리로 다시 정한다. 만든 id 목록을 돌려준다.
   */
  duplicateCards: (source: readonly Card[], dx: number, dy: number) => string[];
  /**
   * moss/070: 지정 좌표에 인덱스 메모지(130×34 책갈피 색 메모)를 만들고 제목 입력 상태로 둔다.
   * 새 카드 종류가 아니라 본문이 [[INDEX_CONTENT]]인 메모다(spec/card-faces.md 관례).
   */
  addIndexAt: (x: number, y: number) => string;
  /**
   * spec 210: 스티커를 (cx, cy) 월드 좌표가 가운데가 되게 96px로 붙인다. −8°~8°로 기운다.
   * content는 이모지 문자 그대로(또는 `moss:<이름>`). 편집에 들어가지 않는다.
   */
  addStickerAt: (cx: number, cy: number, content: string) => string;
  /** spec 210: 화면 가운데에 스티커를 붙인다(고르기 창에서 클릭). */
  addStickerAtViewportCenter: (content: string, viewportSize?: { width: number; height: number }) => string;
  /** moss/070: 화면 가운데에 인덱스 메모지를 만든다(도크 클릭·글자 키 I). */
  addIndexAtViewportCenter: (viewportSize?: { width: number; height: number }) => string;
  /** 화면 중앙의 world 좌표에 카드 생성 (단축키 진입). viewport 크기는 인자로 주입. */
  addCardAtViewportCenter: (
    toolId: ToolId,
    viewportSize?: { width: number; height: number },
  ) => string;
  moveCard: (id: string, x: number, y: number) => void;
  moveSelectedBy: (dx: number, dy: number) => void;
  /**
   * FEAT-collab-auth n3 D4: 드래그 종료 시 좌표를 Y.Doc에 한 번 쓴다.
   * ids 생략 시 현재 선택. 드래그 중에는 문서를 쓰지 않는다.
   */
  commitMove: (ids?: string[]) => void;
  /**
   * 끄는 동안 화면에서만 옮긴 벽 획(메모판 소속·함께 고른 획)을 문서에 한 번 쓰고, 모든 획의
   * 메모판 소속을 다시 잰다. commitMove 가 부른다. 휴지통·다른 캔버스로 놓는 길도 부른다.
   */
  commitStrokeMoves: () => void;
  /**
   * 사용자 리사이즈. 코너 핸들에서 left/top 엣지를 잡으면 x/y도 함께 이동한다.
   * width/height는 [[CARD_MIN_WIDTH]] ~ [[CARD_MAX_WIDTH]], [[CARD_MIN_HEIGHT]] ~ [[CARD_MAX_HEIGHT]]로 클램프.
   */
  resizeCard: (
    id: string,
    next: { width: number; height: number; x?: number; y?: number; fixHeight?: boolean },
  ) => void;
  /* ─────────── FEAT-sticky-redesign: 메모판(frame) ─────────── */
  /** 지정 좌표에 메모판(기본 320×220, 최소 240×160)을 만든다. n8 독이 부른다. */
  addFrameAt: (x: number, y: number) => string;
  /**
   * 화면 중앙의 world 좌표에 메모판을 만든다(독 Enter/클릭 생성 — 2단계 리뷰 P1-4:
   * 중심 좌표 계산을 addCardAtViewportCenter와 같은 자리(store)에 모은다).
   * viewport 크기는 인자로 주입, 생략 시 window 폴백.
   */
  addFrameAtViewportCenter: (viewportSize?: { width: number; height: number }) => string;
  /**
   * cardIds 각각의 중심점으로 소속 판을 다시 정한다(spec §4 "소속 판정" 전 규칙).
   * 겹친 판은 나중에 만든 판(= cards 배열에서 더 뒤, loadCards가 createdAt 오름차순
   * 정렬을 보장) 우선. frame 카드 자신은 대상에서 제외.
   * 드롭 종료·판 드롭·판 리사이즈 시점에만 호출한다.
   */
  resolveMembership: (cardIds: string[], attachIds?: string[]) => void;
  /**
   * 판과 그 판에 속한 메모 전부를 같은 델타로 옮긴다. 로컬 state는 즉시 갱신하고,
   * DB 반영은 판+멤버를 한 Dexie 트랜잭션으로 쓰는 그룹 쓰기를 각 카드 키로 디바운스 예약한다(동시성 §: 일부만 저장 금지).
   */
  moveFrame: (frameId: string, dx: number, dy: number) => void;
  /** 판 리사이즈. 폭은 [[clampFrameWidth]], 높이는 [[FRAME_MIN_HEIGHT]] 이상. 최대는 없다. */
  resizeFrame: (
    id: string,
    next: { width: number; height: number; x?: number; y?: number },
  ) => void;
  /** 판 이름 변경. 1~40자, trim 후 빈 문자열이면 "새 메모판"으로 되돌린다. */
  renameFrame: (id: string, name: string) => void;
  /**
   * 판 배경 이미지를 올리거나 바꾼다(FEAT-frame-image-template). 파일은 호출부가 이미 저장했다
   * (storePhoto). 옛 파일이 있으면 지운다. 원본 크기(w·h)가 있으면 폭은 두고 높이를
   * 폭 × h ÷ w로 맞춘 뒤 소속을 다시 판정한다(손 리사이즈와 같다).
   */
  setFrameBackground: (
    id: string,
    photo: { ref: string; mediaType: string; w: number; h: number },
  ) => void;
  clearFrameBackground: (id: string) => void;
  /** 판을 지운다. 속한 메모는 제자리에 남고 frameId만 해제한다(메모 자체는 안 지운다). */
  deleteFrame: (id: string) => void;

  setContent: (id: string, content: string) => void;
  /** FEAT-memo-title: 제목 타이핑. normalizeTitleTyping만 적용 — 앞뒤 공백은 살려 둔다(AC-7). */
  setTitle: (id: string, title: string) => void;
  /** FEAT-memo-title-front-edit AC-7: 편집 종료 시 제목 확정 — 앞뒤 공백을 자르고 즉시 영속. */
  commitTitle: (id: string) => void;

  /* ─────────── FEAT-text-tool: 평문 텍스트(textbox) ─────────── */
  /** textbox 글자 크기·색 변경. 지정한 항목만 갱신한다(AC-5). */
  /** textSize를 고르면 그 단계 px로, textSizePx를 주면 8~120으로 맞춰 저장한다. */
  setTextStyle: (id: string, style: { textSize?: TextSize; textSizePx?: number; color?: string }) => void;
  /** textbox 정렬·배경 변경. 고른 값은 이 기기의 다음 새 텍스트도 쓴다. */
  setTextLook: (id: string, look: Partial<TextLook>) => void;
  /**
   * 메모(kind "text") 색을 바꾼다 (spec/memo-color.md). null이면 기본 노랑으로 되돌린다.
   * 메모가 아닌 카드와 이미 그 색인 메모는 건드리지 않는다.
   */
  setMemoColor: (ids: string[], color: MemoColor | null) => void;
  /** 맨 앞·맨 뒤로 보낸다. 여러 장은 서로의 순서를 지킨다. 선택은 푼다. */
  reorderCards: (ids: string[], to: "front" | "back") => void;
  /** moss/250: 메모(kind "text") 앞면 제목의 자리·크기 단계를 바꾼다. 지정한 항목만, 즉시 영속. */
  setMemoTitleStyle: (id: string, style: { titleAlign?: MemoTitleAlign; titleSize?: TextSize }) => void;
  /**
   * 040: 고른 카드(2장 이상)를 한 변에 맞춘다. 기록 1단계 — ⌘Z 한 번에 모두 돌아간다.
   * 판을 옮기면 고르지 않은 멤버도 같은 만큼 따라간다(moveSelectedBy와 같다).
   */
  alignSelected: (edge: AlignEdge) => void;
  /** 카드 기울기를 저장한다(도, ±10으로 자른다). 0이면 id 해시 각도로 돌아간다. 메모판은 기울이지 않는다. */
  setCardRotation: (id: string, deg: number) => void;
  /**
   * textbox 폭 변경. number면 autoWidth=false(고정 폭, 줄바꿈), "auto"면 자동 폭.
   * 고정 폭은 CARD_MIN_WIDTH~CARD_MAX_WIDTH로 클램프한다(AC-4).
   */
  setTextWidth: (id: string, width: number | "auto") => void;
  /**
   * 자동 폭 textbox가 내용 측정값으로 width 캐시를 갱신한다 — autoWidth는 유지한다
   * (§5 "true면 width는 측정값 캐시"). 사용자 리사이즈([[setTextWidth]])와 구분된다.
   */
  setTextMeasuredWidth: (id: string, width: number) => void;
  /**
   * spec/card-faces.md: 흰 카드 앞면(링크·할 일 메모, T)의 실제 높이. 화면이 잴 때마다 메모리에만 쓴다 —
   * 연결선·선택 상자 계산용이고 저장하지 않는다(로드 뒤 다시 잰다).
   */
  setFaceHeight: (id: string, height: number) => void;
  /**
   * 카드 비율이 사진과 달라 잘려 보이던 사진을 지금 상자 안에 통째로 들어오게 줄인다. 가운데는 제자리다.
   * 화면이 사진의 실제 크기를 알 때마다 부른다. 이미 맞으면 아무것도 하지 않는다.
   */
  fitPhoto: (id: string, naturalW: number, naturalH: number) => void;
  /**
   * 메모판 위에 새로 만들어져 바로 판에 속한 카드 — 그 카드가 화면에 뜨면 "착" 모션을 한 번 튼다
   * (끌어 넣을 때와 같은 효과). DraggableCard가 재생하고 비운다. 저장하지 않는다.
   */
  snapCardId: string | null;
  clearSnapCard: () => void;
  /**
   * FEAT-text-tool AC-6: 편집 종료 시 비어 있는 textbox를 휴지통 없이 즉시 삭제.
   * 휴지통·되돌리기를 우회한다(스펙 §2 "되돌리기 대상 아님").
   */
  hardDeleteNote: (id: string) => void;

  setAttachment: (
    id: string,
    ref: string | undefined,
    meta?: { content?: string; mediaType?: string },
  ) => void;
  selectOne: (id: string | null) => void;
  toggleSelect: (id: string) => void;
  selectMany: (ids: string[], additive?: boolean) => void;
  clearSelection: () => void;
  setEditing: (id: string | null) => void;
  /** FEAT-memo-expand: 펼치기 모달을 연다(id) / 닫는다(null). */
  setExpandedCard: (id: string | null, mode?: "read" | "edit") => void;

  /* ─────────── FEAT-connectors: 카드 연결선 ─────────── */
  /** 연결선 새로 만들기. 같은 방향 중복이면 이미 있는 id를 반환하고 그 선을 선택. */
  connectCards: (
    sourceId: string,
    sourceSide: ConnectionSide,
    targetId: string,
    targetSide: ConnectionSide,
  ) => string | null;
  /** 빈 곳 드롭 — (x,y) 중심에 새 메모를 만들고 sourceSide↔마주보는 변으로 잇는다. */
  connectToNewMemo: (
    sourceId: string,
    sourceSide: ConnectionSide,
    x: number,
    y: number,
  ) => string;
  removeConnection: (id: string) => void;
  /** 라벨 갱신. trim 후 빈 문자열이면 label 제거. */
  setConnectionLabel: (id: string, label: string) => void;
  /** 선 선택. 카드 선택은 해제한다. null이면 선택 해제. */
  selectConnection: (id: string | null) => void;
  /** 연결점 노출 대상 카드 hover 갱신(카드 본체·연결점 공용). */
  setHoveredCard: (id: string | null) => void;
  /** 연결 드래그 세션 갱신/종료(null). */
  setConnectionDraft: (draft: ConnectionDraft | null) => void;

  /**
   * wall-marker n2: 손에 든 도구 — 내려놓음(null) · 마카 들림(색 하나) · 천 들림.
   * 동시에 둘을 들 수 없다. 마카·천을 들면 글 편집(editingId)이 닫히고, 글 편집을 시작하면
   * 든 것을 내려놓는다. 휴대폰 크기에서는 들 수 없다.
   */
  heldTool: HeldTool;
  /** 다음 획의 굵기 이름 — 패널에서 고른다. */
  markerWidth: MarkerWidth;
  /** 마지막으로 쓴 마카 색 — 마카를 안 들어도 태블릿 펜이 닿으면 이 색으로 그린다(D5=A). */
  lastMarkerColor: MarkerColor;
  /**
   * 마카 되돌리기 기록(D9=A) — 벽 획과 포스트잇 획을 한 줄로 쌓는다. 보드를 떠나면 비운다.
   * 되돌리기(⌘Z)는 마카나 천을 든 동안만 이 기록을 돌린다.
   */
  markerUndoStack: MarkerHistoryEntry[];
  markerRedoStack: MarkerHistoryEntry[];
  penMode: boolean;
  penUndoStack: { cardId: string; overlay: string }[];
  penRedoStack: { cardId: string; overlay: string }[];
  lastPenCardId: string | null;
  penTool: string;
  penWidth: number;
  canvasHasFitted: boolean;
  setPenMode: (on: boolean) => void;
  togglePenMode: () => void;
  setPenTool: (tool: string) => void;
  setPenWidth: (width: number) => void;
  penUndo: () => void;
  penRedo: () => void;
  penClear: () => void;
  markCanvasFitted: () => void;
  /** 마카를 집는다(들고 있던 것은 내려놓인다). 휴대폰이면 아무 일도 없다. */
  holdMarker: (color: MarkerColor) => void;
  /** 천을 집는다. 휴대폰이면 아무 일도 없다. */
  holdCloth: () => void;
  /** 들고 있는 것을 내려놓는다. */
  releaseTool: () => void;
  setMarkerWidth: (width: MarkerWidth) => void;
  /** 내가 한 마카 동작 하나를 기록에 쌓는다. 다시하기 기록은 무효가 된다. */
  recordMarkerEdit: (entry: MarkerHistoryEntry) => void;
  /** 마카 기록 되돌리기 — 가장 최근 동작을 거꾸로 돌린다. */
  markerUndo: () => void;
  /** 마카 기록 다시하기. */
  markerRedo: () => void;
  /** overlay(손글씨) 레이어만 갱신 — content는 건드리지 않는다. 디바운스 영속. 기록에 쌓는다. */
  setOverlay: (id: string, overlay: string) => void;

  /**
   * wall-marker n1: 벽 획을 하나 더한다. 화면에 바로 올리고, 문서에 즉시 쓰고, Dexie 미러는
   * 디바운스로 쓴다. 저장이 실패해도 화면의 획은 지우지 않는다. 점이 없으면 null.
   */
  addWallStroke: (input: NewWallStroke) => WallStroke | null;
  /** wall-marker n1: 벽 획을 지운다(모르는 id는 건너뛴다). */
  removeWallStrokes: (ids: string[]) => void;
  /** 고른 벽 획을 지운다(Backspace·Delete). 그리기와 달리 보드 ⌘Z로 되돌린다. */
  deleteSelectedWallStrokes: () => void;
  /**
   * wall-marker n1: 지우개 쪼개기 — 원본을 지우고 조각을 더한다. 한 트랜잭션이라 다른 기기에
   * 반만 보이지 않는다. 더해진 획을 돌려준다.
   */
  replaceWallStrokes: (removeIds: string[], add: NewWallStroke[]) => WallStroke[];
  /** wall-marker n1: 고른 벽 획을 평행 이동한다(보드 단위). 그 사이 지워진 획은 되살리지 않는다. */
  moveWallStrokes: (ids: string[], dx: number, dy: number) => void;
  /** 고른 벽 획을 기준점(ox, oy)에서 가로 sx·세로 sy 배로 늘인다. 굵기는 그대로다. */
  scaleWallStrokes: (ids: string[], sx: number, sy: number, ox: number, oy: number) => void;
  /** wall-marker n6: 벽 획 묶음을 바꾼다. 빈 배열이면 푼다. 중복·없는 id는 거른다. */
  selectWallStrokes: (ids: string[]) => void;

  remove: (id: string) => void;
  /** ids를 주면 그 카드들을, 생략하면 지금 선택을 지운다. */
  removeSelected: (ids?: string[]) => void;

  /* ─────────── FEAT-trash: 휴지통 ─────────── */
  /** 휴지통 패널 열림 상태. */
  trashOpen: boolean;
  /** 휴지통 항목 수 — Dock의 점 배지가 구독. */
  trashCount: number;
  setTrashOpen: (open: boolean) => void;
  /** 휴지통 항목 수를 다시 센다(삭제·복구·영구삭제 뒤). */
  refreshTrashCount: () => Promise<void>;
  /**
   * 휴지통에서 복구. fallback으로 현재 보드와 뷰포트 중심을 넘긴다. 복구된 메모의
   * boardId가 현재 보드이면 cards에 넣는다. 아니면 cards는 그대로(AC-5).
   */
  /** at(월드 좌표)을 주면 지금 캔버스의 그 자리에, 없으면 원래 자리(보드가 없으면 화면 가운데)에. */
  restoreFromTrash: (id: string, at?: { x: number; y: number }) => Promise<void>;

  /**
   * FEAT-card-flow REQ-flow-1/2: 현 카드 편집 종료. 콘텐츠가 비어있지 않으면
   * 같은 종류의 새 카드를 현 카드 아래 64px에 생성·편집 모드로 진입.
   * 빈 카드면 편집만 종료하고 null 반환.
   */
  commitAndAddNext: (currentCardId: string) => string | null;
  /**
   * FEAT-card-flow REQ-flow-3: selectedIds[0] 기준 위치(y, x 순) 정렬에서
   * 인접 카드로 선택 이동. 보드 경계 도달 시 wrap-around 안 함 (no-op).
   */
  focusNextCard: (direction: 1 | -1) => void;
  /**
   * FEAT-card-flow REQ-flow-4: selectedIds[0]을 editingId로 설정.
   * 선택이 정확히 1개·캡처 카드일 때만 동작 — 그 외 no-op.
   */
  enterEditOnSelected: () => void;

  /**
   * FEAT-home AC-3: 시스템 보드에 놓인 무소속 카드를 새 보드로 옮긴다.
   * 단일 액션 — 새 보드 생성 + 해당 카드의 boardId 갱신 + 그 보드로 전환.
   * @returns 새로 만들어진 보드 id
   */
  promoteCardToNewBoard: (cardId: string, boardName?: string) => Promise<string>;

  setPendingAIGate: (p: PendingAIGate | null) => void;

  panBy: (dx: number, dy: number) => void;
  zoomAt: (factor: number, screenX: number, screenY: number) => void;
  setScale: (scale: number) => void;
  resetViewport: () => void;

  /** 사이드바 도구 커스텀 드래그 상태. null = 드래그 중 아님. */
  dockDrag: DockDrag | null;
  setDockDrag: (s: DockDrag | null) => void;

  /**
   * 현재 들어올린(드래그 중) 카드 id — lift 시각효과(scale/shadow/z)용. transient.
   * draggingMulti=true면 묶음 드래그라 selectedIds 전체가 함께 떠오른다.
   */
  draggingId: string | null;
  draggingMulti: boolean;
  setDragging: (id: string | null, multi?: boolean) => void;

  /* ─────────── 드롭 하이라이트 ─────────── */
  /**
   * FEAT-trash-drag: 카드 드래그 중 커서가 독의 휴지통 버튼 위에 있는가 — 드롭
   * 하이라이트용. transient.
   */
  dropTargetTrash: boolean;
  setDropTargetTrash: (v: boolean) => void;
  /**
   * FEAT-frame-feel T2: 메모 한 장 드래그 중 "놓으면 속하게 될 판" id — 판 테두리
   * 강조용. transient. 소속 판정과 같은 [[findOwningFrame]]·[[cardCenter]]로 계산한다.
   * 묶음·판 드래그에서는 켜지 않는다(D2).
   */
  dropTargetFrameId: string | null;
  setDropTargetFrame: (id: string | null) => void;
  /**
   * FEAT-frame-feel T4: 판 단독 드래그 중인 판 id — 그 판 멤버들이 흔들림용
   * transform(`--tilt` 기반)을 쓸지 정한다. transient. 드래그 시작·끝에 한 번씩만
   * 쓰고, 각도 갱신은 멤버 DOM의 CSS 변수에 직접 쓴다(스토어 카드 배열 불변, AC-10).
   */
  wobbleFrameId: string | null;
  setWobbleFrame: (id: string | null) => void;
  /**
   * finder-folders N8: 카드(여러 장)를 다른 캔버스로 옮긴다 — 탭이나 Finder 안 캔버스에 떨굴 때.
   * 도착 캔버스의 보이는 영역 가운데에 서로의 배치를 지켜 놓는다. 판을 옮기면 그 판 위 메모도
   * 함께 간다. 함께 옮긴 카드끼리의 연결선은 같이 가고, 남는 카드와 이어진 선은 끊는다.
   * 출발 캔버스의 지우기가 기록 1단계라 cmd+z 한 번에 되돌린다(도착 쪽도 함께 치운다).
   * 옮겼으면 true.
   */
  moveCardsToCanvas: (cardIds: string[], targetBoardId: string) => Promise<boolean>;
  /** finder-folders N8: 카드 드래그 중 커서 아래 탭·Finder 캔버스 id — 드롭 강조용. transient. */
  dropTargetCanvasId: string | null;
  setDropTargetCanvas: (id: string | null) => void;

  /* ─────────── finder-folders N1: 폴더 ───────────
   * 거부는 FolderOpError(code: cycle | system-board | not-found)로 던진다. */
  /** 폴더를 만든다. parentFolderId를 빼면 root다. 새 폴더 id를 돌려준다. */
  createFolder: (name: string, parentFolderId?: string | null) => Promise<string>;
  renameFolder: (id: string, name: string) => Promise<void>;
  /** 폴더를 parentFolderId 아래로(null이면 root로) 옮긴다. 자기·자기 아래로는 거부한다. */
  moveFolder: (id: string, parentFolderId: string | null) => Promise<void>;
  /** 캔버스를 폴더로(null이면 root로) 옮긴다. 기본 캔버스는 거부한다. */
  moveBoardToFolder: (boardId: string, folderId: string | null) => Promise<void>;
  /** 폴더와 안의 폴더·캔버스를 함께 지운다. 5초 동안 undoFolderRemove로 되살린다. */
  removeFolderWithUndo: (id: string) => Promise<void>;
  pendingFolderUndo: PendingFolderUndo | null;
  undoFolderRemove: () => Promise<void>;
  /** 되돌리기 포기 — 삭제 확정. 사진 파일을 파일 규칙으로 치운다. */
  clearFolderUndo: () => void;

  /* ─────────── FEAT-memo-fulltext-search (W4) ─────────── */
  /** 현재 검색어. 빈 문자열이면 검색 비활성(전체 표시). UI/캔버스가 구독. */
  memoSearchQuery: string;
  /** 검색 매칭 카드 id(점수 내림차순). 검색 비활성 시 []. 캔버스 강조/dim·결과목록이 구독. */
  memoSearchMatchIds: string[];
  /**
   * 본문 검색 셀렉터 — 현재 카드들의 text 본문 평문에서 query 매칭(점수순 id+score).
   * 부수효과 없는 순수 조회. 캔버스 필터를 거는 것은 [[filterByKeyword]].
   */
  searchMemos: (query: string) => { id: string; score: number }[];
  /**
   * 검색어로 캔버스 필터(강조/dim) 설정. 빈 문자열이면 원상복귀(AC-2).
   * memoSearchQuery/memoSearchMatchIds를 갱신한다.
   */
  filterByKeyword: (word: string) => void;
  /** 검색 결과 카드로 캔버스를 팬하고 선택한다(AC-3). 카드가 없으면 no-op. */
  panToCard: (
    id: string,
    viewportSize?: { width: number; height: number },
  ) => void;
  /** 메모(text)들이 화면에 꽉 차도록 viewport scale·위치를 맞춘다(새로고침 직후 포커싱용). */
  fitAllCards: (size: { width: number; height: number; insets?: { top: number; right: number; bottom: number; left: number }; contentOnly?: boolean }) => void;
  fitToCards: (viewportSize?: { width: number; height: number }) => void;
}

function isCaptureKind(kind: CardKind): boolean {
  // frame은 텍스트 입력 카드가 아니다 — drop/더블클릭 시 편집 모드로 들어가지 않는다.
  // FEAT-photo-card: 사진도 인라인 편집(editingId)으로 들어가지 않는다 — 캡션은 우클릭
  // 메뉴로만 열고, 더블클릭은 크게 보기다. next-card 양산 흐름(Enter)에서도 제외된다.
  return kind !== "frame" && kind !== "photo" && kind !== "sticker";
}

function kindToDefaultToolId(kind: CardKind): ToolId {
  switch (kind) {
    case "text":
    case "handwriting":
    case "mindmap":
    case "highlight":
    case "checklist":
    case "image":
    case "link":
    case "audio":
    case "file":
    case "code":
      return kind;
    // FEAT-sticky-redesign: frame은 캡처 카드가 아니라 next-card 흐름에 오지 않지만
    // (isCaptureKind가 걸러낸다), 방어적으로 명시.
    case "frame":
      return "text";
    default:
      return "text";
  }
}

export function kindForTool(toolId: ToolId): CardKind {
  switch (toolId) {
    case "text":
    case "handwriting":
    case "mindmap":
    case "highlight":
    case "checklist":
    case "image":
    case "link":
    case "audio":
    case "file":
    case "code":
      return toolId;
    // FEAT-text-tool: 독 "텍스트" 도구 → textbox.
    case "textbox":
      return "textbox";
    // FEAT-sticky-redesign n8: 독 드래그 프리뷰 크기 계산용 — 실제 생성은 addFrameAt.
    case "frame":
      return "frame";
    // 비-capture (column/line/more/trash): 사이드바 정리 도구이지 카드 생성 도구가 아니다.
    // 호출돼도 안전하게 text 카드로 떨어진다 (도구 자체 동작은 FEAT-canvas).
    default:
      return "text";
  }
}

export function widthForKind(kind: CardKind): number {
  switch (kind) {
    case "checklist":
      return 460;
    case "handwriting":
    case "mindmap":
      return 320;
    case "code":
    case "link":
    case "highlight":
      return 260;
    case "audio":
    case "file":
      return 220;
    case "image":
      return 200;
    // FEAT-sticky-redesign: 메모판 기본 폭. addFrameAt은 실제로 이 값을 직접 쓴다.
    case "frame":
      return FRAME_DEFAULT_WIDTH;
    // FEAT-text-tool: 자동 폭 시작 폭 — 내용이 없을 때의 최소 자리.
    case "textbox":
      return TEXTBOX_NEW_WIDTH;
    // FEAT-photo-card: 새 사진 카드 폭(spec 성공 기준 3). 높이는 원본 비율로 계산.
    case "photo":
      return PHOTO_DEFAULT_WIDTH;
    case "sticker":
      return STICKER_DEFAULT_SIZE;
    case "text":
    default:
      return 240;
  }
}

/**
 * 화면 중앙의 client 좌표(sx,sy) — addCardAtViewportCenter·addFrameAtViewportCenter가
 * 공유하는 계산(2단계 리뷰 P1-4: 좌표 계산 단일화).
 * 사이드바가 걷혀 캔버스가 화면 왼쪽 끝부터 시작하므로 fallback도 window 전체 폭.
 */
function viewportCenterScreenPoint(viewportSize?: { width: number; height: number }): {
  sx: number;
  sy: number;
} {
  const fallbackW = typeof window !== "undefined" ? window.innerWidth : 1100;
  const fallbackH = typeof window !== "undefined" ? window.innerHeight : 700;
  const w = viewportSize?.width ?? fallbackW;
  const h = viewportSize?.height ?? fallbackH;
  return { sx: w / 2, sy: h / 2 };
}

/** n10 브라우저 결함4: 화면 중앙 생성이 겹칠 때 비켜 쌓는 간격(px) — spec §4 드롭 규칙과 동일값. */
const CENTER_STACK_OFFSET_PX = 24;

/** 검색으로 날아간 포스트잇이 반짝이는 시간(KS-5 D5). CSS 애니메이션 길이와 같다. */
export const FLASH_DURATION_MS = 1200;
let flashTimer: ReturnType<typeof setTimeout> | null = null;

function rectsOverlapWorld(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

/**
 * n10 브라우저 결함4: 독 Enter(또는 화면 가운데 생성)는 매번 같은 화면 중앙
 * 월드 좌표를 계산한다 — 메모판·메모를 연달아 만들면 정확히 같은 자리에
 * 겹쳐 쌓였다(하나를 살짝 끌면 바로 밑 카드에 흡수됐다). addCardAtViewportCenter·
 * addFrameAtViewportCenter가 공유하는 보정 —
 * 그 자리에 이미(비-frame) 카드가 있으면 spec §4 드롭 규칙과 같은 24px 간격으로
 * 대각선으로 비켜 놓는다. frame은 배경 레이어라 충돌 판정에서 뺀다.
 */
function avoidCenterOverlap(
  x: number,
  y: number,
  width: number,
  height: number,
  cards: Card[],
  visible?: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  const free = (ox: number, oy: number) =>
    !cards.some((c) => {
      if (c.kind === "frame") return false;
      const ch = c.height ?? c.width;
      return rectsOverlapWorld(ox, oy, width, height, c.x, c.y, c.width, ch);
    });
  if (free(x, y)) return { x, y };

  // 화면 안에서 가운데와 가장 가까운 빈자리를 찾는다. 대각선으로만 밀면 큰 카드가
  // 가운데 있을 때 새 카드가 화면 밖에 생겨 안 보였다.
  // ponytail: 40px 격자 전수 — 화면 하나에 후보 ~800개라 충분히 싸다. 느려지면 나선 탐색으로.
  if (visible) {
    const STEP = 40;
    const candidates: { x: number; y: number; d: number }[] = [];
    for (let gx = visible.x; gx + width <= visible.x + visible.width; gx += STEP) {
      for (let gy = visible.y; gy + height <= visible.y + visible.height; gy += STEP) {
        candidates.push({ x: gx, y: gy, d: (gx - x) ** 2 + (gy - y) ** 2 });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    const hit = candidates.find((c) => free(c.x, c.y));
    if (hit) return { x: hit.x, y: hit.y };
  }

  // 화면에 빈자리가 없으면 예전처럼 대각선으로 비켜 쌓는다.
  let ox = x;
  let oy = y;
  const MAX_TRIES = 40;
  for (let i = 0; i < MAX_TRIES && !free(ox, oy); i++) {
    ox += CENTER_STACK_OFFSET_PX;
    oy += CENTER_STACK_OFFSET_PX;
  }
  return { x: ox, y: oy };
}

/** 화면에 보이는 월드 영역 — 가운데 생성이 빈자리를 찾는 범위. */
function visibleWorldRect(
  v: { x: number; y: number; scale: number },
  sx: number,
  sy: number,
): { x: number; y: number; width: number; height: number } {
  return { x: -v.x / v.scale, y: -v.y / v.scale, width: (sx * 2) / v.scale, height: (sy * 2) / v.scale };
}

/**
 * 가운데에 만든 카드가 화면에 다 보이지 않으면 배율은 두고 화면만 옮긴다.
 * 가려지지 않는 영역의 가운데로 데려오고, 그보다 큰 축은 왼쪽·위를 맞춘다.
 */
function revealNewCard(id: string, viewportSize?: { width: number; height: number }): string {
  const s = useWorkspace.getState();
  const card = s.cards.find((c) => c.id === id);
  if (!card || s.desktopMode) return id;
  const { sx, sy } = viewportCenterScreenPoint(viewportSize);
  const v = s.viewport;
  const inset = canvasControlInsets(sx * 2, sy * 2);
  const axis = (offset: number, pos: number, size: number, start: number, end: number) => {
    const from = offset + pos * v.scale;
    const len = size * v.scale;
    if (from >= start && from + len <= end) return offset;
    return start + Math.max(0, (end - start - len) / 2) - pos * v.scale;
  };
  const x = axis(v.x, card.x, card.width, inset.left, sx * 2 - inset.right);
  const y = axis(v.y, card.y, card.height ?? card.minHeight ?? card.width, inset.top, sy * 2 - inset.bottom);
  if (x !== v.x || y !== v.y) {
    s.markViewSettled(s.currentBoardId);
    useWorkspace.setState({ viewport: { ...v, x, y } });
  }
  return id;
}

let counter = 1;
const nextId = () => `c-${Date.now().toString(36)}-${counter++}`;
let connCounter = 1;
/** setCurrentBoard 요청 번호 — 늦게 끝난 옛 전환이 나중 전환을 덮지 않게 한다. */
let boardLoadSeq = 0;
/** 마지막으로 시작한 전환의 요청 번호. 그 전환이 못 열고 끝나면 흐려진 화면을 되돌린다. */
let lastSwitchSeq = 0;
/** 마지막으로 가자고 한 보드. 전환이 끝나기 전에 보던 보드를 다시 누른 것을 알아본다. */
let requestedBoardId: string | null = null;

const clamp = (n: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, n));

/* ─────────── 영속 매핑 ─────────── */

function decodeNoteToCard(note: Note): Card {
  // 옛 파일함 카드는 부르는 쪽이 거른다(isLegacyBoardNote). 걸러지지 않은 행은 빈 메모로 둔다.
  let kind: CardKind = note.kind === "board" ? "text" : note.kind;
  let content = note.content;

  // 옛 comment 마커 JSON(__moss_comment_v1__/$comment)이 담긴 text 행도 그대로
  // 평문 text로 렌더한다 — comment kind는 삭제됐다(크래시 없이 열화 렌더).

  // FEAT-card-allinone + FEAT-markdown-memo-pen: 레거시 단독 카드를 글(text) 카드
  // 블록 모델로 무손실 환원한다. 단독 캡처 도구(code/checklist/highlight/handwriting)는
  // 제거됐고 데이터만 글 카드 블록으로 흡수한다.
  //  - code → code 블록(code/lang 보존), handwriting → handwriting 블록(획 보존)
  //  - checklist/highlight는 전용 블록이 없어 migratedContent로 마크다운화한 뒤
  //    text 블록 1개에 담는다(서식은 평문으로 남지만 내용은 보존).
  if (note.kind === "code") {
    const { code, lang } = parseCode(content);
    const block: CardBlock = lang ? { type: "code", code, lang } : { type: "code", code };
    kind = "text";
    content = serializeBlocks([block]);
  } else if (note.kind === "handwriting") {
    const { paths } = parseHandwriting(content);
    kind = "text";
    content = serializeBlocks([{ type: "handwriting", paths }]);
  } else {
    const md = migratedContent(note.kind, content);
    if (md !== null) {
      kind = "text";
      content = serializeBlocks([{ type: "text", text: md }]);
    }
  }

  return {
    id: note.id,
    kind,
    x: note.x,
    y: note.y,
    width: note.width,
    // 메모(text)는 정사각형 — 옛 데이터의 직사각 height와 높이 없는 행(납작 메모)을
    // width로 정규화한다. 손잡이로 높이를 정한 메모(fixedHeight)만 저장된 높이를 쓴다.
    height: kind === "text" && !(note.fixedHeight && note.height !== undefined) ? note.width : note.height,
    content,
    // FEAT-text-tool: textbox 색·크기·폭 모드. 다른 kind는 이 칸을 쓰지 않는다.
    color: note.color,
    textSize: note.textSize,
    textSizePx: note.textSizePx,
    titleAlign: note.titleAlign,
    titleSize: note.titleSize,
    textAlign: note.textAlign,
    textPaper: note.textPaper,
    minHeight: note.minHeight,
    autoWidth: note.autoWidth,
    fixedHeight: note.fixedHeight,
    attachmentRef: note.attachmentRef,
    mediaType: note.mediaType,
    overlay: note.overlay,
    // FEAT-sticky-redesign: 메모판 소속 — frame 행 자신은 항상 undefined로 저장돼 있다.
    frameId: note.frameId,
    stickerOn: note.stickerOn,
    // FEAT-memo-title: 제목. 옛 행은 필드가 없다 — undefined = 제목 없음.
    title: note.title,
    rotation: note.rotation ? note.rotation : undefined,
    z: Number.isFinite(note.z) ? note.z : undefined,
    aiOptOut: note.aiOptOut || undefined,
    lastVisitedAt: note.lastVisitedAt,
  };
}

/**
 * FEAT-sticky-redesign §4 "소속 판정": 카드 높이 미지정 시 사용할 보수적 기본값.
 * fitToCards의 DEFAULT_H(160)와 같은 값 — 실측 높이를 모르는 상태에서의 중심점 근사.
 */
const FRAME_MEMBERSHIP_DEFAULT_HEIGHT = 160;

/**
 * FEAT-text-tool P2-2: 보드 로드 시 빈(trim) textbox 행을 걷어낸다. 생성 즉시
 * persist되고 빈 삭제가 onBlur에만 있어 새로고침·탭 닫기에서 빈 행이 남는 문제를 막는다.
 * 제거 대상 id는 호출자가 DB에서 영구 삭제(hardDeleteNotes)한다.
 */
export function pruneEmptyTextboxes(cards: Card[]): {
  cards: Card[];
  removedIds: string[];
} {
  const removedIds: string[] = [];
  const kept = cards.filter((c) => {
    if (c.kind === "textbox" && c.content.trim() === "") {
      removedIds.push(c.id);
      return false;
    }
    return true;
  });
  return { cards: kept, removedIds };
}

/** 040: 정렬 막대의 네 변. 가운데 맞춤과 간격 고르기는 범위 밖이다. */
export type AlignEdge = "left" | "right" | "top" | "bottom";

/** 정렬에 쓰는 카드 높이. 미측정이면 판 소속 판정과 같은 근사값. */
export function alignHeight(card: Card): number {
  return card.height ?? FRAME_MEMBERSHIP_DEFAULT_HEIGHT;
}

/**
 * 040: 카드들을 한 변에 맞춘 새 좌표. 왼쪽은 가장 왼쪽 x, 오른쪽은 가장 오른쪽 끝,
 * 위는 가장 위 y, 아래는 가장 아래 끝에 맞춘다. 다른 축은 그대로 둔다. 2장 미만이면 그대로.
 */
export function alignCards(cards: Card[], edge: AlignEdge): Card[] {
  if (cards.length < 2) return cards;
  switch (edge) {
    case "left": {
      const x = Math.min(...cards.map((c) => c.x));
      return cards.map((c) => (c.x === x ? c : { ...c, x }));
    }
    case "right": {
      const r = Math.max(...cards.map((c) => c.x + c.width));
      return cards.map((c) => (c.x + c.width === r ? c : { ...c, x: r - c.width }));
    }
    case "top": {
      const y = Math.min(...cards.map((c) => c.y));
      return cards.map((c) => (c.y === y ? c : { ...c, y }));
    }
    case "bottom": {
      const b = Math.max(...cards.map((c) => c.y + alignHeight(c)));
      return cards.map((c) => (c.y + alignHeight(c) === b ? c : { ...c, y: b - alignHeight(c) }));
    }
  }
}

/** 카드의 중심점(world 좌표). height 미지정이면 보수적 기본값으로 근사. */
export function cardCenter(card: Card): { x: number; y: number } {
  const h = card.height ?? FRAME_MEMBERSHIP_DEFAULT_HEIGHT;
  return { x: card.x + card.width / 2, y: card.y + h / 2 };
}

/** 점이 판 경계 안(경계선 포함)에 있는지. */
function frameContainsPoint(
  frame: Card,
  pt: { x: number; y: number },
): boolean {
  // frame 행은 항상 height를 가진다(makeFrameNote가 필수로 채움) — 방어적 폴백만 둔다.
  const h = frame.height ?? FRAME_MIN_HEIGHT;
  return (
    pt.x >= frame.x &&
    pt.x <= frame.x + frame.width &&
    pt.y >= frame.y &&
    pt.y <= frame.y + h
  );
}

/**
 * 후보 판들 중 점을 포함하는 판을 찾는다. 여러 판이 겹치면 배열에서 더 뒤(=나중에
 * 만든 판 — loadCards가 createdAt 오름차순 정렬을 보장하고, addFrameAt은 배열
 * 끝에 append하므로 순서가 곧 생성 순서다) 판이 이긴다.
 */
export function findOwningFrame(
  frames: Card[],
  pt: { x: number; y: number },
): Card | undefined {
  let winner: Card | undefined;
  for (const f of frames) {
    if (frameContainsPoint(f, pt) && (!winner || layerOf(f) >= layerOf(winner))) winner = f;
  }
  return winner;
}

/* ─────────── 앞뒤 순서 ─────────── */

const layerOf = (card: Card): number => card.z ?? 0;
const byLayer = (a: Card, b: Card): number => layerOf(a) - layerOf(b);

/**
 * 그리는 순서(뒤가 위). z 로 안정 정렬하고, 붙은 스티커는 붙은 카드 바로 뒤에 둔다.
 * 메모판은 z-index 를 주지 않아 순서와 상관없이 다른 카드 아래다. 원본 배열은 바꾸지 않는다.
 */
export function paintOrder(cards: readonly Card[]): Card[] {
  const ids = new Set(cards.map((c) => c.id));
  const attached = new Map<string, Card[]>();
  const rest: Card[] = [];
  for (const c of cards) {
    if (c.kind === "sticker" && c.stickerOn !== undefined && ids.has(c.stickerOn)) {
      attached.set(c.stickerOn, [...(attached.get(c.stickerOn) ?? []), c]);
    } else rest.push(c);
  }
  return rest.sort(byLayer).flatMap((c) => [c, ...(attached.get(c.id)?.sort(byLayer) ?? [])]);
}

/** 새 카드의 z — 같은 무리의 최대값. 같은 값이면 배열 뒤가 위라 새 카드가 맨 위다. */
function topLayer(cards: readonly Card[], kind: CardKind): number | undefined {
  let max = 0;
  for (const c of cards) {
    if ((c.kind === "frame") === (kind === "frame")) max = Math.max(max, layerOf(c));
  }
  return max > 0 ? max : undefined;
}

/* ─────────── spec 220: 카드에 붙인 스티커 ─────────── */

/** 스티커가 붙을 수 있는 카드 — 스티커·메모판이 아닌 카드. 메모판에 놓인 스티커는 frameId로 붙는다. */
function canHoldSticker(card: Card): boolean {
  return card.kind !== "sticker" && card.kind !== "frame";
}

/**
 * 점(스티커 가운데) 아래 맨 위 카드. z 가 크거나, 같으면 배열 뒤가 위다. 기울기는 보지 않는다.
 * 스티커 크기를 바꿀 때 비율로 맞추지 않는다 — 스티커는 카드 왼쪽 위 기준 거리를 지킨다.
 */
export function findStickerTarget(
  cards: readonly Card[],
  pt: { x: number; y: number },
): Card | undefined {
  let winner: Card | undefined;
  for (const c of cards) {
    if (!canHoldSticker(c) || (winner && layerOf(c) < layerOf(winner))) continue;
    const h = memoHeight(c.kind, c.width, c.height) ?? c.width;
    if (pt.x >= c.x && pt.x <= c.x + c.width && pt.y >= c.y && pt.y <= c.y + h) winner = c;
  }
  return winner;
}

/** ids에 그 카드들에 붙은 스티커 id까지 더한 새 Set. 스티커는 스티커에 붙지 않아 한 단계면 된다. */
/** 카드와 스티커가 "함께" 휴지통에 갔다고 보는 지운 시각 차이(ms). 한 번 지우기는 같은 묶음 쓰기다. */
const STICKER_TRASH_TOGETHER_MS = 2000;

export function withAttachedStickers(cards: readonly Card[], ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  if (out.size === 0) return out;
  for (const c of cards) {
    if (c.kind === "sticker" && c.stickerOn !== undefined && out.has(c.stickerOn)) out.add(c.id);
  }
  return out;
}

function persistCardDexie(card: Card, boardId: string | null): Promise<Note> {
  const storage = useStorage.getState();
  if (!storage.initialized) return Promise.resolve(initialNoteFromCard(card, boardId));
  const content = card.content;
  // FEAT-ai-pipeline §2: 메모 저장 시 임베딩 큐로 enqueue.
  // moveCard처럼 본문 변경 없이 호출되는 경로에서도 큐 안에서 콘텐츠 해시
  // 비교로 cache hit이면 skip하므로 안전(AC-4).
  // FEAT-sticky-redesign: 메모판(frame) content는 {name} JSON이라 역시 skip.
  // FEAT-text-tool: textbox는 AI 파이프라인 대상 아님(spec §2) — enqueue하지 않는다.
  if (card.kind !== "frame" && card.kind !== "textbox") {
    // FEAT-memo-title: 임베딩 입력은 "제목 + 빈 줄 + 본문". 해시가 입력 전체로 계산되므로
    // 제목만 바뀌어도 다시 임베딩된다(AC-9). 제목 없으면 본문만.
    const embedInput = card.title ? `${card.title}\n\n${content}` : content;
    enqueueEmbedRaw(card.id, embedInput, !!card.aiOptOut);
  }
  // 웨이브 5 리뷰(W5-2): 바로 시작한 쓰기도 진행 중으로 센다 — 보드 이전이 이 쓰기 뒤에 미러를 고친다.
  return trackPersist(card.id, storage.saveNote({
    id: card.id,
    boardId,
    kind: card.kind,
    x: card.x,
    y: card.y,
    width: card.width,
    height: memoHeight(card.kind, card.width, card.height),
    content,
    // FEAT-text-tool: textbox 색·크기·폭 모드 영속. undefined를 patch에 실으면
    // mergeNote 스프레드가 기존 값을 지우므로 정의된 항목만 싣는다.
    ...(card.color !== undefined ? { color: card.color } : {}),
    ...(card.textSize !== undefined ? { textSize: card.textSize } : {}),
    ...(card.textSizePx !== undefined ? { textSizePx: card.textSizePx } : {}),
    ...(card.titleAlign !== undefined ? { titleAlign: card.titleAlign } : {}),
    ...(card.titleSize !== undefined ? { titleSize: card.titleSize } : {}),
    ...(card.textAlign !== undefined ? { textAlign: card.textAlign } : {}),
    ...(card.textPaper !== undefined ? { textPaper: card.textPaper } : {}),
    ...(card.minHeight !== undefined ? { minHeight: card.minHeight } : {}),
    ...(card.autoWidth !== undefined ? { autoWidth: card.autoWidth } : {}),
    ...(card.fixedHeight !== undefined ? { fixedHeight: card.fixedHeight } : {}),
    attachmentRef: card.attachmentRef,
    mediaType: card.mediaType,
    overlay: card.overlay,
    // FEAT-sticky-redesign: 메모판 소속. resolveMembership/moveFrame이 별도 트랜잭션으로
    // 갱신하는 경로도 있지만, 일반 persist 경로(setContent 등)에서도 값이 실려야 유실이 없다.
    frameId: card.frameId,
    stickerOn: card.stickerOn,
    title: card.title,
    aiOptOut: !!card.aiOptOut,
    rotation: card.rotation ?? 0,
    // undefined 도 싣는다 — 되돌리기 뒤 미러에 옛 z 가 남지 않게.
    z: card.z,
  }));
}

/* ─────────── n23 작업 2: 공유 문서 쓰기의 단일 통로 ───────────
 *
 * 카드→문서 Note 변환과 "어떤 필드가 공유인가" 결정을 이 한 곳에 모은다.
 * 호출부는 persistCard/persistCardDebounced만 부르고, 이들이 문서 쓰기를 포함한다.
 * 드래그 중 쓰기 금지(D4)는 `{doc:false}`로 명시한다 — 좌표는 commitMove가 한 번 쓴다.
 */

/** 카드의 공유 필드를 활성 문서에 반영한다(없으면 생성). 문서에 안 실리는 기기 로컬
 * 필드(lastVisitedAt)는 쓰지 않는다. 생성 시각은 불변이라 기존 메모에는 갱신하지 않는다. */
function writeCardToDoc(card: Card, boardId: string | null, origin?: WriteOrigin): void {
  withActiveDoc(boardId, (doc) => writeCardToDocHandle(doc, card, boardId, origin));
}

/**
 * cmd-z-undo 웨이브 4 리뷰 2바퀴(W4-7): 보드에 있는 카드의 미러 행을 지금 카드 값으로 바로 쓴다.
 * 예약 쓰기는 버린다. 휴지통 행을 뺀 뒤에 부른다 — 휴지통 행이 있는 동안 돈 쓰기는 saveNote가
 * 건너뛰었다(휴지통이 이긴다).
 */
async function writeMirrorNow(ids: string[], boardId: string | null): Promise<void> {
  for (const id of ids) {
    const card = useWorkspace.getState().cards.find((c) => c.id === id);
    if (!card) continue;
    cancelPersist(id);
    await persistCardDexie(card, boardId);
  }
}

function persistCard(
  card: Card,
  boardId: string | null,
  opts?: { doc?: boolean; origin?: WriteOrigin },
): Promise<Note> {
  if (opts?.doc !== false) writeCardToDoc(card, boardId, opts?.origin);
  return persistCardDexie(card, boardId);
}

/** moveCard / setContent 같은 빈번한 변경은 300ms 디바운스 후 영속.
 * 문서 반영은 즉시(원격 피어가 곧 본다), Dexie 미러만 디바운스한다.
 * 타이머·flush 기계는 cardPersist.ts(seam)로 분리 — 동작 불변, persist 본문만 주입.
 * flushCard/flushAll은 언마운트·beforeunload 유실 가드(W1)용으로 재노출. */
export { flushCard, flushAll };

function persistCardDebounced(
  card: Card,
  boardId: string | null,
  opts?: { doc?: boolean },
) {
  if (opts?.doc !== false) writeCardToDoc(card, boardId);
  if (untrackedOwnFields) {
    const doc = isActiveBoard(boardId) ? getActiveBoardDoc()?.doc : undefined;
    // Measured dimensions are derived cache metadata. Keep them usable for
    // offscreen connectors/membership without stamping a read as a user edit.
    schedulePersist(`measured:${card.id}`, async () => {
      if (!useStorage.getState().initialized) return;
      await persistSettled([card.id]);
      const current = doc ? readNote(doc, card.id) : undefined;
      if (!current) return;
      const fields = { width: current.width, height: current.height, frameId: current.frameId };
      const db = getDB();
      await db.transaction("rw", db.notes, () => db.notes.update(card.id, fields));
    }, boardId);
    return;
  }
  schedulePersist(card.id, async () => {
    // 끌기 중 예약한 사본은 놓을 때 바뀐 frameId·stickerOn 을 모른다 — 실행 시점의 카드를 쓴다.
    const latest = useWorkspace.getState().cards.find((c) => c.id === card.id) ?? card;
    await persistCardDexie(latest, boardId);
  }, boardId);
}

/* ─────────── FEAT-collab-auth n3: Y.Doc 쓰기·반영 ───────────
 *
 * 원본은 보드 Y.Doc. Dexie `notes`는 검색·휴지통·서브캔버스 집계가 읽는
 * 파생 인덱스로 계속 미러링한다(마이그레이션 n2가 붙기 전까지 읽기 경로를
 * 바꾸면 기존 Dexie 시드 테스트가 전부 깨진다 — 갭은 결산에 기록).
 */

/** Card를 문서에 처음 넣을 때의 전체 Note. */
function initialNoteFromCard(card: Card, boardId: string | null): Note {
  const now = Date.now();
  return {
    id: card.id,
    boardId,
    kind: card.kind,
    x: card.x,
    y: card.y,
    width: card.width,
    height: memoHeight(card.kind, card.width, card.height),
    rotation: card.rotation ?? 0,
    content: card.content,
    // FEAT-text-tool: textbox 색·크기·폭 모드도 공유 필드다. 없으면 싣지 않는다.
    ...(card.color !== undefined ? { color: card.color } : {}),
    ...(card.textSize !== undefined ? { textSize: card.textSize } : {}),
    ...(card.textSizePx !== undefined ? { textSizePx: card.textSizePx } : {}),
    ...(card.titleAlign !== undefined ? { titleAlign: card.titleAlign } : {}),
    ...(card.titleSize !== undefined ? { titleSize: card.titleSize } : {}),
    ...(card.textAlign !== undefined ? { textAlign: card.textAlign } : {}),
    ...(card.textPaper !== undefined ? { textPaper: card.textPaper } : {}),
    ...(card.minHeight !== undefined ? { minHeight: card.minHeight } : {}),
    ...(card.autoWidth !== undefined ? { autoWidth: card.autoWidth } : {}),
    ...(card.fixedHeight !== undefined ? { fixedHeight: card.fixedHeight } : {}),
    attachmentRef: card.attachmentRef,
    mediaType: card.mediaType,
    overlay: card.overlay,
    frameId: card.frameId,
    ...(card.stickerOn !== undefined ? { stickerOn: card.stickerOn } : {}),
    ...(card.z !== undefined ? { z: card.z } : {}),
    title: card.title,
    aiOptOut: !!card.aiOptOut,
    createdAt: now,
    updatedAt: now,
    lastVisitedAt: now,
  };
}

/** 활성 보드 문서가 있으면 그 안에서 fn을 실행하고 true를 돌려준다(없으면 no-op, false). */
function withActiveDoc(
  boardId: string | null,
  fn: (doc: Y.Doc) => void,
): boolean {
  if (!isActiveBoard(boardId)) return false;
  const doc = getActiveBoardDoc()?.doc;
  if (!doc) return false;
  fn(doc);
  return true;
}

/** n23 P2-11: 마지막으로 문서에 쓴 공유 필드 스냅샷. 로컬이 실제로 바꾼 필드만
 * 문서에 쓰기 위한 기준이다 — 원격이 바꾼 필드를 낡은 로컬 값으로 덮지 않는다.
 * n23 재심사 2R-2: 문서 쓰기 단일 출구가 갱신하고 삭제 경로가 버린다. */

/** 문서 하나에 카드 공유 필드를 쓴다(없으면 생성). 활성/비활성 보드 공통 경로. */
function writeCardToDocHandle(
  doc: Y.Doc,
  card: Card,
  boardId: string | null,
  origin?: WriteOrigin,
): void {
  const full = initialNoteFromCard(card, boardId);
  const shared = toSharedNote(full);
  const write = (fields: Partial<SharedNote>) =>
    // cmd-z-undo n4: 수정 시각만 바뀐 쓰기는 기록 안 하는 origin(T20 첫째).
    updateNoteFields(
      doc,
      card.id,
      fields,
      onlyStampChanges(doc, card.id, fields) ? UNTRACKED_ORIGIN : origin,
    );
  if (notesMap(doc).get(card.id) === undefined) {
    putNoteDoc(doc, full, origin);
    setSharedSnapshot(card.id, shared);
    return;
  }
  const prev = getSharedSnapshot(card.id);
  if (prev === undefined) {
    // 스냅샷이 없으면(재로드 뒤 첫 갱신) 전체를 갱신한다 — 생성 시각은 보존.
    const fields: Partial<SharedNote> = { ...shared };
    delete fields.createdAt;
    write(fields);
    setSharedSnapshot(card.id, shared);
    return;
  }
  // n23 P2-11: 스냅샷과 달라진 필드만 쓴다. updateNoteFields가 이미 문서와 같은
  // 값은 건너뛰므로, 원격이 바꾼 width 등을 로컬 낡은 값으로 덮지 않는다.
  // cmd-z-undo 웨이브 3: 기록 안 하는 동작(자동 측정) 안이면 그 동작의 자기 칸만 쓴다.
  // 스토어에만 둔 다른 칸(드래그·크기 조절 중 x 등)을 기록 밖으로 쓰지 않는다.
  const own = untrackedOwnFields;
  const diff: Partial<SharedNote> = {};
  const prevRec = prev as Record<string, unknown>;
  for (const [field, value] of Object.entries(shared)) {
    if (field === "createdAt") continue;
    if (own && !own.includes(field)) continue;
    if (prevRec[field] !== value) (diff as Record<string, unknown>)[field] = value;
  }
  for (const field of Object.keys(prevRec)) {
    if (own && !own.includes(field)) continue;
    if (!(field in shared) && prevRec[field] !== undefined) {
      (diff as Record<string, unknown>)[field] = undefined;
    }
  }
  if (Object.keys(diff).length > 0) write(diff);
  // 자기 칸만 새 값으로 바꾸고 나머지는 이전 값으로 둔다 — 다음 기록 쓰기가 남은 칸을 쓴다.
  setSharedSnapshot(card.id, own ? withOwnFieldsFrom(prev, shared, own) : shared);
}

/** 스냅샷 prev에서 own 칸만 next 값으로 바꾼 사본. next에 없는 칸은 지운다. */
function withOwnFieldsFrom(
  prev: SharedNote,
  next: SharedNote,
  own: readonly string[],
): SharedNote {
  const out = { ...prev } as Record<string, unknown>;
  const nextRec = next as Record<string, unknown>;
  for (const field of own) {
    if (field in nextRec) out[field] = nextRec[field];
    else delete out[field];
  }
  return out as SharedNote;
}

/** 문서와 비교해 바뀌는 칸이 updatedAt뿐인가. 바뀌는 칸이 없으면 false(쓸 것이 없다). */
function onlyStampChanges(doc: Y.Doc, noteId: string, fields: Partial<SharedNote>): boolean {
  const map = notesMap(doc).get(noteId) as Y.Map<unknown> | undefined;
  if (!map) return false;
  let stamp = false;
  for (const [field, value] of Object.entries(fields)) {
    const changes = value === undefined ? map.has(field) : map.get(field) !== value;
    if (!changes) continue;
    if (field !== "updatedAt") return false;
    stamp = true;
  }
  return stamp;
}

/** 보드 전환·로드 시 활성 문서에 원격 반영 observer를 건다. 이전 것을 해제한다. */
let unbindDocReflection: (() => void) | null = null;

/** 원격 연결선 반영의 Dexie 파생 쓰기 디바운스(6(d)). */
const CONNECTION_MIRROR_DEBOUNCE_MS = 300;

/**
 * n23 작업 1: 앱 읽기 경로 — 카드는 보드 문서가 원본이다. 기기 로컬 필드(lastVisitedAt)만 Dexie
 * 미러에서 읽은 locals를 합친다. Dexie notes가 비어도 문서만으로 열린다.
 * 정렬은 createdAt 오름차순(loadCards와 같은 규약 — 겹친 판 판정이 순서에 의존).
 */
function readBoardCards(doc: Y.Doc, locals: Record<string, number>): Card[] {
  return readNotes(doc)
    .filter((n) => !isLegacyBoardNote(n))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    .map((n) => {
      const local = locals[n.id];
      return decodeNoteToCard(
        local === undefined ? (n as Note) : ({ ...n, lastVisitedAt: local } as Note),
      );
    });
}

/**
 * 보드를 여는 유일한 길. 디스크를 기다리는 일을 다 끝낸 뒤 swap을 기다림 없이 부른다 — swap 안에서
 * 쓰기 대상 문서와 화면을 함께 바꾸면, 그 앞의 쓰기는 모두 떠나는 보드에 남는다.
 */
async function openBoard(
  boardId: string,
  swap: (doc: Y.Doc, locals: Record<string, number>) => void,
): Promise<void> {
  for (;;) {
    const handle = getOrOpenBoardDoc(boardId);
    try {
      await handle.whenLoaded;
    } catch (err) {
      // n23 P1-4: 로드에 실패한 핸들은 버린다. 남겨 두면 재시도가 영영 열지 못한다.
      discardBoardDocByKey(docKeyForBoard(boardId));
      throw err;
    }
    const storage = useStorage.getState();
    const locals = storage.initialized ? await storage.loadLastVisitedAt(boardId) : {};
    // 기다리는 사이 다른 경로(비활성 문서 TTL)가 이 문서를 닫았으면 다시 연다.
    if (getOrOpenBoardDoc(boardId) !== handle) continue;
    swap(handle.doc, locals);
    return;
  }
}

/**
 * 쓰기 대상 문서·원격 반영·탭 사이 방송·화면·되돌리기 기록을 기다림 없이 한 번에 바꾼다.
 * activeKey(activeDoc)와 currentBoardId가 어긋나는 순간이 없어야 withActiveDoc이 쓰기를 버리지 않는다.
 * @returns 불러오며 뺀 빈 글상자 id. 부르는 쪽이 문서와 미러에서 지운다.
 */
function swapBoard(
  boardId: string,
  doc: Y.Doc,
  locals: Record<string, number>,
  patch: Partial<WorkspaceState>,
): string[] {
  // 기다리는 동안 떠나는 보드에서 이어 친 글, 그리던 획, 끌던 카드를 그 보드에 먼저 쓴다.
  runBoardLeave();
  // cmd-z-undo n3: 보드를 떠나면(같은 보드 재로드도) 그 보드 기록을 버린다(D6 B).
  disposeActiveBoardUndo();
  setActiveBoardDoc(boardId);
  bindActiveDocReflection(doc, boardId);
  attachLiveDoc(doc, docKeyForBoard(boardId));
  // FEAT-text-tool: 빈 textbox는 불러올 때 지운다.
  const { cards, removedIds } = pruneEmptyTextboxes(readBoardCards(doc, locals));
  useWorkspace.setState({
    ...patch,
    cards,
    connections: activeConnectionsAmong(readConnections(doc), cards.map((c) => c.id)),
    wallStrokes: adoptLegacyStrokes(loadBoardStrokes(boardId), cards),
    selectedWallStrokeIds: [],
    selectedConnectionId: null,
  });
  openBoardHistory(boardId);
  return removedIds;
}

/** 불러오며 뺀 빈 글상자를 원본 문서와 미러에서 지운다. 기록 안 하는 쓰기다. */
async function dropEmptyTextboxes(ids: string[], boardId: string): Promise<void> {
  if (ids.length === 0) return;
  await useStorage.getState().hardDeleteNotes(ids, boardId, { origin: UNTRACKED_ORIGIN });
}

/** cmd-z-undo n3: 펜 모드 묶음 토큰. 묶음은 스토어가 소유하고 penMode 상태를 따른다. */
let penGroupToken: UndoGroupToken | null = null;

/**
 * cmd-z-undo n3: 활성 보드의 캔버스 기록을 만든다. 불러오기·정리·시드가 끝난 뒤에만 부른다.
 * 펜 모드가 켜진 채 보드를 바꿨으면 새 기록에서 펜 묶음을 다시 연다. 옛 보드 토큰은
 * 세대가 달라 늦게 끝나도 무시된다.
 */
function openBoardHistory(storageBid: string | null): void {
  if (!isActiveBoard(storageBid)) return;
  const handle = getActiveBoardDoc();
  if (!handle) return;
  createBoardUndo(docKeyForBoard(storageBid), handle.doc);
  penGroupToken = useWorkspace.getState().penMode ? beginUndoGroup() : null;
  reopenEditGroup();
}

/* ─────────── cmd-z-undo n4: 동작 하나 = 기록 1단계 ───────────
 *
 * 문서에 쓰는 사용자 동작(스토어 액션)은 recorded()로 감싼다. 가장 바깥 액션의 진입에서만
 * openUndoStep으로 새 단계를 연다 — 안쪽에서 부르는 다른 액션(setFaceHeight 안의
 * resolveMembership 등)은 단계를 열지 않는다. openUndoStep은 묶음 안(깊이 > 0)이거나
 * 기록 안 하는 origin 문맥이면 아무것도 안 한다(undo.ts). 그래서 브리지·자동 측정처럼
 * 기록 안 하는 문맥에서 들어온 액션은 단계를 가르지 않는다.
 *
 * 편집 묶음은 스토어가 소유한다: editingId나 expandedCardId가 가리키는 카드마다 연다.
 * 액션 안의 상태 변화는 액션이 끝난 뒤 한 번에 맞춘다. 카드를 만드는 액션은 시작할 때
 * 열린 편집 묶음을 먼저 닫는다 — 생성이 1단계, 그 뒤 편집이 1단계다.
 */
let actionDepth = 0;

function recorded<A extends unknown[], R>(
  fn: (...args: A) => R,
  opts?: { creates?: boolean },
): (...args: A) => R {
  return (...args: A): R => {
    if (actionDepth === 0) {
      const origin = currentWriteOrigin();
      if (opts?.creates && origin !== UNTRACKED_ORIGIN) closeEditGroup();
      openUndoStep(origin);
    }
    actionDepth += 1;
    try {
      return fn(...args);
    } finally {
      actionDepth -= 1;
      if (actionDepth === 0) syncEditGroup();
    }
  };
}

/**
 * 바깥 사용자 동작 하나 — 화면이 스토어 액션 여러 개를 부르는 손짓(붙여넣기, 도크 버튼 등)을
 * 기록 1단계로 묶는다. 안쪽 액션은 단계를 다시 열지 않는다. 편집 묶음은 끝난 뒤 맞춘다 —
 * 새 카드의 편집 묶음은 생성 단계가 닫힌 뒤 열린다. 동기 구간에만 걸린다.
 */
export function runAsUserAction<R>(fn: () => R, opts?: { creates?: boolean }): R {
  return recorded(fn, opts)();
}

/**
 * 앞 동작에 이어 쓴다 — 안쪽 액션이 새 단계를 열지 않는다. 쓰기는 yjs가 맨 위 단계에 합친다
 * (captureTimeout 안일 때). 부르는 쪽은 맨 위 단계가 자기 앞 쓰기 그대로인지(undoTopMarker)
 * 먼저 확인한다. 열어 두는 묶음이 없어서 다른 동작은 늘 스스로 단계를 연다.
 */
export function continueUserAction<R>(fn: () => R): R {
  actionDepth += 1;
  try {
    return fn();
  } finally {
    actionDepth -= 1;
    if (actionDepth === 0) syncEditGroup();
  }
}

/** 기록 안 하는 동작의 자기 칸. 그 문맥에서 문서 쓰기(diff 갈래)는 이 칸만 쓴다. null이면 제한 없음. */
let untrackedOwnFields: readonly string[] | null = null;

/**
 * 기록 안 하는 동작 — 동기 구간 전체(안쪽 액션 포함)를 기록 안 하는 origin 문맥으로 돌린다.
 * ownFields를 주면 그 동작이 쓰는 칸만 문서에 쓴다.
 */
function untracked<A extends unknown[], R>(
  fn: (...args: A) => R,
  ownFields?: readonly string[],
): (...args: A) => R {
  return (...args: A): R =>
    withWriteOrigin(UNTRACKED_ORIGIN, () => {
      if (!ownFields) return fn(...args);
      const prev = untrackedOwnFields;
      untrackedOwnFields = ownFields;
      try {
        return fn(...args);
      } finally {
        untrackedOwnFields = prev;
      }
    });
}

/** 열린 편집 묶음 — 카드 id와 소유자 토큰. */
let editGroup: { cardId: string; token: UndoGroupToken } | null = null;
let syncingEdit = false;

function editTarget(s: WorkspaceState): string | null {
  const id = s.expandedCardId ?? s.editingId;
  return id && s.cards.some((c) => c.id === id) ? id : null;
}

/** 기록 안 하는 origin 문맥이 바꾼 상태로 여닫는 묶음은 사용자 단계를 끊지 않는다(quiet). */
function editGroupOpts(): { quiet: boolean } {
  return { quiet: currentWriteOrigin() === UNTRACKED_ORIGIN };
}

/** 편집 묶음을 닫는다. 편집기의 남은 본문을 먼저 내보내고(묶음 안 쓰기), 그 뒤 닫는다. */
function closeEditGroup(): void {
  const g = editGroup;
  if (!g) return;
  editGroup = null;
  const wasSyncing = syncingEdit;
  syncingEdit = true;
  try {
    // flush가 내보내는 글은 언제나 사용자가 친 글이다. 브리지처럼 기록 안 하는 문맥이
    // 묶음을 닫아도 그 글은 기록에 든다(코드 리뷰 웨이브 3 수정 리포트의 열린 질문).
    withWriteOrigin(LOCAL_ORIGIN, runEditFlush);
  } finally {
    syncingEdit = wasSyncing;
  }
  endUndoGroup(g.token, editGroupOpts());
}

/** 편집 묶음을 지금 상태에 맞춘다 — 대상이 바뀌면 앞 묶음을 닫고 새 묶음을 연다. */
function syncEditGroup(): void {
  if (actionDepth > 0 || syncingEdit) return;
  syncingEdit = true;
  try {
    // flush 쓰기가 상태를 또 바꿀 수 있어 몇 번 다시 본다.
    for (let i = 0; i < 4; i++) {
      const want = editTarget(useWorkspace.getState());
      if ((editGroup?.cardId ?? null) === want) break;
      closeEditGroup();
      if (want) editGroup = { cardId: want, token: beginUndoGroup(editGroupOpts()) };
    }
  } finally {
    syncingEdit = false;
  }
}

/** 보드 기록을 새로 만들면 옛 묶음 토큰은 무효다 — 지금 상태로 다시 연다. */
function reopenEditGroup(): void {
  editGroup = null;
  syncEditGroup();
}

/* ─────────── finder-folders N8: 카드를 다른 캔버스로 ─────────── */

/**
 * 다른 캔버스로 옮긴 단계 meta. 출발 문서의 지우기는 기록 장치가 되돌리고, 도착 문서 쪽은
 * 단계가 적용된 직후(applyUndoStep) 이 meta로 맞춘다 — 되돌리면 도착에서 지우고, 다시 실행하면
 * 도착에 다시 쓴다. 기록 장치가 반대편 단계로 meta를 옮겨 싣는다(undo.ts stack-item-added).
 */
type CanvasMoveStep = {
  toBoardId: string;
  /** 도착 캔버스에 놓은 메모 — 새 좌표·판 소속. */
  notes: SharedNote[];
  /** 함께 간 연결선. */
  connections: Connection[];
};
const CANVAS_MOVE_META = "moss-canvas-move";

function readCanvasMoveStep(item: UndoStackItem): CanvasMoveStep | null {
  return (item.meta.get(CANVAS_MOVE_META) as CanvasMoveStep | undefined) ?? null;
}

/**
 * 다른 캔버스로 떠난 연결선 id. 다시 실행이 출발 문서에서 지운 선은 연결선 미러 반영이 미러 행을
 * 지우려 한다 — 그 선은 도착 캔버스에 살아 있으므로 미러 행을 남긴다(미러에는 보드 칸이 없다).
 */
const connectionsMovedAway = new Set<string>();

/**
 * 도착 캔버스의 보이는 영역 가운데(world 좌표). 그 캔버스를 이번에 본 적 있으면 기억한 화면,
 * 처음이면 열 때 카드에 맞추므로(fitToCards) 그 캔버스 메모들의 가운데, 빈 캔버스면 처음 화면이다.
 */
function canvasDropCenter(targetBoardId: string, targetDoc: Y.Doc): { x: number; y: number } {
  const st = useWorkspace.getState();
  const { sx, sy } = viewportCenterScreenPoint();
  const saved = st.desktopMode ? { x: 0, y: 0, scale: 1 } : st.viewportByBoard[targetBoardId];
  if (saved) return { x: (sx - saved.x) / saved.scale, y: (sy - saved.y) / saved.scale };
  const others = readNotes(targetDoc);
  if (others.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of others) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + (n.width ?? 0));
      maxY = Math.max(maxY, n.y + (n.height ?? 0));
    }
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }
  return { x: sx, y: sy };
}

/** 이미 연 도착 문서에 쓴다. 비활성이면 탭 사이로 방송하고 짧은 TTL 뒤 닫는다. */
function writeCanvasMoveTarget(boardId: string, doc: Y.Doc, write: (doc: Y.Doc) => void): void {
  if (isActiveBoard(boardId)) {
    write(doc);
    return;
  }
  broadcastDocWrite(docKeyForBoard(boardId), doc, () => write(doc));
  scheduleInactiveClose(boardId);
}

/**
 * 단계가 적용된 직후 도착 캔버스를 맞춘다. 되돌리기: 도착 문서에서 그 메모와 선을 지운다(출발
 * 문서에 다시 나타난 메모의 미러는 관찰자가 출발 보드로 쓴다). 다시 실행: 출발 문서에서 지우기
 * 직전 값(pre)에 도착 좌표를 얹어 도착 문서와 미러에 다시 쓴다.
 */
function applyCanvasMoveStep(
  step: CanvasMoveStep,
  direction: UndoDirection,
  pre: PreTransaction | null,
): void {
  if (direction === "undo") {
    void writeToBoardDoc(step.toBoardId, (doc) => {
      transactLocal(doc, () => {
        for (const n of step.notes) notesMap(doc).delete(n.id);
        for (const c of step.connections) connectionsMap(doc).delete(c.id);
      }, UNTRACKED_ORIGIN);
    }).catch(() => {
      /* 도착 문서를 못 열었다 — 출발 쪽은 이미 되살아났다 */
    });
    return;
  }
  for (const c of step.connections) connectionsMovedAway.add(c.id);
  const notes: SharedNote[] = step.notes.map((n) => {
    const latest = pre?.notes?.get(n.id);
    return latest
      ? { ...latest, boardId: step.toBoardId, x: n.x, y: n.y, frameId: n.frameId }
      : n;
  });
  const conns = step.connections.map((c) => pre?.connections.get(c.id) ?? c);
  for (const n of notes) setSharedSnapshot(n.id, n);
  void (async () => {
    try {
      await writeToBoardDoc(step.toBoardId, (doc) => {
        for (const n of notes) putNoteDoc(doc, n, UNTRACKED_ORIGIN);
        for (const c of conns) putConnectionDoc(doc, c, UNTRACKED_ORIGIN);
      });
      const storage = useStorage.getState();
      await Promise.all(
        notes.map((n) =>
          storage.saveNote({ id: n.id, boardId: step.toBoardId, x: n.x, y: n.y, frameId: n.frameId }),
        ),
      );
      if (conns.length > 0) await trackConnectionMirrorWrite(getDB().connections.bulkPut(conns).then(() => undefined));
      notifyNoteChanges();
    } catch {
      /* 도착 문서를 못 열었다 */
    }
  })();
}

/* ─────────── cmd-z-undo n5: 되돌리기와 휴지통·미러 ───────────
 *
 * 메모는 보드, 휴지통, 기록 보관 가운데 한 곳에만 있다(스펙 「상태 모델」). 관찰자는 이 탭의
 * 되돌리기·다시 실행이 바꾼 메모를 모으기만 하고, 단계가 적용된 직후(stack-item-popped)
 * applyUndoStep이 단계 meta로 휴지통을 맞춘다. 되돌리기는 반대로, 다시 실행은 그대로다.
 */
/**
 * 웨이브 4 리뷰(W4-2·W4-3): 트랜잭션 직전 보드 문서 값. 휴지통 행은 지우기 직전 문서 값으로
 * 만든다 — 미러는 0.3초 늦고 단계 meta는 그 단계 때의 옛 값이다. 지워진 Y.Map은 관찰자에서
 * 더 읽을 수 없어 트랜잭션이 시작될 때 읽어 둔다. 연결선은 다른 기기·되돌리기 트랜잭션마다,
 * 메모는 이 탭의 되돌리기·다시 실행 트랜잭션에서만 읽는다(메모 5000장에 약 11ms).
 */
type PreTransaction = {
  connections: Map<string, Connection>;
  notes: Map<string, SharedNote> | null;
};
const preTransaction = new WeakMap<Y.Transaction, PreTransaction>();

type UndoTouched = {
  doc: Y.Doc;
  /** 사라진 메모 id → 그 카드의 기기 로컬 lastVisitedAt. */
  vanished: Map<string, number | undefined>;
  changed: Set<string>;
  pre: PreTransaction | null;
};
let undoTouched: UndoTouched | null = null;

function undoTouchedFor(doc: Y.Doc, transaction: Y.Transaction): UndoTouched {
  if (!undoTouched || undoTouched.doc !== doc) {
    undoTouched = { doc, vanished: new Map(), changed: new Set(), pre: null };
  }
  undoTouched.pre = preTransaction.get(transaction) ?? undoTouched.pre;
  return undoTouched;
}

/** 트랜잭션 직전 문서에 있었고 지금 문서에 없는 연결선. touching을 주면 그 메모에 닿은 것만. */
function vanishedConnections(
  doc: Y.Doc,
  pre: PreTransaction | null | undefined,
  touching?: string,
): Connection[] {
  if (!pre) return [];
  const out: Connection[] = [];
  for (const c of pre.connections.values()) {
    if (touching !== undefined && c.sourceNoteId !== touching && c.targetNoteId !== touching) continue;
    if (!readConnection(doc, c.id)) out.push(c);
  }
  return out;
}

/** 보드 문서에서 ids 메모에 닿은 연결선. 스토어는 양 끝이 지금 카드인 선만 들고 있어 문서를 훑는다. */
function docConnectionsTouching(doc: Y.Doc, ids: ReadonlySet<string>): Connection[] {
  return readConnections(doc).filter((c) => ids.has(c.sourceNoteId) || ids.has(c.targetNoteId));
}

/** 단계 meta에 적을 메모 내용 — 문서 값에 기기 로컬 lastVisitedAt을 합친다. */
function trashStepNote(doc: Y.Doc, id: string, card: Card | undefined): Note | null {
  const shared = readNote(doc, id);
  if (!shared) return null;
  return { ...shared, lastVisitedAt: card?.lastVisitedAt ?? Date.now() } as Note;
}

/**
 * 스토어 연결선을 문서에 맞춘다. 양 끝 카드가 늦게 반영돼 건너뛴 선을 더하고, 끝 카드가
 * 사라진 선을 뺀다. 문서 쓰기 전인 스토어 선(connectCards의 await 앞)은 그대로 둔다.
 */
function syncConnectionsFromDoc(doc: Y.Doc): void {
  const state = useWorkspace.getState();
  const ids = new Set(state.cards.map((c) => c.id));
  const both = (c: Connection) => ids.has(c.sourceNoteId) && ids.has(c.targetNoteId);
  const byId = new Map(state.connections.filter(both).map((c) => [c.id, c] as const));
  for (const c of readConnections(doc)) {
    if (c.status === "active" && both(c) && !byId.has(c.id)) byId.set(c.id, c);
  }
  const next = [...byId.values()];
  if (next.length === state.connections.length && next.every((c, i) => c === state.connections[i])) {
    return;
  }
  const selected = state.selectedConnectionId;
  useWorkspace.setState({
    connections: next,
    selectedConnectionId: selected && next.some((c) => c.id === selected) ? selected : null,
  });
}

/**
 * 단계가 적용된 직후 — 바뀐 카드의 기준값·수정 시각을 맞추고, 사라진 메모를 단계 meta대로
 * 휴지통에 넣거나 기록 보관한다. 다시 나타난 메모의 휴지통 빼기는 관찰자가 한다.
 */
function applyUndoStep(item: Parameters<typeof readTrashStep>[0], direction: UndoDirection): void {
  const touched = undoTouched;
  undoTouched = null;
  const doc = getActiveBoardDoc()?.doc;
  if (!doc) return;
  // finder-folders N8: 다른 캔버스로 옮긴 단계 — 떠난 메모는 기록 보관이 아니고 도착 캔버스에 있다.
  const canvasMove = readCanvasMoveStep(item);
  const leftIds = new Set(canvasMove && direction === "redo" ? canvasMove.notes.map((n) => n.id) : []);
  const leftConnIds = new Set(
    canvasMove && direction === "redo" ? canvasMove.connections.map((c) => c.id) : [],
  );
  if (canvasMove) {
    applyCanvasMoveStep(canvasMove, direction, touched && touched.doc === doc ? touched.pre : null);
  }
  if (touched && touched.doc === doc) {
    const now = Date.now();
    const boardId = useWorkspace.getState().currentBoardId;
    for (const id of touched.changed) {
      if (!readNote(doc, id)) continue;
      // D3 A: 되돌린 카드의 수정 시각은 지금이다. 기록하지 않는 쓰기라 단계를 늘리지 않는다.
      updateNoteField(doc, id, "updatedAt", now, UNTRACKED_ORIGIN);
      // 실패 모드 17: 문서 쓰기 기준값을 문서 값으로 맞춘다. 안 맞추면 되돌린 뒤 원래 값을 다시
      // 골라도 기준값과 같아 쓰기가 빠진다. 문서에서 읽어 만든 카드라 문서 값과 같다.
      const card = useWorkspace.getState().cards.find((c) => c.id === id);
      if (card) {
        setSharedSnapshot(id, { ...toSharedNote(initialNoteFromCard(card, boardId)), updatedAt: now });
      }
    }
    const entries = readTrashStep(item);
    const put: Note[] = [];
    const archive: string[] = [];
    for (const [id, lastVisitedAt] of touched.vanished) {
      if (leftIds.has(id)) continue;
      const entry = entries.find((e) => e.note.id === id);
      if (!entry || trashActionFor(entry, direction) !== "put") {
        archive.push(id);
        continue;
      }
      // W4-3: 휴지통 행은 적용 직전 문서 값이다. 단계 meta의 내용은 문서 값이 없을 때만 쓴다 —
      // 되돌린 뒤 브리지나 다른 기기가 고친 글을 잃지 않고, 살릴 때 남의 글을 덮지 않는다.
      const shared = touched.pre?.notes?.get(id);
      put.push(
        shared
          ? ({ ...shared, lastVisitedAt: lastVisitedAt ?? entry.note.lastVisitedAt } as Note)
          : entry.note,
      );
    }
    // W4-2: 이 적용이 문서에서 지운 연결선 전부를 판정한다. 살리기가 2단계로 갈려 카드 단계를
    // 먼저 되돌렸어도, 다음 적용이 지운 선은 끝 메모가 휴지통에 있어 연결선 휴지통에 들어간다.
    const connections = vanishedConnections(doc, touched.pre).filter((c) => !leftConnIds.has(c.id));
    if (put.length > 0 || archive.length > 0 || connections.length > 0) {
      void enqueueTrashJob(async () => {
        await applyUndoTrash(doc, { put, archive, connections });
        notifyNoteChanges();
        void useWorkspace.getState().refreshTrashCount();
      });
    }
  }
  syncConnectionsFromDoc(doc);
}

/** 포스트잇·사진 획을 쓰며 생긴 보드 단계. 이 획은 마카 기록이 따로 맡는다. */
const inkSteps = new WeakSet<UndoStackItem>();
let writingInk = false;

registerUndoStepHooks({
  onApplied: applyUndoStep,
  // 펜을 쓰는 기기는 도구를 든 채 손가락으로 카드를 옮긴다. 든 동안의 ⌘Z가 그것도 되돌리게 마카 기록에 차례를 적는다.
  onAdded: (step) => {
    if (writingInk) inkSteps.add(step);
    else if (useWorkspace.getState().heldTool && isPenDevice()) {
      useWorkspace.getState().recordMarkerEdit({ kind: "board", step });
    }
  },
  // 건너뛴 단계는 휴지통 동작을 적용하지 않는다. n6: 그 단계가 쥔 파일은 놓아 파일 규칙으로 청소한다.
  onSkipped: (items) => {
    const refs = items.flatMap(readFileStep);
    dropTrashStep(items);
    sweepFiles(refs);
  },
  // n6: 깊이 상한, 다시 실행 버림, 보드를 떠날 때(clear 뒤 destroy)·로그아웃의 clear. 빠진 단계가
  // 쥔 파일을 파일 규칙으로 청소한다. 부를 때 그 단계들은 이미 기록에 없다.
  onDropped: (items) => sweepFiles(items.flatMap(readFileStep)),
});

/**
 * cmd-z-undo n6: 로그아웃하면 지금 보드 기록이 통째로 사라진다(D4 A). 보드를 떠날 때와 같은
 * 순서로 비우고 청소한 뒤 destroy하고, 보드에 남은 사용자를 위해 빈 기록을 새로 만든다.
 */
function resetBoardHistory(): void {
  if (getBoardUndoKey() === null) return;
  closeEditGroup();
  endUndoGroup(penGroupToken);
  penGroupToken = null;
  disposeActiveBoardUndo();
  openBoardHistory(useWorkspace.getState().currentBoardId);
}

/** 테스트용 — 되돌리기·원격 반영이 넣은 휴지통 쓰기가 모두 끝나면 풀린다. */
export function __trashIdleForTest(): Promise<void> {
  return trashIdle();
}


function bindActiveDocReflection(doc: Y.Doc, storageBoardId: string | null): void {
  unbindDocReflection?.();
  unbindDocReflection = null;

  const reflect = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction): void => {
    if (!isRemoteTransaction(transaction)) return;
    if (!isActiveBoard(storageBoardId)) return;
    // cmd-z-undo n5: 이 탭의 되돌리기·다시 실행은 휴지통을 만지지 않는다. 휴지통은 단계 meta가
    // 맞춘다(applyUndoStep). 여기서는 바뀐 메모만 모은다.
    const ownUndo = isBoardUndoManager(transaction.origin);
    // 웨이브 4 리뷰(W4-4): 같은 기기 다른 탭의 변경 — 휴지통은 그 탭이 맞춘다.
    const otherTab = isChannelOrigin(transaction.origin);
    const changed = new Set<string>();
    for (const ev of events) {
      if (ev.path.length >= 1) {
        changed.add(String(ev.path[0]));
      } else {
        for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) {
          changed.add(key);
        }
      }
    }
    if (changed.size === 0) return;
    const state = useWorkspace.getState();
    const nextCards = [...state.cards];
    let dirty = false;
    let cardSetChanged = false;
    const appeared: string[] = [];
    for (const id of changed) {
      const shared = readNote(doc, id);
      const idx = nextCards.findIndex((c) => c.id === id);
      if (!shared) {
        if (idx !== -1) {
          const lastVisitedAt = nextCards[idx].lastVisitedAt;
          nextCards.splice(idx, 1);
          dirty = true;
          cardSetChanged = true;
          forgetSharedSnapshot(id);
          if (ownUndo) {
            // 되돌리기·다시 실행이 지운 메모 — 예약 미러 쓰기를 취소한다. 남겨 두면 0.3초 뒤
            // 미러 행이 되살아난다. 휴지통에 넣을지는 단계 meta가 정한다.
            cancelPersist(id);
            undoTouchedFor(doc, transaction).vanished.set(id, lastVisitedAt);
          } else if (otherTab) {
            // 웨이브 4 리뷰(W4-4): 같은 기기 다른 탭의 삭제. 휴지통·기록 보관·보드 이전의 미러는
            // 그 탭이 맞춘다 — 이 탭의 0.3초 안 글도 문서에 있어 그 탭이 쓰는 행에 남는다.
            // 이 탭은 예약 미러 쓰기만 버린다. 이 탭의 쓰기가 이미 돌고 있었으면 끝난 뒤 그 미러 행을
            // 치운다 — 늦은 put이 생성을 되돌린 메모의 미러 행을 되살리지 않게(1바퀴 W4-4, A2).
            // 돌고 있던 쓰기가 없으면 미러 행은 안 만진다. 3바퀴(R3-1): 이 보드 문서에서 사라진 메모가
            // 다른 보드로 옮겼거나 바로 살린 메모일 수 있다 — 지우면 살아 있는 메모가 검색·표 보기·
            // 파일 규칙에서 빠진다. 늦은 쓰기가 휴지통 넣기 뒤에 끝나는 경우는 saveNote의 "휴지통이
            // 이긴다"가 막는다(2바퀴 W4-7). 예약 쓰기가 기록 보관 뒤·삭제 방송 앞에 끝나는 경우는
            // 알려진 위험이다(2바퀴 R2-3).
            // 휴지통 배지는 그 탭의 휴지통 쓰기 뒤를 노려 다시 읽는다(탭 사이 휴지통 알림은 없다).
            const writing = isPersistInFlight(id);
            cancelPersist(id);
            void enqueueTrashJob(async () => {
              if (writing) await archiveMirror(doc, id);
              notifyNoteChanges();
              void useWorkspace.getState().refreshTrashCount();
            });
          } else {
            // 원격 삭제는 휴지통으로만 옮긴다. removeNote는 purge까지 해서
            // 삭제한 기기가 만든 휴지통 행을 지워 버린다(n3 리뷰 P0).
            // n5: 예약 미러 쓰기를 먼저 내보낸다 — 0.3초 안에 쓴 글도 휴지통에 남는다.
            // 웨이브 4 리뷰(W4-1): 같은 삭제가 문서에서 함께 지운 연결선은 미러에 아직 없어도
            // 지우기 직전 문서 값으로 판정한다(trashNote는 미러에 있는 선만 옮긴다).
            const removed = vanishedConnections(doc, preTransaction.get(transaction), id);
            void enqueueTrashJob(async () => {
              await flushCard(id);
              if (readNote(doc, id)) return; // 그새 문서에 다시 나타났다
              await useStorage.getState().trashNote(id);
              await parkVanishedConnections(doc, removed);
              notifyNoteChanges();
              void useWorkspace.getState().refreshTrashCount();
            });
          }
        }
        continue;
      }
      // finder-folders N9: 옛 파일함 카드는 캔버스에 싣지 않는다.
      if (isLegacyBoardNote(shared)) continue;
      // 기기 로컬 필드(lastVisitedAt)는 문서에 없다 — 기존 카드 값으로 합친다.
      const lastVisitedAt =
        idx !== -1 ? (nextCards[idx].lastVisitedAt ?? Date.now()) : Date.now();
      const card = decodeNoteToCard({ ...shared, lastVisitedAt });
      if (idx !== -1) nextCards[idx] = card;
      else {
        nextCards.push(card);
        appeared.push(id);
        cardSetChanged = true;
      }
      dirty = true;
      if (ownUndo) undoTouchedFor(doc, transaction).changed.add(id);
      // 6(d): 원격 반영의 Dexie 파생 쓰기는 디바운스로 합친다 — 키 입력 1자마다
      // 전행 get+put 하던 비용을 제거. 문서는 원격이 이미 원본이라 쓰지 않는다.
      // FEAT-memo-table-view: 표는 미러를 읽으므로 미러 쓰기가 끝난 뒤에 알린다.
      schedulePersist(card.id, async () => {
        await persistCardDexie(card, storageBoardId);
        notifyNoteChanges();
      }, storageBoardId);
    }
    if (dirty) {
      // W7: 빈 벽으로 열려 최초 fit이 소진됐는데 원격에서 처음 카드가 들어왔다 — 이 벽의 판정을
      // 풀어 Canvas가 한 번 fit하게 한다(카드가 화면 밖이면 빈 벽처럼 보인다). 로컬 첫 생성은
      // 이 경로가 아니라(원격 반영만 온다) 카드가 튀지 않는다.
      const firstRemoteCards = state.cards.length === 0 && nextCards.length > 0;
      useWorkspace.setState({
        cards: nextCards,
        ...(firstRemoteCards && storageBoardId
          ? {
              viewSettledBoardIds: state.viewSettledBoardIds.filter((b) => b !== storageBoardId),
            }
          : {}),
      });
    }
    if (appeared.length > 0) {
      // n5: 보드에 다시 나타난 메모는 휴지통에 없다(되돌리기·다시 실행·원격 모두). 미러 행을
      // 바로 써서 휴지통 살리기의 반대편 미러 확인이 0.3초를 기다리지 않게 한다.
      // W4-4: 다른 탭이 되살린 메모의 휴지통 빼기는 그 탭이 한다.
      // 2바퀴(W4-7): 휴지통이 이긴다 — 휴지통 행을 먼저 빼고 미러를 쓴다. 휴지통 행이 있는 동안
      // 돈 예약 쓰기는 건너뛰었으니 지금 카드 값으로 다시 쓴다.
      void enqueueTrashJob(async () => {
        if (!otherTab) await untrashOnBoard(doc, appeared);
        if (isActiveBoard(storageBoardId)) await writeMirrorNow(appeared, storageBoardId);
        notifyNoteChanges();
        void useWorkspace.getState().refreshTrashCount();
      });
    }
    // n5(실패 모드 18): 연결선 반영이 카드 반영보다 먼저 돌았으면 양 끝 카드가 없어 건너뛰었다.
    if (cardSetChanged) syncConnectionsFromDoc(doc);
  };

  notesMap(doc).observeDeep(reflect);

  const reflectMeta = (_e: Y.YMapEvent<unknown>, transaction: Y.Transaction): void => {
    if (!isRemoteTransaction(transaction)) return;
    if (!isActiveBoard(storageBoardId)) return;
    // 시스템 보드는 이제 boards 목록에 있지만, meta 반영으로 이름을 덮지 않는다.
    if (!storageBoardId || storageBoardId === SYSTEM_BOARD_ID) return;
    const board = readBoard(doc);
    void (async () => {
      const storage = useStorage.getState();
      if (!storage.initialized) return;
      // 벽 재질은 문서에 값이 있을 때만 미러한다 — 값 없는 문서가 로컬 값을 지우지 않게.
      await storage.saveBoard({
        id: storageBoardId,
        name: board.name,
        ...(typeof board.wallMaterial === "string" ? { wallMaterial: board.wallMaterial } : {}),
      });
      const boards = await storage.loadBoards();
      useWorkspace.setState({ boards });
    })();
  };
  metaMap(doc).observe(reflectMeta);

  // 6(c): 변경된 연결선 id만 읽고 삭제도 반영한다. 6(d): Dexie 미러 쓰기는 디바운스.
  const pendingConnIds = new Set<string>();
  let connTimer: ReturnType<typeof setTimeout> | null = null;
  const flushConnections = () => {
    connTimer = null;
    const ids = [...pendingConnIds];
    pendingConnIds.clear();
    if (ids.length === 0) return;
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    // W4-5: 휴지통으로 옮기는 쪽이 이 쓰기가 끝나길 기다린다 — 늦은 put이 옮긴 선을 되살리지 않게.
    void trackConnectionMirrorWrite((async () => {
      const db = getDB();
      // n23 P2-13: id마다 한 건씩 쓰지 않고 bulk로 합친다.
      const puts: Connection[] = [];
      const deletes: string[] = [];
      for (const id of ids) {
        const conn = readConnection(doc, id);
        // 원격에서 사라진 연결선은 미러에서도 지운다 — 남으면 새로고침 후 부활한다.
        if (conn) {
          connectionsMovedAway.delete(id);
          puts.push(conn);
        }
        // finder-folders N8: 다른 캔버스로 떠난 선은 그 캔버스에 살아 있다 — 미러 행을 남긴다.
        else if (connectionsMovedAway.delete(id)) continue;
        else deletes.push(id);
      }
      // 2바퀴(W4-6): 휴지통이 이긴다 — 연결선 휴지통에 있는 선은 미러에 쓰지 않는다. 다른 탭이
      // 휴지통에 옮긴 뒤 닿은 이 탭의 늦은 쓰기가 선을 미러에 되살리지 않게 한다. 다시 나타난
      // 선은 untrashConnections가 휴지통 행을 빼며 미러에 쓴다.
      try {
        await db.transaction("rw", [db.connections, db.trashConnections], async () => {
          const parked = new Set(
            (await db.trashConnections.bulkGet(puts.map((c) => c.id))).flatMap((c) => (c ? [c.id] : [])),
          );
          const live = puts.filter((c) => !parked.has(c.id));
          if (live.length > 0) await db.connections.bulkPut(live);
          if (deletes.length > 0) await db.connections.bulkDelete(deletes);
        });
      } catch {
        /* DB가 닫히는 중(테스트 teardown·새로고침 경계) — 보드를 떠날 때 내보낸 쓰기도 여기로 온다. */
      }
    })());
  };

  const reflectConnections = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction): void => {
    if (!isRemoteTransaction(transaction)) return;
    if (!isActiveBoard(storageBoardId)) return;
    // W4-2: 이 탭의 되돌리기·다시 실행이 지운 연결선은 applyUndoStep이 적용 직전 값으로 판정한다.
    if (isBoardUndoManager(transaction.origin)) undoTouchedFor(doc, transaction);
    const otherTab = isChannelOrigin(transaction.origin);
    const changed = new Set<string>();
    const reappeared: string[] = [];
    for (const ev of events) {
      if (ev.path.length >= 1) changed.add(String(ev.path[0]));
      else {
        for (const [key, change] of (ev as Y.YMapEvent<unknown>).changes.keys) {
          changed.add(key);
          if (change.action !== "delete") reappeared.push(key);
        }
      }
    }
    if (changed.size === 0) return;
    // n5: 문서에 다시 나타난 연결선의 휴지통 행을 뺀다 — 되돌리기·다시 실행과 원격이 같은 규칙.
    // W4-4: 다른 탭이 되살린 선의 휴지통 빼기는 그 탭이 한다.
    if (reappeared.length > 0 && !otherTab) {
      void enqueueTrashJob(() => untrashConnections(doc, reappeared));
    }
    for (const id of changed) pendingConnIds.add(id);
    if (connTimer === null) connTimer = setTimeout(flushConnections, CONNECTION_MIRROR_DEBOUNCE_MS);
    // FEAT-connectors: 화면의 연결선도 바로 맞춘다. 양 끝이 현재 카드인 active 선만 그린다.
    const state = useWorkspace.getState();
    const cardIds = new Set(state.cards.map((c) => c.id));
    const next = state.connections.filter((c) => !changed.has(c.id));
    for (const id of changed) {
      const conn = readConnection(doc, id);
      if (
        conn &&
        conn.status === "active" &&
        cardIds.has(conn.sourceNoteId) &&
        cardIds.has(conn.targetNoteId)
      ) {
        next.push(conn);
      }
    }
    const selected = state.selectedConnectionId;
    useWorkspace.setState({
      connections: next,
      selectedConnectionId: selected && next.some((c) => c.id === selected) ? selected : null,
    });
  };
  connectionsMap(doc).observeDeep(reflectConnections);

  // wall-marker n1: 다른 사람·다른 탭이 그은/옮긴/지운 벽 획을 화면과 미러에 반영한다.
  // 바뀐 획 id만 읽는다 — 문서에서 사라진 획은 화면에서도 지운다(지운 쪽이 이긴다).
  const docBoardId = storageBoardId ?? SYSTEM_BOARD_ID;
  const reflectStrokes = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ): void => {
    if (!isRemoteTransaction(transaction)) return;
    if (!isActiveBoard(storageBoardId)) return;
    const changed = new Set<string>();
    for (const ev of events) {
      if (ev.path.length >= 1) changed.add(String(ev.path[0]));
      else for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) changed.add(key);
    }
    if (changed.size === 0) return;
    const put: WallStroke[] = [];
    const remove: string[] = [];
    for (const id of changed) {
      const stroke = readStroke(doc, id);
      // 보드는 이 문서의 것이다 — 원격이 적어 보낸 boardId를 믿지 않는다.
      if (stroke) put.push({ ...stroke, boardId: docBoardId });
      else remove.push(id);
    }
    const byId = new Map(put.map((x) => [x.id, x]));
    const gone = new Set(remove);
    const current = useWorkspace.getState().wallStrokes;
    const next: WallStroke[] = [];
    const seen = new Set<string>();
    for (const x of current) {
      if (gone.has(x.id)) continue;
      next.push(byId.get(x.id) ?? x);
      seen.add(x.id);
    }
    for (const x of put) if (!seen.has(x.id)) next.push(x);
    next.sort(compareStrokeOrder);
    useWorkspace.setState({ wallStrokes: next });
  };
  strokesMap(doc).observeDeep(reflectStrokes);

  // W4-2·W4-3: 다른 기기·되돌리기 트랜잭션 직전 문서 값을 읽어 둔다(PreTransaction).
  // 다른 탭 변경은 휴지통을 안 만져 읽지 않는다.
  const capturePre = (transaction: Y.Transaction): void => {
    if (!isRemoteTransaction(transaction) || isChannelOrigin(transaction.origin)) return;
    if (!isActiveBoard(storageBoardId)) return;
    const ownUndo = isBoardUndoManager(transaction.origin);
    preTransaction.set(transaction, {
      connections: new Map(readConnections(doc).map((c) => [c.id, c] as const)),
      notes: ownUndo ? new Map(readNotes(doc).map((n) => [n.id, n] as const)) : null,
    });
  };
  doc.on("beforeTransaction", capturePre);

  unbindDocReflection = () => {
    strokesMap(doc).unobserveDeep(reflectStrokes);
    doc.off("beforeTransaction", capturePre);
    notesMap(doc).unobserveDeep(reflect);
    metaMap(doc).unobserve(reflectMeta);
    connectionsMap(doc).unobserveDeep(reflectConnections);
    if (connTimer !== null) {
      clearTimeout(connTimer);
      connTimer = null;
    }
    // 2바퀴(W4-6): 남은 연결선 미러 쓰기를 버리지 않고 내보낸다. 버리면 다른 탭이 지운 선의 미러
    // 행이 남는다. 문서는 지금 읽는다(flushConnections가 첫 await 전에 읽는다).
    flushConnections();
  };
}

/** 보드 메타를 그 보드 문서에 쓴다. Dexie boards에서 최신 값을 읽어 채운다. */
async function writeBoardToDoc(id: string): Promise<void> {
  const storage = useStorage.getState();
  if (!storage.initialized) return;
  const board = (await storage.loadBoards()).find((b) => b.id === id);
  if (!board) return;
  // n23: writeThrough 단일 경로 — 활성은 직접, 비활성은 열고 방송하고 TTL 후 닫는다.
  await writeToBoardDoc(id, (doc) => putBoardDoc(doc, board));
}

/**
 * 카드를 보드 사이에서 옮긴다 — 원본 문서에서 지우고 대상 문서에 만든다.
 *
 * 6(a): 대상 문서 내용을 Dexie 미러가 아니라 원본 Y.Doc에서 읽는다(미러 지연·실패에
 * 유실되지 않게). 대상 문서 변경은 그 문서 키로 탭 간 방송한다 — 대상 보드를 보고
 * 있는 다른 탭이 새로고침 없이 본다. 잠깐 연 비활성 문서는 쓰고 닫는다(6(h)).
 */
async function moveCardBetweenDocs(
  cardId: string,
  fromBoardId: string | null,
  toBoardId: string | null,
): Promise<void> {
  const fromHandle = getOrOpenBoardDoc(fromBoardId);
  // n23 재심사 2R-3: 소스 문서 로드가 실패하면 캐시에서 버리고 그대로 실패시킨다.
  // 남겨 두면 재시도가 rejected 핸들을 받아 영영 열지 못한다.
  try {
    await fromHandle.whenLoaded;
  } catch (err) {
    discardBoardDocByKey(docKeyForBoard(fromBoardId));
    throw err;
  }
  const shared = readNote(fromHandle.doc, cardId);
  const fromIsActive = isActiveBoard(fromBoardId);

  // n23 P1-8: 대상 문서를 먼저 열고 로드까지 성공해야 원본에서 지운다. 순서를
  // 뒤집으면 대상 열기가 실패했을 때 원본에서만 사라져 메모가 영구 유실된다.
  const toHandle = getOrOpenBoardDoc(toBoardId);
  try {
    await toHandle.whenLoaded;
  } catch (err) {
    discardBoardDocByKey(docKeyForBoard(toBoardId));
    throw err;
  }

  const toIsActive = isActiveBoard(toBoardId);
  // 원본 문서에 없으면(이전 안 된 옛 행) Dexie 미러로 폴백한다.
  const source = shared ?? ((await getDB().notes.get(cardId)) as Note | undefined);

  // cmd-z-undo n4: 보드 사이 옮기기는 기록 안 하는 origin(await 뒤 쓰기라 인자로 넘긴다).
  if (fromIsActive) {
    withActiveDoc(fromBoardId, (doc) => deleteNoteDoc(doc, cardId, UNTRACKED_ORIGIN));
  } else {
    broadcastDocWrite(docKeyForBoard(fromBoardId), fromHandle.doc, () =>
      deleteNoteDoc(fromHandle.doc, cardId, UNTRACKED_ORIGIN),
    );
  }
  forgetSharedSnapshot(cardId);

  if (source) {
    const moved: Note = {
      ...source,
      boardId: toBoardId,
      frameId: undefined, // 다른 캔버스로 나가면 판 소속은 풀린다.
      updatedAt: Date.now(),
      lastVisitedAt: Date.now(),
    };
    if (toIsActive) {
      withActiveDoc(toBoardId, (doc) => putNoteDoc(doc, moved, UNTRACKED_ORIGIN));
    } else {
      broadcastDocWrite(docKeyForBoard(toBoardId), toHandle.doc, () =>
        putNoteDoc(toHandle.doc, moved, UNTRACKED_ORIGIN),
      );
    }
    setSharedSnapshot(cardId, toSharedNote(moved));
  }

  if (!fromIsActive) closeBoardDoc(fromBoardId);
  if (!toIsActive) closeBoardDoc(toBoardId);
}

/**
 * FEAT-sticky-redesign 2단계 리뷰 P1: frameId를 바꾸는 다중 행 경로
 * (resolveMembership·deleteFrame의 멤버 해제)가 이 함수로 DB에 쓴다.
 * 행별 순차 `await db.notes.update`(리뷰에서 지적된 성능 이슈) 대신 Promise.all로
 * 병렬 실행한다. 이미 진행 중인 "rw" db.notes 트랜잭션 안에서 불리면(예: deleteFrame이
 * 프레임 행 삭제와 같은 트랜잭션으로 묶을 때) Dexie가 그 트랜잭션을 그대로 재사용한다
 * (같은 테이블의 부분집합 트랜잭션 전파) — 아니면 새로 연다.
 */
async function setFrameMembership(
  updates: { id: string; frameId: string | undefined; stickerOn?: string }[],
): Promise<void> {
  if (updates.length === 0) return;
  const storage = useStorage.getState();
  if (!storage.initialized) return;
  const db = getDB();
  await db.transaction("rw", db.notes, async () => {
    await Promise.all(
      // spec 220: stickerOn 키가 있을 때만 쓴다(값 undefined = 떼어 냄).
      updates.map((u) =>
        db.notes.update(u.id, "stickerOn" in u ? { frameId: u.frameId, stickerOn: u.stickerOn } : { frameId: u.frameId }),
      ),
    );
  });
}

/** 보드 전환 페이드 시간 — spec §3 AC-4. */
export const BOARD_FADE_MS = 200;

type WsSet = (
  partial:
    | Partial<WorkspaceState>
    | ((s: WorkspaceState) => Partial<WorkspaceState>),
) => void;
type WsGet = () => WorkspaceState;

/**
 * remote-mcp n1 (T2): 로그인한 사용자가 새 보드를 만들기 전에 서버 저장 상한을 확인한다.
 * 상한에 닿으면 안내를 띄우고 false — 호출자는 보드를 만들지 않는다.
 * 로그인하지 않은 경로는 서버를 부르지 않는다.
 */
async function serverStoreAllowsNewBoard(): Promise<boolean> {
  if (!useAuth.getState().session) return true;
  try {
    return await (await import("./membership")).canCreateBoard();
  } catch {
    return true;
  }
}

/** remote-mcp n1 (T1): 방금 만든 보드를 서버에 저장한다. 실패해도 로컬 보드는 그대로다. */
function storeNewBoardOnServer(): void {
  if (!useAuth.getState().session) return;
  void import("./membership")
    .then((m) => m.registerLocalBoards())
    .catch(() => {
      /* 오프라인 — 다음 syncMyBoards가 다시 시도한다 */
    });
}

/** 지울 보드들의 문서 내용을 읽는다. 편집 중인 글과 앞서 건 휴지통 쓰기를 먼저 끝낸다. */
async function readDoomedBoards(ids: readonly string[]): Promise<Map<string, BoardContents>> {
  if (ids.includes(useWorkspace.getState().currentBoardId)) runEditFlush();
  await trashIdle();
  const out = new Map<string, BoardContents>();
  for (const id of ids) {
    const contents = await readBoardContents(id);
    out.set(id, contents ?? { notes: [], connections: [] });
  }
  return out;
}

/** 보드 하나를 지운다 — 메모는 휴지통으로 가고, 보고 있던 보드면 시스템 보드로 돌아간다. */
async function removeBoardRows(id: string): Promise<RemovedBoardRows> {
  const storage = useStorage.getState();
  const doomed = await getDB().boards.get(id);
  if (doomed) (await markServerDeletes([doomed], false))();
  const contents = (await readDoomedBoards([id])).get(id);
  const rows = (await storage.removeBoard(id, contents)) ?? noRows();
  notifyNoteChanges();
  const ws = useWorkspace.getState();
  void ws.refreshTrashCount();
  useWorkspace.setState({ boards: await storage.loadBoards() });
  // 보드를 떠나면 기록이 놓은 파일을 청소한다. 되돌리기 스냅샷이 서기 전까지 판 배경을 쥐어 둔다.
  const holding = rows.notes.map((n) => n.attachmentRef);
  filesInFlight.add(holding);
  try {
    if (ws.currentBoardId === id) await ws.navigateToBoard(SYSTEM_BOARD_ID);
    else if (ws.lastNonSystemBoardId === id) useWorkspace.setState({ lastNonSystemBoardId: null });
  } finally {
    void trashIdle().then(() => filesInFlight.delete(holding));
  }
  return rows;
}

/**
 * 지운 보드들을 되돌린다. 그사이 다른 보드로 되살렸거나 영구 삭제한 메모는 보드 문서에서도 뺀다 —
 * 안 빼면 같은 메모가 두 보드에 보이거나 버린 메모가 돌아온다.
 */
async function restoreBoardRows(
  boards: readonly Board[],
  rows: RemovedBoardRows,
  folders?: readonly Folder[],
): Promise<void> {
  const missing = new Set(await useStorage.getState().restoreRemovedBoards(boards, rows, folders));
  for (const board of missing.size > 0 ? boards : []) {
    const notes = rows.notes.filter((n) => n.boardId === board.id && missing.has(n.id));
    if (notes.length === 0) continue;
    await writeToBoardDoc(board.id, (doc) => {
      transactLocal(doc, () => {
        for (const c of docConnectionsTouching(doc, missing)) connectionsMap(doc).delete(c.id);
        for (const n of notes) notesMap(doc).delete(n.id);
      }, UNTRACKED_ORIGIN);
    });
  }
  notifyNoteChanges();
  void useWorkspace.getState().refreshTrashCount();
}

/**
 * undo 만료·포기로 삭제가 확정된 보드들. 소유자로 서버에 둔 보드면 서버 행도 지운다.
 * 되살릴 수 있는 동안에는 부르지 않는다 — undo로 되살려도 서버 사본이 먼저 사라진다.
 */
function unshareFinalizedBoards(boards: Board[]): void {
  if (boards.length === 0) return;
  void import("./membership")
    .then((m) => m.unshareRemovedBoards(boards))
    .catch(() => {
      /* 오프라인 — 다음 syncMyBoards가 다시 시도한다 */
    });
}

/**
 * remote-mcp D9: 소유자로 서버에 저장된 최상위 보드를 지우기 전에, 다른 멤버가 있으면
 * "멤버 N명의 보드에서도 사라집니다"를 묻는다. false면 호출자는 지우지 않는다.
 */
async function confirmBoardDeletion(boards: Board[]): Promise<boolean> {
  if (boards.length === 0 || !useAuth.getState().session) return true;
  return (await import("./membership")).confirmBoardDeletion(boards);
}

/** 실행 취소로 되살아난 보드의 "이 기기에서 지운 보드" 표시를 뺀다 — 서버 사본을 지우지 않는다. */
async function cancelServerDeletes(boards: Board[]): Promise<void> {
  try {
    await (await import("./membership")).clearServerDeletes(boards.map((b) => b.id));
  } catch {
    /* 표시가 남아도 로컬에 있는 보드는 syncMyBoards가 건드리지 않는다 */
  }
}

/**
 * remote-mcp n1: 보드 행을 지우기 직전에 "이 기기에서 이 계정이 지운 보드"로 남겨 syncMyBoards가
 * 서버 목록만 보고 되살리지 않게 한다. hold면 돌려준 함수를 부를 때까지 실행 취소 기간으로 본다 —
 * 실행 취소 상태를 세우기 전에 sync가 끼어도 서버 사본을 지우지 않는다.
 */
async function markServerDeletes(boards: Board[], hold: boolean): Promise<() => void> {
  if (boards.length === 0 || !useAuth.getState().session) return () => {};
  try {
    return await (await import("./membership")).markServerDeletes(boards, hold);
  } catch (err) {
    // 표시를 못 남겨도 지우기는 막지 않는다.
    console.warn("[moss] 지운 보드 표시 실패", boards.map((b) => b.id), err);
    return () => {};
  }
}

/**
 * n3 D8: URL이 보드 전환의 원본이다. 스토어 액션은 setCurrentBoard를 직접 부르지 않고
 * 이 sink로 "이 보드로 가라"만 요청한다. 라우터가 있는 브라우저에서는 WorkspaceShell이
 * `router.push('/b/'+id)`를 등록하고, 라우터가 없는 테스트 환경은 sink가 없어
 * setCurrentBoard로 폴백한다 — URL 없는 유닛 테스트에서도 전환 의미를 유지한다.
 */
type BoardNavigator = (boardId: string) => void;
let boardNavigator: BoardNavigator | null = null;

export function setBoardNavigator(fn: BoardNavigator | null): void {
  boardNavigator = fn;
}

/** 테스트 격리 — 등록된 라우터 sink를 지운다. */
export function __resetBoardNavigatorForTest(): void {
  boardNavigator = null;
  requestedBoardId = null;
}

/* ─────────── wall-marker n1: 벽 획 영속 ───────────
 *
 * 원본은 보드 Y.Doc의 `strokes` 맵 하나다(획 하나 = 한 항목). 화면(`wallStrokes`)은 문서에 쓴
 * 뒤에만 바뀐다 — 문서가 안 써졌는데 화면만 바뀌어 "보이는데 저장 안 된" 획이 생기지 않게.
 * (예전에는 Dexie `strokes` 미러를 따로 두었으나 두 저장소를 맞추는 틈에서 결함이 나 걷어 냈다.)
 */

/** 활성 문서의 벽 획. 활성 보드가 아니면 비어 있다. */
function loadBoardStrokes(storageBid: string | null): WallStroke[] {
  const doc = getActiveBoardDoc()?.doc;
  if (!doc || !isActiveBoard(storageBid)) return [];
  // 보드는 이 문서의 것이다 — 문서에 적힌 boardId(원격이 쓴 값)를 믿지 않는다.
  const boardId = storageBid ?? SYSTEM_BOARD_ID;
  return readStrokes(doc).map((x) => (x.boardId === boardId ? x : { ...x, boardId }));
}

/**
 * 소속을 적기 전에 그은 옛 획은 지금 놓인 메모판에 든 것으로 본다(화면만). 처음 옮길 때부터
 * 판을 따라가고, 놓을 때(commitStrokeMoves) 문서에 소속이 적힌다.
 */
function adoptLegacyStrokes(strokes: WallStroke[], cards: Card[]): WallStroke[] {
  const frames = framesIn(cards);
  if (frames.length === 0) return strokes;
  return strokes.map((x) => (x.frameId === undefined ? withStrokeFrame(x, frames) : x));
}

function newStrokeId(): string {
  return `s-${newBoardId()}`;
}

/**
 * 벽 획의 생성 시각. 같은 밀리초에 만든 획도 그린 순서가 남도록 세션 안에서 항상 늘어난다 —
 * 정렬 키(createdAt)가 쌓임 순서이기 때문이다.
 */
let lastStrokeStamp = 0;
function nextStrokeStamp(): number {
  lastStrokeStamp = Math.max(Date.now(), lastStrokeStamp + 1);
  return lastStrokeStamp;
}

/** 벽 획을 지금 쓸 수 있나 — 이 보드의 문서가 활성이고 입력이 막혀 있지 않다. */
function wallWritable(get: WsGet): boolean {
  return !isWallInputBlocked() && isActiveBoard(get().currentBoardId);
}

/** 획 경계 상자의 가운데. 점이 없으면 null. */
function strokeCenter(points: readonly StrokePoint[]): { x: number; y: number } | null {
  if (points.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/** 획의 메모판 소속을 다시 잰다 — 카드 소속과 같은 판정(가운데가 든 판, 겹치면 나중 판). 같으면 그대로 돌려준다. */
function withStrokeFrame(stroke: WallStroke, frames: Card[]): WallStroke {
  const center = strokeCenter(stroke.points);
  const frameId = center ? findOwningFrame(frames, center)?.id : undefined;
  if (frameId === stroke.frameId) return stroke;
  const next: WallStroke = { ...stroke };
  if (frameId) next.frameId = frameId;
  else delete next.frameId;
  return next;
}

const framesIn = (cards: readonly Card[]): Card[] => cards.filter((c) => c.kind === "frame");

/**
 * 끄는 동안 화면에서만 옮긴 벽 획 id. 카드처럼 드래그 중에는 문서를 쓰지 않고(D4),
 * 놓을 때 commitStrokeMoves 가 한 번 쓴다.
 */
const pendingStrokeMoves = new Set<string>();

/** 화면의 벽 획만 dx·dy 옮긴다. 문서는 놓을 때 쓴다. */
function shiftStrokesInView(set: WsSet, get: WsGet, ids: ReadonlySet<string>, dx: number, dy: number): void {
  if (ids.size === 0 || (dx === 0 && dy === 0)) return;
  let any = false;
  const next = get().wallStrokes.map((x) => {
    if (!ids.has(x.id)) return x;
    any = true;
    pendingStrokeMoves.add(x.id);
    return {
      ...x,
      points: x.points.map((p) => ({ x: clampBoardCoord(p.x + dx), y: clampBoardCoord(p.y + dy) })),
    };
  });
  if (any) set({ wallStrokes: next });
}

/**
 * 벽 획 변경의 단일 통로 — 문서 → 화면 순이다. 문서에 실제로 써졌을 때만 화면을 바꾼다:
 * 보드 전환 중이거나 입력이 막혀 있으면 아무것도 바꾸지 않고 false를 돌려준다(반쪽 상태 없음).
 * `update`는 이미 있는 획만 문서에 쓴다(옮기기가 그 사이 지워진 획을 되살리지 않게).
 */
function commitWallStrokes(
  set: WsSet,
  get: WsGet,
  changes: { put?: WallStroke[]; update?: WallStroke[]; remove?: string[] },
): boolean {
  if (isWallInputBlocked()) return false;
  const boardId = get().currentBoardId;
  const written = withActiveDoc(boardId, (doc) => applyStrokeChanges(doc, changes));
  if (!written) return false;
  const replaceById = new Map<string, WallStroke>();
  for (const x of changes.put ?? []) replaceById.set(x.id, x);
  for (const x of changes.update ?? []) replaceById.set(x.id, x);
  const gone = new Set(changes.remove ?? []);
  set((s) => {
    const seen = new Set<string>();
    const next: WallStroke[] = [];
    for (const x of s.wallStrokes) {
      if (gone.has(x.id)) continue;
      next.push(replaceById.get(x.id) ?? x);
      seen.add(x.id);
    }
    // update는 화면에 이미 있는 획만 바꾼다. put은 새 획을 뒤에 쌓는다.
    for (const x of changes.put ?? []) if (!seen.has(x.id)) next.push(x);
    // 조각·복원 획은 원본 createdAt을 이어받아 뒤에 붙인 것이 "오래된" 획일 수 있다 — 쌓임 순서를 지킨다.
    for (let i = 1; i < next.length; i++) {
      if (compareStrokeOrder(next[i - 1], next[i]) > 0) {
        next.sort(compareStrokeOrder);
        break;
      }
    }
    return { wallStrokes: next };
  });
  return true;
}

/**
 * 포스트잇 한 장의 overlay만 바꾸고 디바운스 영속한다. 기록에는 쌓지 않는다 —
 * 호출부(setOverlay·되돌리기)가 기록 여부를 정한다. 카드가 없으면 false.
 */
function writeCardOverlay(set: WsSet, get: WsGet, id: string, overlay: string): boolean {
  let updated: Card | undefined;
  set((s) => ({
    cards: s.cards.map((c) => {
      if (c.id !== id) return c;
      updated = { ...c, overlay };
      return updated;
    }),
  }));
  if (!updated) return false;
  writingInk = true;
  try {
    persistCardDebounced(updated, get().currentBoardId);
  } finally {
    writingInk = false;
  }
  return true;
}

/** 기록 한 항목을 앞(redo)이나 뒤(undo)로 돌리고 반대편에 쌓을 항목을 준다. 이미 사라진 포스트잇·단계 항목은 건너뛴다(null). */
function applyMarkerEntry(
  get: WsGet,
  set: WsSet,
  entry: MarkerHistoryEntry,
  dir: "undo" | "redo",
): MarkerHistoryEntry | null {
  if (entry.kind === "board") {
    const step = applyBoardStep(entry.step, dir, (item) => inkSteps.has(item));
    return step && { kind: "board", step };
  }
  if (entry.kind === "sticky") {
    // 지금 overlay에서 이 동작의 획만 빼거나 되살린다 — 그 사이 남이 그은 획은 그대로 둔다(W6).
    const card = get().cards.find((c) => c.id === entry.noteId);
    if (!card) return null;
    const current = card.overlay ?? "";
    const next =
      dir === "undo" ? undoStickyEdit(current, entry) : redoStickyEdit(current, entry);
    return writeCardOverlay(set, get, entry.noteId, next) ? entry : null;
  }
  const drop = dir === "undo" ? entry.after : entry.before;
  const bring = dir === "undo" ? entry.before : entry.after;
  get().replaceWallStrokes(
    drop.map((x) => x.id),
    bring.map((x) => ({
      id: x.id,
      points: x.points,
      color: x.color,
      width: x.width,
      // 복원된 획은 원래 쌓임 자리로 돌아온다.
      createdAt: x.createdAt,
    })),
  );
  return entry;
}

function applyMarkerHistory(set: WsSet, get: WsGet, dir: "undo" | "redo"): void {
  const source = dir === "undo" ? [...get().markerUndoStack] : [...get().markerRedoStack];
  while (source.length > 0) {
    // 벽 획 항목은 문서에 쓸 수 있을 때만 돌린다 — 보드 전환 중·첫 벽 공유 이동 중에는 항목을 그대로 둔다.
    if (source[source.length - 1].kind === "wall" && !wallWritable(get)) return;
    const entry = applyMarkerEntry(get, set, source.pop()!, dir);
    if (!entry) continue;
    set((s) =>
      dir === "undo"
        ? {
            markerUndoStack: source,
            markerRedoStack: [...s.markerRedoStack, entry].slice(-MARKER_HISTORY_LIMIT),
          }
        : {
            markerRedoStack: source,
            markerUndoStack: [...s.markerUndoStack, entry].slice(-MARKER_HISTORY_LIMIT),
          },
    );
    return;
  }
  // 되돌릴 수 있는 항목이 하나도 없었다 — 사라진 포스트잇 항목만 털어 낸다.
  set(dir === "undo" ? { markerUndoStack: [] } : { markerRedoStack: [] });
}

/**
 * FEAT-connectors: 현재 보드 카드에 닿은 active 연결만 골라 온다. loadConnections는
 * 한쪽 끝만 닿아도 돌려주므로, 보드 밖 카드가 낀 연결은 화면에 못 그린다 —
 * 양 끝이 모두 현재 카드일 때만 남긴다.
 */
async function loadBoardConnections(cardIds: string[]): Promise<Connection[]> {
  const storage = useStorage.getState();
  if (!storage.initialized) return [];
  if (cardIds.length === 0) return [];
  // 원본은 보드 문서다. 양 끝이 현재 보드면 source도 현재 보드라 활성 문서가 그 선을 가진다.
  const doc = getActiveBoardDoc()?.doc;
  return activeConnectionsAmong(doc ? readConnections(doc) : await storage.loadConnections(cardIds), cardIds);
}

/** 양 끝이 모두 cardIds 안에 있는 살아 있는 연결선. */
function activeConnectionsAmong(all: Connection[], cardIds: string[]): Connection[] {
  const ids = new Set(cardIds);
  return all.filter(
    (c) =>
      c.status === "active" &&
      ids.has(c.sourceNoteId) &&
      ids.has(c.targetNoteId),
  );
}

/** 지금 보고 있지 않은 보드에 사진 카드를 놓는다. 그 보드의 ⌘Z 기록은 이미 없어 기록하지 않는다. */
async function putPhotoOnBoard(card: Card, boardId: string): Promise<void> {
  await writeToBoardDoc(boardId, (doc) => {
    const cards = readBoardCards(doc, {});
    const owner = findOwningFrame(framesIn(cards), cardCenter(card));
    if (owner) card.frameId = owner.id;
    card.z = topLayer(cards, card.kind);
    writeCardToDocHandle(doc, card, boardId, UNTRACKED_ORIGIN);
    // 문서를 여는 사이 그 보드로 돌아왔으면 화면에도 놓는다 — 이 탭의 쓰기는 관찰자가 반영하지 않는다.
    if (useWorkspace.getState().currentBoardId === boardId) {
      useWorkspace.setState((s) => ({ cards: [...s.cards, card] }));
    }
  });
  await persistCardDexie(card, boardId);
}

/** 지금 화면에서 카드를 만들 수 있는가. 앱이 열리며 첫 보드를 준비하는 동안만 false다. */
export function canCreateCards(): boolean {
  return !useWorkspace.getState().firstBoardPending;
}

/** 판 이름표 높이(화면 px) — cards/frame/Content.tsx 의 글자 20 + 아래 여백 4. */
const FRAME_LABEL_SCREEN_HEIGHT = 24;

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  cards: [],
  selectedIds: [],
  editingId: null,
  expandedCardId: null,
  expandedCardMode: null,
  connections: [],
  wallStrokes: [],
  selectedWallStrokeIds: [],
  selectedConnectionId: null,
  hoveredCardId: null,
  connectionDraft: null,
  heldTool: null,
  markerWidth: DEFAULT_MARKER_WIDTH,
  lastMarkerColor: DEFAULT_MARKER_COLOR,
  markerUndoStack: [],
  markerRedoStack: [],
  penMode: false,
  penUndoStack: [],
  penRedoStack: [],
  lastPenCardId: null,
  penTool: "pen",
  penWidth: 2,
  canvasHasFitted: false,
  viewport: { x: 0, y: 0, scale: 1 },
  pendingAIGate: null,
  lastToolId: "text",
  boards: [],
  folders: [],
  pendingFolderUndo: null,
  currentBoardId: SYSTEM_BOARD_ID,
  lastNonSystemBoardId: null,
  viewportByBoard: {},
  boardTransitioning: false,
  migrationPending: false,
  firstBoardPending: false,
  bootstrapComplete: false,
  bootstrapFailed: false,
  view: "canvas",
  simpleMode: false,
  desktopMode: false,
  tableReturnBoardId: null,
  viewSettledBoardIds: [],
  templatePickerOpen: false,
  pendingBoardUndo: null,
  deleteDialogBoardId: null,
  pendingRenameBoardId: null,
  dockDrag: null,
  dropTargetCanvasId: null,
  dropTargetTrash: false,
  dropTargetFrameId: null,
  wobbleFrameId: null,
  draggingId: null,
  draggingMulti: false,
  // FEAT-memo-fulltext-search (W4): 검색 상태 초기값 — 비활성.
  memoSearchQuery: "",
  memoSearchMatchIds: [],
  flashCardId: null,
  flashStartedAt: null,
  // FEAT-trash: 휴지통 패널 닫힘·빈 상태.
  trashOpen: false,
  trashCount: 0,

  setDockDrag: (s) => set({ dockDrag: s }),
  setDragging: (id, multi = false) =>
    set({ draggingId: id, draggingMulti: id ? multi : false }),

  setTemplatePickerOpen: (open) => set({ templatePickerOpen: open }),
  openDeleteDialog: (boardId) => set({ deleteDialogBoardId: boardId }),
  requestRenameBoard: async (boardId) => {
    await get().navigateToBoard(boardId);
    set({ pendingRenameBoardId: boardId });
  },
  clearRenameRequest: () => set({ pendingRenameBoardId: null }),

  loadFromStorage: async () => {
    initLiveSync(); // n3: 탭 간 Yjs 업데이트 동기화 구독 시작(멱등)
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    // moss/140: 부모가 사라진 내 폴더·캔버스는 root 로 올린다 — 안 올리면 Finder 어디에도 안 보인다.
    await storage.liftOrphans().catch((err: unknown) => console.warn("[loadFromStorage] liftOrphans", err));
    const boards = await storage.loadBoards();
    set({ folders: await storage.loadFolders() });

    // n23 P1-6: 재로드는 지금 보고 있는 보드를 재활성화한다. 시스템 보드로
    // 되돌리면 currentBoardId와 activeKey가 어긋나 이후 편집이 시스템 문서로 샌다.
    const storageBid = get().currentBoardId;
    let emptied: string[] = [];
    await openBoard(storageBid, (doc, locals) => {
      // 읽는 사이 다른 보드로 옮겼으면 그 전환이 이미 카드를 바꿨다 — 목록만 새로 쓴다.
      if (get().currentBoardId !== storageBid) {
        set({ boards });
        scheduleInactiveClose(storageBid);
      } else emptied = swapBoard(storageBid, doc, locals, { boards });
    });
    await dropEmptyTextboxes(emptied, storageBid);
    void get().refreshTrashCount();
  },

  setCurrentBoard: async (id, opts) => {
    // n23 재심사 2R-1: 이전이 백그라운드면 보드를 바꾸지 않는다. 전환 대상과 이전
    // 완료 뒤 재로드 대상이 어긋나 편집이 유실된다. 오버레이는 이제 표시 전용이라
    // 단축키·함수 호출 모두 이 가드 하나로 막힌다.
    if (get().migrationPending) return;
    requestedBoardId = id;
    // 번호를 먼저 올린다 — 보던 보드로 되돌아온 요청도 진행 중인 전환을 취소한다.
    const seq = ++boardLoadSeq;
    if (get().currentBoardId === id) return;
    lastSwitchSeq = seq;
    let opened = false;
    try {
      // n5 AC-8: 로컬에 없는 보드는 열지 않는다 — 빈 보드 행·문서를 만들지 않는다.
      // URL 판정(RouteBoardSync)이 먼저 막지만, 직접 호출 경로도 여기서 방어한다.
      const storage = useStorage.getState();
      if (!storage.initialized) await storage.init();
      if (id !== SYSTEM_BOARD_ID) {
        const known = (await storage.loadBoards()).some((b) => b.id === id);
        if (!known) return;
      }

      // Keep the source editor live while the destination loads, then flush and close it.
      try {
        await getOrOpenBoardDoc(id).whenLoaded;
      } catch (error) {
        // Keeping a rejected handle cached would make every retry fail.
        discardBoardDocByKey(docKeyForBoard(id));
        throw error;
      }
      if (seq !== boardLoadSeq) return;
      runEditFlush();
      // 1) 편집을 닫고 페이드아웃 시작. 아직 떠나는 보드다 — 여기서 swapBoard까지의 쓰기는 그 보드에 남는다.
      set({ editingId: null, expandedCardId: null, expandedCardMode: null, boardTransitioning: true });

      // 2) 새 보드를 다 읽은 뒤 문서·화면·기록을 한 번에 바꾼다. 문서가 원본, Dexie는 미러.
      let emptied: string[] = [];
      await openBoard(id, (doc, locals) => {
        if (seq !== boardLoadSeq) return;
        opened = true;
        // 보드 메타도 문서가 원본 — 목록의 이 보드 이름과 벽 재질을 문서 값으로 맞춘다.
        const meta = readBoard(doc);
        const boards = get().boards.map((b) =>
          b.id === id
            ? {
                ...b,
                ...(typeof meta.name === "string" ? { name: meta.name } : {}),
                ...(typeof meta.wallMaterial === "string" ? { wallMaterial: meta.wallMaterial } : {}),
              }
            : b,
        );
        // 떠나는 보드의 viewport를 기억하고 새 보드 것을 복원한다(없으면 reset). AC-5: 저장된
        // scale이 한계 밖일 수 있으므로 복원 시점에 범위로 자른다.
        const viewportByBoard = { ...get().viewportByBoard, [get().currentBoardId]: get().viewport };
        const saved = viewportByBoard[id] ?? { x: 0, y: 0, scale: 1 };
        emptied = swapBoard(id, doc, locals, {
          boards,
          viewportByBoard,
          selectedIds: [],
          editingId: null,
          expandedCardId: null,
          expandedCardMode: null,
          markerUndoStack: [],
          markerRedoStack: [],
          currentBoardId: id,
          firstBoardPending: false,
          lastNonSystemBoardId: id === SYSTEM_BOARD_ID ? get().lastNonSystemBoardId : id,
          viewport: get().desktopMode
            ? { x: 0, y: 0, scale: 1 }
            : { ...saved, scale: clamp(saved.scale, MIN_SCALE, MAX_SCALE) },
        });
      });
      if (!opened) return;
      // 표 행 열기·표 복귀처럼 URL을 거치지 않은 전환도 주소를 따라오게 한다.
      // URL에서 온 전환이면 경로가 이미 같아 navigator가 아무것도 안 한다.
      boardNavigator?.(id);
      await dropEmptyTextboxes(emptied, id);

      // 3) lastOpenedAt 업데이트 — `/`(RootBoardRedirect)가 "마지막 연 보드"로 돌아가려면
      // 시스템 보드도 평범한 행인 지금 방문 시각을 남겨야 한다(n1 이후).
      // 표 맥락 점프는 opts로 끈다(FEAT-memo-table-view D1).
      if (opts?.touchLastOpened !== false) {
        await storage.saveBoard({ id, lastOpenedAt: Date.now() });
        const fresh = await storage.loadBoards();
        set({ boards: fresh });
      }
    } finally {
      // 4) 페이드인 — BOARD_FADE_MS 후 transitioning 해제. 못 열고 끝난 마지막 전환은 바로 되돌린다.
      if (opened) setTimeout(() => set({ boardTransitioning: false }), BOARD_FADE_MS);
      else {
        if (seq === lastSwitchSeq) set({ boardTransitioning: false });
        // 읽다 만 문서를 열어 두면 다른 탭의 변경을 못 받은 채 다음에 그대로 쓰인다.
        scheduleInactiveClose(id);
      }
    }
  },

  navigateToBoard: async (id) => {
    // n23: 이전 중에는 이동하지 않는다(setCurrentBoard와 같은 가드). 이전이 끝나면
    // `/b/[boardId]` 동기화가 URL을 보고 다시 연다.
    if (get().migrationPending) return;
    // 같은 보드로 push하면 history를 쌓지 않는다(spec §6). 다른 보드로 가던 중이면 되돌아온 것이다 —
    // navigator가 주소를 되돌리고, 주소가 진행 중인 전환을 취소한다.
    if (get().currentBoardId === id && (requestedBoardId ?? id) === id) return;
    requestedBoardId = id;
    if (boardNavigator) {
      boardNavigator(id);
      return;
    }
    await get().setCurrentBoard(id);
  },

  createBoard: async (name = "", opts) => {
    // n23 재심사 2R-1: 이전 중에는 새 보드를 만들지 않는다. 만들면 setCurrentBoard가
    // 막혀 전환되지 않는 고아 보드가 남는다.
    if (get().migrationPending) return get().currentBoardId;
    if (!(await serverStoreAllowsNewBoard())) return get().currentBoardId;
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const id = newBoardId();
    await storage.saveBoard({ id, name, isSystem: false });
    await writeBoardToDoc(id);
    const boards = await storage.loadBoards();
    set({ boards });
    // finder-folders N6: 폴더 안 새 캔버스 — 옮기기 길을 타야 공유 폴더 멤버에게 열린다.
    if (opts?.folderId) await get().moveBoardToFolder(id, opts.folderId);
    if (opts?.navigate !== false) await get().navigateToBoard(id);
    storeNewBoardOnServer();
    return id;
  },

  createExampleBoard: async (name = "") => {
    const SEED_CARDS: Card[] = [
      { id: "seed-todo", kind: "text", x: 320, y: 140, width: 460, height: 460, content: "- [ ] 첫구매 전환" },
      { id: "seed-preview", kind: "text", x: 320, y: 500, width: 130, height: 130, content: "" },
      { id: "seed-empty", kind: "text", x: 380, y: 620, width: 280, height: 280, content: "" },
    ];
    // n23 재심사 2R-1: 이전 중 새 보드 생성 차단 — createBoard와 같은 가드.
    if (get().migrationPending) return get().currentBoardId;
    if (!(await serverStoreAllowsNewBoard())) return get().currentBoardId;
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();

    const boardId = newBoardId();
    await storage.saveBoard({ id: boardId, name, isSystem: false });
    await writeBoardToDoc(boardId);

    // 예제 메모 3장 — 시스템 보드 시드와 같은 내용을 새 id로 복제한다(AC-5).
    const handle = getOrOpenBoardDoc(boardId);
    await handle.whenLoaded;
    for (const seed of SEED_CARDS) {
      const card: Card = { ...seed, id: nextId() };
      await storage.saveNote({
        id: card.id,
        boardId,
        kind: card.kind,
        x: card.x,
        y: card.y,
        width: card.width,
        content: card.content,
        aiOptOut: false,
        rotation: 0,
      });
      writeCardToDocHandle(handle.doc, card, boardId);
    }
    closeBoardDoc(boardId);

    const boards = await storage.loadBoards();
    set({ boards });
    await get().navigateToBoard(boardId);
    storeNewBoardOnServer();
    return boardId;
  },

  createBoardFromTemplate: async (templateId, name, t, now) => {
    // n23 재심사 2R-1: 이전 중 새 보드 생성 차단(고아 보드·전환 불일치 방지).
    if (get().migrationPending) return get().currentBoardId;
    if (!(await serverStoreAllowsNewBoard())) return get().currentBoardId;
    const template = getTemplate(templateId);
    if (!template) throw new Error(`Unknown templateId: ${templateId}`);
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();

    const boardId = newBoardId();
    const trimmedName = name.trim() || t("templates.picker.defaultBoardName");
    await storage.saveBoard({
      id: boardId,
      name: trimmedName,
      isSystem: false,
      templateId: template.id,
    });

    await writeBoardToDoc(boardId);

    // 초기 카드 일괄 저장 — boardId 부여, AI 임베딩 큐는 skip(placeholder 텍스트).
    // n23: 카드→문서 Note 정의는 writeCardToDocHandle 하나를 재사용한다(정의 이원화 제거).
    const initialCards = template.buildInitialCards(t, now);
    const handle = getOrOpenBoardDoc(boardId);
    await handle.whenLoaded;
    for (const init of initialCards) {
      const card: Card = {
        id: nextId(),
        kind: init.kind,
        x: init.x,
        y: init.y,
        width: init.width,
        content: init.content,
      };
      await storage.saveNote({
        id: card.id,
        boardId,
        kind: init.kind,
        x: init.x,
        y: init.y,
        width: init.width,
        content: init.content,
        aiOptOut: false,
        rotation: 0,
      });
      writeCardToDocHandle(handle.doc, card, boardId);
    }
    // 새 보드는 아직 활성이 아니다 — 쓰기 끝나면 문서를 닫아 둔다(6(h)).
    closeBoardDoc(boardId);

    const boards = await storage.loadBoards();
    set({ boards });
    await get().navigateToBoard(boardId);
    storeNewBoardOnServer();
    return boardId;
  },

  renameBoard: async (id, name) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    // 첫 벽(시스템 보드)도 이름을 바꿀 수 있다. 행이 없어 새로 만들어지더라도
    // 시스템 보드로 남도록 isSystem을 함께 적는다(삭제 가드가 이 플래그를 본다).
    await storage.saveBoard(
      id === SYSTEM_BOARD_ID ? { id, name, isSystem: true } : { id, name },
    );
    await writeBoardToDoc(id);
    const boards = await storage.loadBoards();
    set({ boards });
    // moss/130: 서버에 있는 캔버스면 바뀐 이름을 올린다 — 다른 멤버의 Finder 에도 보인다.
    void import("./membership")
      .then((m) => m.syncRenamedBoard(id))
      .catch(() => {
        /* 다음 syncMyBoards가 다시 올린다 */
      });
  },

  setWallMaterial: async (boardId, id) => {
    if (!isWallMaterialId(id)) return;
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const prev = (await storage.loadBoards()).find((b) => b.id === boardId);
    // 행이 없는 보드에 재질만 든 유령 행을 만들지 않는다. 첫 벽만 행이 없어도 만든다.
    if (!prev && boardId !== SYSTEM_BOARD_ID) return;
    if (wallMaterialFor(prev?.wallMaterial).id === id) return;
    await storage.saveBoard(
      boardId === SYSTEM_BOARD_ID
        ? { id: boardId, wallMaterial: id, isSystem: true }
        : { id: boardId, wallMaterial: id },
    );
    await writeBoardToDoc(boardId);
    const boards = await storage.loadBoards();
    set({ boards });
  },

  removeBoard: async (id) => {
    if (id === SYSTEM_BOARD_ID) {
      throw new Error("시스템 보드는 삭제할 수 없습니다.");
    }
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    await removeBoardRows(id);
  },

  removeBoardWithUndo: async (id) => {
    if (id === SYSTEM_BOARD_ID) {
      throw new Error("시스템 보드는 삭제할 수 없습니다.");
    }
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();

    const board = await getDB().boards.get(id);
    if (!board) return; // 이미 삭제된 보드 — no-op

    // remote-mcp D9: 다른 멤버가 있으면 먼저 묻는다. 거절하면 지우지 않는다.
    if (!(await confirmBoardDeletion([board]))) return;

    // 1) 스냅샷 저장 — 이전 undo가 있었으면 그건 영구 폐기 (스택 1개만 유지).
    //    실행 취소 기간은 행을 지우기 전에 세운다 — 지우는 도중 sync가 끼어도 서버 사본을
    //    지우지 않는다(remote-mcp n1). 지우기가 끝날 때까지는 ready:false라 실행 취소를 받지 않는다.
    set({
      pendingBoardUndo: {
        board,
        affectedNoteIds: [],
        rows: noRows(),
        expiresAt: Date.now() + BOARD_UNDO_MS,
        ready: false,
      },
    });

    // 2) 실제 삭제 — 메모는 이때 휴지통으로 간다. 보고 있던 보드면 시스템으로 복귀까지 처리.
    //    벽 획과 메모판은 보드 문서에 남아 있어 되살리면 다시 보인다.
    let rows: RemovedBoardRows;
    try {
      rows = await removeBoardRows(id);
    } catch (err) {
      if (get().pendingBoardUndo?.board.id === id) set({ pendingBoardUndo: null });
      throw err;
    }
    const expiresAt = Date.now() + BOARD_UNDO_MS;
    const removed = get().pendingBoardUndo;
    if (removed?.board.id === id) {
      set({
        pendingBoardUndo: {
          ...removed,
          affectedNoteIds: rows.notes.map((n) => n.id),
          rows,
          expiresAt,
          ready: true,
        },
      });
    }

    // 3) 5초 자동 폐기
    setTimeout(() => {
      // 만료 시 — 다른 undo로 덮어쓰여 있지 않다면만 비운다. 되돌린 뒤 같은 보드를 다시 지웠을 수도 있다.
      const cur = get().pendingBoardUndo;
      if (cur && cur.expiresAt === expiresAt) {
        get().clearBoardUndo();
      }
    }, BOARD_UNDO_MS);
  },

  undoBoardRemove: async () => {
    const pending = get().pendingBoardUndo;
    if (!pending?.ready) return;
    // 보드 행이 돌아올 때까지 실행 취소 기간을 이어 둔다 — 비우면 그 틈에 낀 sync가 서버 사본을 지운다.
    const undoing = { ...pending, ready: false };
    set({ pendingBoardUndo: undoing });
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    try {
      await restoreBoardRows([pending.board], pending.rows);
      await cancelServerDeletes([pending.board]);
    } finally {
      if (get().pendingBoardUndo === undoing) set({ pendingBoardUndo: null });
    }
    const boards = await storage.loadBoards();
    set({ boards });
  },

  clearBoardUndo: () => {
    const pending = get().pendingBoardUndo;
    if (!pending?.ready) return;
    unshareFinalizedBoards([pending.board]);
    set({ pendingBoardUndo: null });
    // 메모의 사진은 휴지통 행이 쥔다. 휴지통에 가지 않는 판 배경만 치운다.
    sweepFiles(pending.rows.notes.map((n) => n.attachmentRef));
  },

  toggleSystemBoard: async () => {
    const current = get().currentBoardId;
    if (current === SYSTEM_BOARD_ID) {
      const last = get().lastNonSystemBoardId;
      if (!last) return;
      await get().navigateToBoard(last);
    } else {
      await get().navigateToBoard(SYSTEM_BOARD_ID);
    }
  },

  setSimpleMode: (on) => set({ simpleMode: on }),
  toggleSimpleMode: () => set((s) => ({ simpleMode: !s.simpleMode })),
  setDesktopMode: (on) =>
    set((s) => ({
      desktopMode: on,
      simpleMode: on ? true : s.simpleMode,
      ...(on ? { viewport: { x: 0, y: 0, scale: 1 } } : {}),
    })),

  setView: (view) => {
    if (view === "table") {
      // 표 진입 시점의 보드를 기억한다(D1). 이미 표면(=행 클릭으로 보드가 바뀐
      // 상태) 덮어쓰지 않는다.
      // spec/simple-mode AC-7: 표는 화면 고정 UI가 인라인이라 간편모드를 풀고 들어간다.
      set((s) =>
        s.view === "table"
          ? { view, simpleMode: false }
          : { view, simpleMode: false, tableReturnBoardId: s.currentBoardId },
      );
      return;
    }
    set({ view });
    // 캔버스 복귀 — 표 행 클릭으로 보드가 바뀌었으면 진입 시점 보드로 되돌린다(D1).
    void get().restoreTableReturn();
  },

  restoreTableReturn: async () => {
    const ret = get().tableReturnBoardId;
    set({ tableReturnBoardId: null });
    if (ret && get().currentBoardId !== ret) {
      // 맥락 점프 복원이므로 lastOpenedAt은 갱신하지 않는다(D1).
      await get().setCurrentBoard(ret, { touchLastOpened: false });
    }
  },

  openCardOnCanvas: async (noteId) => {
    // 표에 없는(다른 보드) 메모도 열 수 있어야 한다 — DB에서 소속 보드를 읽는다.
    const note = await getDB().notes.get(noteId);
    if (!note) return;
    const boardId = note.boardId ?? SYSTEM_BOARD_ID;
    // 의도적 이동 — 표 복귀 대상이 아니다(D1).
    set({ view: "canvas", tableReturnBoardId: null });
    await get().setCurrentBoard(boardId);
    get().panToCard(noteId);
  },

  jumpToCardWithFlash: async (noteId) => {
    // 고르는 사이 지워졌으면 벽을 바꾸지 않는다(휴지통은 별도 테이블이라 notes에 없다).
    const note = await getDB().notes.get(noteId);
    if (!note) return;
    await get().openCardOnCanvas(noteId);
    // 이동 중 다른 벽으로 다시 바뀌었거나 카드가 안 올라왔으면 반짝이지 않는다.
    if (!get().cards.some((c) => c.id === noteId)) return;
    if (flashTimer) clearTimeout(flashTimer);
    const startedAt = Date.now();
    set({ flashCardId: noteId, flashStartedAt: startedAt });
    flashTimer = setTimeout(() => {
      flashTimer = null;
      if (get().flashStartedAt === startedAt) {
        set({ flashCardId: null, flashStartedAt: null });
      }
    }, FLASH_DURATION_MS);
  },

  markViewSettled: (boardId) =>
    set((s) =>
      s.viewSettledBoardIds.includes(boardId)
        ? s
        : { viewSettledBoardIds: [...s.viewSettledBoardIds, boardId] },
    ),

  addCardAt: (toolId, x, y) => {
    const kind = kindForTool(toolId);
    const width = widthForKind(kind);
    const isTextbox = kind === "textbox";
    // FEAT-text-tool §5: textbox는 높이를 저장하지 않는다(항상 내용 높이). 다른 kind는
    // 종이 비율로 기본 높이를 채운다.
    const height = isTextbox
      ? undefined
      : clamp(width / aspectForKind(kind), CARD_MIN_HEIGHT, CARD_MAX_HEIGHT);
    const id = nextId();
    const card: Card = {
      id,
      kind,
      x,
      y,
      width,
      height,
      content: "",
      lastVisitedAt: Date.now(),
      // FEAT-text-tool §6: AI 파이프라인 대상 제외(주석이라서) + 자동 폭 + 기본 크기.
      ...(isTextbox
        ? {
            aiOptOut: true,
            // 고정 폭 칸 — 글을 쳐도 폭은 그대로, 넘치면 높이만 는다.
            autoWidth: false,
            minHeight: TEXTBOX_NEW_HEIGHT,
            textSize: TEXT_DEFAULT_SIZE,
            ...loadTextLook(),
          }
        : {}),
    };
    // 메모판 안에 생성하면 소속(frameId)을 바로 잡는다 — 드래그로 넣은 것과 같은 판정(resolveMembership).
    if (kind !== "frame") {
      const owner = findOwningFrame(
        get().cards.filter((c) => c.kind === "frame"),
        cardCenter(card),
      );
      if (owner) card.frameId = owner.id;
    }
    const isCapture = isCaptureKind(kind);
    const isCaptureTool = (CAPTURE_TOOLS as readonly ToolId[]).includes(toolId);
    card.z = topLayer(get().cards, card.kind);
    awaitFirstContent(id);
    set((s) => ({
      cards: [...s.cards, card],
      selectedIds: [id],
      snapCardId: card.frameId ? id : s.snapCardId,
      // 만들자마자 편집에 들어가면 든 마카·T 배치는 내려놓는다(W8). 편집 없이 만들면 편집 id만 비운다.
      ...(isCapture
        ? enterMode({ enter: "edit", id }, s)
        : { editingId: null }),
      lastToolId: isCaptureTool ? (toolId as CaptureToolId) : s.lastToolId,
    }));
    const boardId = get().currentBoardId;
    void persistCard(card, boardId);
    return id;
  },

  addPhotoAt: (x, y, opts) => {
    const naturalW = opts?.naturalW ?? 0;
    const naturalH = opts?.naturalH ?? 0;
    const size = photoSize(PHOTO_DEFAULT_WIDTH, naturalW > 0 && naturalH > 0 ? naturalW / naturalH : 1);
    const id = nextId();
    const card: Card = {
      id,
      kind: "photo",
      x,
      y,
      ...size,
      content: "",
      attachmentRef: opts?.ref,
      mediaType: opts?.mediaType,
      aiOptOut: false,
      lastVisitedAt: Date.now(),
    };
    // 사진을 저장하는 사이 보드를 바꿨으면 시작한 보드에 놓는다.
    if (opts?.boardId && opts.boardId !== get().currentBoardId) {
      void putPhotoOnBoard(card, opts.boardId).catch((err: unknown) =>
        console.warn("[moss] 떠난 보드에 사진을 놓지 못했다", err),
      );
      return id;
    }
    const owner = findOwningFrame(
      get().cards.filter((c) => c.kind === "frame"),
      cardCenter(card),
    );
    if (owner) card.frameId = owner.id;
    card.z = topLayer(get().cards, card.kind);
    awaitFirstContent(id);
    set((s) => ({
      cards: [...s.cards, card],
      selectedIds: [id],
      snapCardId: card.frameId ? id : s.snapCardId,
      // 사진은 인라인 편집에 들어가지 않는다 — 캡션은 우클릭으로 연다.
      editingId: null,
    }));
    const { result: saved, item } = captureUndoStep(() => persistCard(card, get().currentBoardId));
    void saved;
    // cmd-z-undo n6: 생성 단계가 사진 ref를 쥔다 — 되돌려 기록 보관된 사진을 다시 실행이 되살린다.
    if (item) addFileStep(item, [card.attachmentRef]);
    return id;
  },

  duplicateCards: (source, dx, dy) => {
    const frames = get().cards.filter((c) => c.kind === "frame");
    const now = Date.now();
    const copyIdOf = new Map<string, string>();
    const copies: Card[] = source
      .map((c) => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { frameId: _frameId, stickerOn: _stickerOn, ...rest } = c;
        const copy: Card = { ...rest, id: nextId(), x: c.x + dx, y: c.y + dy, lastVisitedAt: now };
        copyIdOf.set(c.id, copy.id);
        if (copy.kind !== "frame") {
          const owner = findOwningFrame(frames, cardCenter(copy));
          if (owner) copy.frameId = owner.id;
        }
        return copy;
      });
    if (copies.length === 0) return [];
    // 사본은 맨 위에 올리되 서로의 앞뒤는 지킨다.
    for (const frame of [true, false]) {
      const group = copies.filter((c) => (c.kind === "frame") === frame);
      if (group.length === 0) continue;
      const base = topLayer(get().cards, group[0].kind) ?? 0;
      const min = Math.min(...group.map(layerOf));
      for (const c of group) c.z = base + layerOf(c) - min || undefined;
    }
    // spec 220: 붙은 카드도 함께 복제했으면 그 사본에 붙는다. 아니면 놓인 자리 맨 위 카드다.
    const byCopyId = new Map(copies.map((c) => [c.id, c]));
    for (let i = 0; i < source.length; i++) {
      const src = source[i];
      const copy = copies[i];
      if (copy.kind !== "sticker") continue;
      const pairedId = src.stickerOn ? copyIdOf.get(src.stickerOn) : undefined;
      const target = pairedId
        ? byCopyId.get(pairedId)
        : findStickerTarget([...get().cards, ...copies], cardCenter(copy));
      if (!target) continue;
      copy.stickerOn = target.id;
      if (target.frameId) copy.frameId = target.frameId;
      else delete copy.frameId;
    }
    set((s) => ({
      cards: [...s.cards, ...copies],
      selectedIds: copies.map((c) => c.id),
      selectedConnectionId: null,
      editingId: null,
    }));
    const boardId = get().currentBoardId;
    for (const card of copies) {
      const { item } = captureUndoStep(() => persistCard(card, boardId));
      // 사진·판 배경 파일은 원본과 같이 쓴다 — 생성 단계가 ref를 쥐어 다시 실행이 되살린다.
      if (item) addFileStep(item, [card.attachmentRef]);
    }
    return copies.map((c) => c.id);
  },

  addIndexAt: (x, y) => {
    const id = nextId();
    const card: Card = {
      id,
      kind: "text",
      x,
      y,
      width: INDEX_WIDTH,
      height: INDEX_HEIGHT,
      content: INDEX_CONTENT,
      lastVisitedAt: Date.now(),
    };
    const owner = findOwningFrame(
      get().cards.filter((c) => c.kind === "frame"),
      cardCenter(card),
    );
    if (owner) card.frameId = owner.id;
    card.z = topLayer(get().cards, card.kind);
    awaitFirstContent(id);
    set((s) => ({
      cards: [...s.cards, card],
      selectedIds: [id],
      snapCardId: card.frameId ? id : s.snapCardId,
      // 만들자마자 제목을 친다 — 메모(addCardAt)와 같은 편집 진입.
      ...enterMode({ enter: "edit", id }, s),
    }));
    void persistCard(card, get().currentBoardId);
    return id;
  },

  addStickerAt: (cx, cy, content) => {
    const id = nextId();
    const size = STICKER_DEFAULT_SIZE;
    const card: Card = {
      id,
      kind: "sticker",
      x: cx - size / 2,
      y: cy - size / 2,
      width: size,
      height: size,
      content,
      rotation: newStickerTilt() || undefined,
      lastVisitedAt: Date.now(),
    };
    // spec 220: 가운데 아래 맨 위 카드에 붙는다. 붙은 스티커는 그 카드의 메모판을 따른다.
    const target = findStickerTarget(get().cards, cardCenter(card));
    if (target) {
      card.stickerOn = target.id;
      if (target.frameId) card.frameId = target.frameId;
    } else {
      const owner = findOwningFrame(
        get().cards.filter((c) => c.kind === "frame"),
        cardCenter(card),
      );
      if (owner) card.frameId = owner.id;
    }
    card.z = topLayer(get().cards, card.kind);
    set((s) => ({
      cards: [...s.cards, card],
      selectedIds: [id],
      snapCardId: card.frameId && !card.stickerOn ? id : s.snapCardId,
      editingId: null,
    }));
    void persistCard(card, get().currentBoardId);
    return id;
  },

  addStickerAtViewportCenter: (content, viewportSize) => {
    const v = get().viewport;
    const { sx, sy } = viewportCenterScreenPoint(viewportSize);
    return get().addStickerAt((sx - v.x) / v.scale, (sy - v.y) / v.scale, content);
  },

  addIndexAtViewportCenter: (viewportSize) => {
    const v = get().viewport;
    const { sx, sy } = viewportCenterScreenPoint(viewportSize);
    const wx = (sx - v.x) / v.scale - INDEX_WIDTH / 2;
    const wy = (sy - v.y) / v.scale - INDEX_HEIGHT / 2;
    const { x, y } = avoidCenterOverlap(wx, wy, INDEX_WIDTH, INDEX_HEIGHT, get().cards, visibleWorldRect(v, sx, sy));
    return revealNewCard(get().addIndexAt(x, y), viewportSize);
  },

  addCardAtViewportCenter: (toolId, viewportSize) => {
    const v = get().viewport;
    const { sx, sy } = viewportCenterScreenPoint(viewportSize);
    const kind = kindForTool(toolId);
    const cardW = widthForKind(kind);
    const cardH = clamp(cardW / aspectForKind(kind), CARD_MIN_HEIGHT, CARD_MAX_HEIGHT);
    const wx = (sx - v.x) / v.scale - cardW / 2;
    const wy = (sy - v.y) / v.scale - 20;
    const { x, y } = avoidCenterOverlap(wx, wy, cardW, cardH, get().cards, visibleWorldRect(v, sx, sy));
    return revealNewCard(get().addCardAt(toolId, x, y), viewportSize);
  },

  moveCard: (id, x, y) => {
    const prev = get().cards.find((c) => c.id === id);
    if (!prev) return;
    const dx = x - prev.x;
    const dy = y - prev.y;
    // spec 220: 카드에 붙은 스티커도 같은 거리만큼 따라간다.
    const followers = prev.kind === "sticker" ? new Set<string>() : withAttachedStickers(get().cards, [id]);
    followers.delete(id);
    const moved: Card[] = [];
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id === id) {
          const next = { ...c, x, y };
          moved.push(next);
          return next;
        }
        if (followers.has(c.id) && (dx !== 0 || dy !== 0)) {
          const next = { ...c, x: c.x + dx, y: c.y + dy };
          moved.push(next);
          return next;
        }
        return c;
      }),
    }));
    const boardId = get().currentBoardId;
    for (const card of moved) persistCardDebounced(card, boardId, { doc: false });
  },

  moveSelectedBy: (dx, dy) => {
    if (dx === 0 && dy === 0) return;
    let ids = new Set(get().selectedIds);
    if (ids.size === 0) return;
    // 2단계 리뷰 P1: 선택에 판이 있으면 그 판의 비선택 멤버도 같이 옮긴다
    // (§4 "판을 옮기면 속한 메모가 같이 옮겨진다"). 이미 선택돼 `ids`에 있는
    // 멤버는 다시 추가하지 않아 한 번만 옮겨진다(§4 "메모는 한 번만").
    const state = get();
    const selectedFrameIds = state.cards
      .filter((c) => ids.has(c.id) && c.kind === "frame")
      .map((c) => c.id);
    if (selectedFrameIds.length > 0) {
      const frameIdSet = new Set(selectedFrameIds);
      for (const c of state.cards) {
        if (c.frameId !== undefined && frameIdSet.has(c.frameId)) ids.add(c.id);
      }
    }
    // spec 220: 옮기는 카드에 붙은 스티커도 한 번만 함께 옮긴다.
    ids = withAttachedStickers(state.cards, ids);
    const moved: Card[] = [];
    set((s) => ({
      cards: s.cards.map((c) => {
        if (!ids.has(c.id)) return c;
        const next = { ...c, x: c.x + dx, y: c.y + dy };
        moved.push(next);
        return next;
      }),
    }));
    const boardId = get().currentBoardId;
    for (const card of moved) persistCardDebounced(card, boardId);
    // 함께 고른 벽 획과 옮긴 판에 속한 획도 같은 만큼 — 화면만, 문서는 놓을 때(commitStrokeMoves).
    const frameSet = new Set(selectedFrameIds);
    const strokeIds = new Set(state.selectedWallStrokeIds);
    for (const x of state.wallStrokes) if (x.frameId !== undefined && frameSet.has(x.frameId)) strokeIds.add(x.id);
    shiftStrokesInView(set, get, strokeIds, dx, dy);
  },

  /**
   * n3 D4: 드래그가 끝났을 때 좌표를 문서에 한 번 쓴다. 드래그 중(moveCard/
   * moveSelectedBy)에는 문서를 건드리지 않는다 — Awareness가 그 역할(n7).
   * 여러 장이면 한 트랜잭션에 모아 Yjs 업데이트 1건으로 만든다.
   */
  commitMove: (ids) => {
    const boardId = get().currentBoardId;
    withActiveDoc(boardId, (doc) => {
      const requested =
        ids && ids.length > 0
          ? new Set(ids)
          : new Set(get().selectedIds);
      // 판이 옮겨졌으면 속한 멤버도 같이 문서에 쓴다(moveFrame과 동일 이동).
      const frameIds = new Set(
        get()
          .cards.filter((c) => requested.has(c.id) && c.kind === "frame")
          .map((c) => c.id),
      );
      const moved = withAttachedStickers(
        get().cards,
        get()
          .cards.filter(
            (c) => requested.has(c.id) || (c.frameId !== undefined && frameIds.has(c.frameId)),
          )
          .map((c) => c.id),
      );
      // spec 220: 카드에 붙어 따라간 스티커 좌표도 같은 트랜잭션에 쓴다.
      const targets = get().cards.filter((c) => moved.has(c.id));
      if (targets.length === 0) return;
      transactLocal(doc, () => {
        for (const card of targets) {
          updateNoteField(doc, card.id, "x", card.x);
          updateNoteField(doc, card.id, "y", card.y);
        }
      });
      // n23 재심사 2R-2: 좌표를 문서에 쓴 만큼 스냅샷도 갱신한다. 안 하면 다음
      // 카드 영속의 diff가 낡은 스냅샷 기준으로 원격 좌표를 되돌려 쓴다.
      for (const card of targets) {
        setSharedSnapshot(card.id, toSharedNote(initialNoteFromCard(card, boardId)));
      }
    });
    get().commitStrokeMoves();
  },

  commitStrokeMoves: () => {
    const moved = new Set(pendingStrokeMoves);
    pendingStrokeMoves.clear();
    const frames = framesIn(get().cards);
    const now = Date.now();
    const update: WallStroke[] = [];
    for (const x of get().wallStrokes) {
      const owned = withStrokeFrame(x, frames);
      if (owned === x && !moved.has(x.id)) continue;
      update.push({ ...owned, updatedAt: now });
    }
    if (update.length > 0) commitWallStrokes(set, get, { update });
  },

  resizeCard: (id, next) => {
    // clamp는 NaN을 그대로 통과시키므로(Math.min/max 의미상) finite 가드 명시.
    if (!Number.isFinite(next.width) || !Number.isFinite(next.height)) return;
    if (next.x !== undefined && !Number.isFinite(next.x)) return;
    if (next.y !== undefined && !Number.isFinite(next.y)) return;
    let updated: Card | undefined;
    const prevCard = get().cards.find((c) => c.id === id);
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id) return c;
        // spec 210: 스티커는 32~480, 처음 비율 그대로.
        if (c.kind === "sticker") {
          const size = stickerSize(next.width, c.width / (c.height ?? c.width));
          if (!size) return c;
          updated = {
            ...c,
            ...size,
            x: next.x !== undefined ? next.x : c.x,
            y: next.y !== undefined ? next.y : c.y,
          };
          return updated;
        }
        const photo = c.kind === "photo" && next.width > 0 && next.height > 0
          ? photoSize(next.width, next.width / next.height)
          : undefined;
        const w = photo?.width ?? clamp(next.width, CARD_MIN_WIDTH, CARD_MAX_WIDTH);
        const clamped = photo?.height ?? clamp(next.height, CARD_MIN_HEIGHT, CARD_MAX_HEIGHT);
        // 손잡이로 높이를 정하면(fixHeight) 메모·텍스트도 폭과 높이를 따로 갖는다.
        const fix = (next.fixHeight || c.fixedHeight) && (c.kind === "text" || c.kind === "textbox");
        // 종이 메모만 정사각형이다. 링크·할 일 앞면은 폭만 바꾸고 실측 높이를 유지한다.
        const h = fix
          ? clamped
          : c.kind === "text"
            ? (memoFace(c.content).t === "paper" ? w : c.height)
            : clamped;
        updated = {
          ...c,
          ...(fix ? { fixedHeight: true } : {}),
          ...(fix && c.kind === "textbox" ? { autoWidth: false } : {}),
          width: w,
          height: h,
          x: next.x !== undefined ? next.x : c.x,
          y: next.y !== undefined ? next.y : c.y,
        };
        return updated;
      }),
    }));
    if (updated) {
      persistCardDebounced(updated, get().currentBoardId);
      // spec 220: 왼쪽·위 손잡이로 카드 왼쪽 위가 옮겨지면 붙은 스티커도 같은 거리만큼 옮긴다(비율은 맞추지 않는다).
      const before = prevCard;
      if (before && before.kind !== "sticker" && (updated.x !== before.x || updated.y !== before.y)) {
        const dx = updated.x - before.x;
        const dy = updated.y - before.y;
        const followers = withAttachedStickers(get().cards, [id]);
        followers.delete(id);
        if (followers.size > 0) {
          const moved: Card[] = [];
          set((s) => ({
            cards: s.cards.map((c) => {
              if (!followers.has(c.id)) return c;
              const n = { ...c, x: c.x + dx, y: c.y + dy };
              moved.push(n);
              return n;
            }),
          }));
          for (const c of moved) persistCardDebounced(c, get().currentBoardId);
        }
      }
    }
  },

  /* ─────────── FEAT-sticky-redesign: 메모판(frame) ─────────── */

  addFrameAt: (x, y) => {
    const boardId = get().currentBoardId;
    const note = makeFrameNote(boardId, x, y, FRAME_DEFAULT_WIDTH, FRAME_DEFAULT_HEIGHT);
    const card = decodeNoteToCard(note);
    card.z = topLayer(get().cards, card.kind);
    set((s) => ({
      cards: [...s.cards, card],
      selectedIds: [card.id],
      editingId: null,
    }));
    void persistCard(card, boardId);
    return card.id;
  },

  addFrameAtViewportCenter: (viewportSize) => {
    const { sx, sy } = viewportCenterScreenPoint(viewportSize);
    const v = get().viewport;
    const wx = (sx - v.x) / v.scale - FRAME_DEFAULT_WIDTH / 2;
    const wy = (sy - v.y) / v.scale - 20;
    const { x, y } = avoidCenterOverlap(wx, wy, FRAME_DEFAULT_WIDTH, FRAME_DEFAULT_HEIGHT, get().cards, visibleWorldRect(v, sx, sy));
    return revealNewCard(get().addFrameAt(x, y), viewportSize);
  },

  resolveMembership: (cardIds, attachIds = cardIds) => {
    const state = get();
    // spec 220: 스티커의 stickerOn 은 그 스티커를 직접 놓았을 때(attachIds)만 다시 정한다.
    // 메모판을 끌거나 크기를 바꿔 전체를 다시 잴 때 벽 스티커가 저절로 붙지 않게 한다.
    const dropped = new Set(attachIds);
    // cards 배열 순서 = createdAt 오름차순(loadCards 보장 + addFrameAt append) → 나중 판이 뒤.
    const frames = state.cards.filter((c) => c.kind === "frame");
    const requested = new Set(cardIds);
    // spec 220: 옮긴 카드에 붙은 스티커도 다시 잰다 — 카드와 함께 판에 들어가고 빠진다.
    const idSet = withAttachedStickers(state.cards, requested);
    const updates: { id: string; frameId: string | undefined; stickerOn?: string }[] = [];
    const nextFrameOf = new Map<string, string | undefined>();
    // 카드 먼저, 스티커는 붙은 카드의 새 판을 따르므로 뒤에 잰다.
    for (const card of state.cards) {
      if (!idSet.has(card.id) || card.kind === "frame" || card.kind === "sticker") continue;
      const nextFrameId = findOwningFrame(frames, cardCenter(card))?.id;
      nextFrameOf.set(card.id, nextFrameId);
      if (card.frameId !== nextFrameId) {
        updates.push({ id: card.id, frameId: nextFrameId });
      }
    }
    for (const card of state.cards) {
      if (!idSet.has(card.id) || card.kind !== "sticker") continue;
      let stickerOn = card.stickerOn;
      // 스티커를 직접 놓았으면(붙은 카드와 함께 옮긴 게 아니면) 가운데 아래 맨 위 카드에 붙는다.
      if (dropped.has(card.id) && !(stickerOn !== undefined && requested.has(stickerOn))) {
        stickerOn = findStickerTarget(state.cards, cardCenter(card))?.id;
      }
      const target = stickerOn !== undefined ? state.cards.find((c) => c.id === stickerOn) : undefined;
      const nextFrameId = target
        ? (nextFrameOf.has(target.id) ? nextFrameOf.get(target.id) : target.frameId)
        : findOwningFrame(frames, cardCenter(card))?.id;
      if (card.frameId !== nextFrameId || card.stickerOn !== stickerOn) {
        updates.push({ id: card.id, frameId: nextFrameId, stickerOn });
      }
    }
    if (updates.length === 0) return;
    const byId = new Map(updates.map((u) => [u.id, u]));
    set((s) => ({
      cards: s.cards.map((c) => {
        const u = byId.get(c.id);
        if (!u) return c;
        return "stickerOn" in u ? { ...c, frameId: u.frameId, stickerOn: u.stickerOn } : { ...c, frameId: u.frameId };
      }),
    }));
    const boardId = get().currentBoardId;
    const updatedById = new Map(get().cards.map((c) => [c.id, c]));
    withActiveDoc(boardId, (doc) => {
      for (const u of updates) {
        const c = updatedById.get(u.id);
        if (c) writeCardToDocHandle(doc, c, boardId);
      }
    });
    void setFrameMembership(updates);
  },

  moveFrame: (frameId, dx, dy) => {
    if (dx === 0 && dy === 0) return;
    const before = get();
    const frame = before.cards.find(
      (c) => c.id === frameId && c.kind === "frame",
    );
    if (!frame) return;
    const memberIds = withAttachedStickers(
      before.cards,
      before.cards.filter((c) => c.frameId === frameId).map((c) => c.id),
    );
    memberIds.delete(frameId);
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id === frameId || memberIds.has(c.id)) {
          return { ...c, x: c.x + dx, y: c.y + dy };
        }
        return c;
      }),
    }));
    // 판에 그은 벽 획도 같이 — 화면만 옮기고 문서는 놓을 때(commitStrokeMoves) 쓴다.
    shiftStrokesInView(
      set,
      get,
      new Set(before.wallStrokes.filter((x) => x.frameId === frameId).map((x) => x.id)),
      dx,
      dy,
    );
    // 2단계 리뷰 P1: 이동한 각 행(판+멤버)을 자기 card.id 키로 예약한다. 이전엔
    // `frame-move:${frameId}`라는 별도 키를 써서, persistCardDebounced(card.id 키)가
    // 예약한 renameFrame/setContent 등의 "이동 전 좌표 스냅샷" 쓰기와 순서가 섞여
    // 옛 좌표 전체 put이 이동을 덮어쓰는 경쟁이 있었다(리뷰에서 발견). 같은 키를 쓰면
    // schedulePersist의 최신 예약 우선 규칙이 그대로 이 경쟁을 없앤다. 콜백은 예약
    // 시점이 아니라 실행(fire) 시점의 최신 카드 상태를 읽어 저장한다.
    //
    // 재심사 P1: 카드별 독립 쓰기면 탭 종료 시 판·멤버 좌표가 일부만 저장될 수 있다.
    // 모든 키가 같은 그룹 쓰기를 예약한다 — 먼저 fire한 쪽이 판+멤버 최신 상태를 한
    // 트랜잭션으로 쓰고, 나중 fire는 그 쓰기를 함께 기다린다.
    const boardId = get().currentBoardId;
    const groupIds = [frameId, ...memberIds];
    let group: Promise<void> | null = null;
    const writeGroup = async () => {
      const storage = useStorage.getState();
      if (!storage.initialized) return;
      // 트랜잭션 안의 saveNote는 앞 쓰기를 기다리지 않는다. 옛 쓰기가 이동을 덮지 않게 여기서 기다린다.
      await persistSettled(groupIds);
      const cards = get().cards.filter((c) => groupIds.includes(c.id));
      const db = getDB();
      // cmd-z-undo 웨이브 4 리뷰 2바퀴: saveNote가 같은 트랜잭션에서 휴지통을 읽는다(휴지통이 이긴다).
      await db
        .transaction("rw", [db.notes, db.trash], () =>
          // n23 P1-7: 드래그 중(D4)에는 좌표를 문서에 쓰지 않는다 — 좌표는 드롭 때
          // commitMove가 한 번 쓴다. 여기서는 Dexie 미러만 갱신한다.
          Promise.all(cards.map((card) => persistCard(card, boardId, { doc: false }))),
        )
        .catch((err) => console.warn("[moss] 메모판 이동 저장 실패", err));
    };
    const persistGroup = () => (group ??= writeGroup());
    for (const id of groupIds) schedulePersist(id, persistGroup, boardId);
    // n3 D4: 좌표는 드롭 시점(commitMove)에만 문서에 쓴다 — 드래그 중 쓰기 없음.
  },

  resizeFrame: (id, next) => {
    if (!Number.isFinite(next.width) || !Number.isFinite(next.height)) return;
    if (next.x !== undefined && !Number.isFinite(next.x)) return;
    if (next.y !== undefined && !Number.isFinite(next.y)) return;
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "frame") return c;
        const w = clampFrameWidth(next.width);
        let h = Math.max(FRAME_MIN_HEIGHT, next.height);
        let y = next.y !== undefined ? next.y : c.y;
        // FEAT-frame-image-template: 배경이 있으면 폭에 맞춰 높이로 비율을 지킨다.
        // 위쪽 핸들(y가 움직인 경우)은 아래 가장자리를 고정한다.
        const bg = c.attachmentRef ? normalizeFrameBg(readFrameContent(c.content).bg) : undefined;
        if (bg) {
          const fitted = fitFrameHeight(w, bg);
          if (next.y !== undefined && next.y !== c.y) y = next.y + h - fitted;
          h = fitted;
        }
        updated = {
          ...c,
          width: w,
          height: h,
          x: next.x !== undefined ? next.x : c.x,
          y,
        };
        return updated;
      }),
    }));
    if (updated) {
      persistCardDebounced(updated, get().currentBoardId);
    }
  },

  renameFrame: (id, name) => {
    // AC-11: renameFrame이 내용을 통째로 덮어쓰면 스킨·칸이 사라진다 — 원래 설정을
    // 읽어 이름만 갈아 끼운다. "새 메모판" 기본값·trim·40자 규약은 frameContent.ts 단일 소스.
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "frame") return c;
        const cfg = readFrameContent(c.content);
        updated = { ...c, content: encodeFrameContent({ ...cfg, name }) };
        return updated;
      }),
    }));
    if (updated) persistCardDebounced(updated, get().currentBoardId);
  },

  setFrameBackground: (id, photo) => {
    let updated: Card | undefined;
    let oldRef: string | undefined;
    let resized = false;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "frame") return c;
        oldRef = c.attachmentRef;
        const cfg = readFrameContent(c.content);
        const bg = normalizeFrameBg({ w: photo.w, h: photo.h });
        const nextCfg: FrameContentJson = { ...cfg, bg };
        const height = bg ? fitFrameHeight(c.width, bg) : c.height;
        resized = height !== c.height;
        updated = {
          ...c,
          attachmentRef: photo.ref,
          mediaType: photo.mediaType,
          height,
          content: encodeFrameContent(nextCfg),
        };
        return updated;
      }),
    }));
    if (!updated) return;
    const next = updated;
    const { item } = captureUndoStep(() => persistCardDebounced(next, get().currentBoardId));
    // cmd-z-undo n6: 옛 파일을 바로 지우지 않는다. 단계가 옛 ref와 새 ref를 쥐고(되돌리기는 옛
    // 사진을, 다시 실행은 새 사진을 되살린다), 단계가 기록에서 빠질 때 파일 규칙으로 청소한다.
    if (oldRef !== photo.ref) holdOrSweepFiles(item, [oldRef, photo.ref], [oldRef]);
    if (resized) {
      get().resolveMembership(
        get()
          .cards.filter((c) => c.kind !== "frame")
          .map((c) => c.id),
        [],
      );
    }
  },

  clearFrameBackground: (id) => {
    let updated: Card | undefined;
    let oldRef: string | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "frame") return c;
        oldRef = c.attachmentRef;
        const cfg = readFrameContent(c.content);
        updated = {
          ...c,
          attachmentRef: undefined,
          mediaType: undefined,
          content: encodeFrameContent({ ...cfg, bg: undefined }),
        };
        return updated;
      }),
    }));
    if (!updated) return;
    const next = updated;
    const { item } = captureUndoStep(() => persistCardDebounced(next, get().currentBoardId));
    // cmd-z-undo n6: 옛 파일은 단계가 쥔다 — 되돌리면 옛 사진이 다시 보인다.
    holdOrSweepFiles(item, [oldRef], [oldRef]);
  },

  deleteFrame: (id) => {
    const card = get().cards.find((c) => c.id === id);
    if (!card || card.kind !== "frame") return;
    const memberIds = get()
      .cards.filter((c) => c.frameId === id)
      .map((c) => c.id);
    set((s) => ({
      cards: s.cards
        .filter((c) => c.id !== id)
        .map((c) => (c.frameId === id ? { ...c, frameId: undefined } : c)),
      selectedIds: s.selectedIds.filter((x) => x !== id),
      editingId: s.editingId === id ? null : s.editingId,
      expandedCardId: s.expandedCardId === id ? null : s.expandedCardId,
    }));
    cancelPersist(id);
    const boardId = get().currentBoardId;
    const afterDelete = new Map(get().cards.map((c) => [c.id, c]));
    // 판에 그은 벽 획은 제자리에 남고 소속만 풀린다(카드와 같다).
    const releasedStrokes = get()
      .wallStrokes.filter((x) => x.frameId === id)
      .map((x): WallStroke => ({ ...x, frameId: undefined }));
    if (releasedStrokes.length > 0) {
      const byId = new Map(releasedStrokes.map((x) => [x.id, x]));
      set((s) => ({ wallStrokes: s.wallStrokes.map((x) => byId.get(x.id) ?? x) }));
    }
    let item: UndoStackItem | null = null;
    withActiveDoc(boardId, (doc) => {
      // cmd-z-undo n6: 멤버 frameId 해제와 판 삭제를 한 트랜잭션으로 — 1단계이고 cmd+z 1번에
      // 판과 멤버 소속이 함께 돌아온다. origin은 바깥 동작을 따른다.
      item = captureUndoStep(() =>
        transactLocal(doc, () => {
          for (const mid of memberIds) {
            const member = afterDelete.get(mid);
            if (member) writeCardToDocHandle(doc, member, boardId);
          }
          if (releasedStrokes.length > 0) applyStrokeChanges(doc, { update: releasedStrokes });
          deleteNoteDoc(doc, id);
        }),
      ).item;
    });
    // cmd-z-undo n6: 배경 파일을 바로 지우지 않는다. 판 삭제 단계가 쥐고, 단계가 기록에서 빠질 때
    // 파일 규칙으로 청소한다. 기록에 안 들었으면 미러 행을 지운 뒤 청소한다(아래).
    const held = item as UndoStackItem | null;
    if (held) addFileStep(held, [card.attachmentRef]);
    // n23 재심사 2R-2: 삭제한 판의 스냅샷을 버린다(누수 방지).
    forgetSharedSnapshot(id);
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    const db = getDB();
    // deleteFrame과 멤버 frameId 해제를 한 트랜잭션으로 — setFrameMembership이 여는
    // "rw" db.notes 트랜잭션은 이미 진행 중인 이 트랜잭션(같은 테이블 부분집합)을
    // Dexie가 재사용해 그대로 원자적이다.
    // cmd-z-undo 웨이브 4 리뷰(W4-5): 판의 이미 시작된 미러 쓰기가 끝난 뒤 지운다 — 늦은 put이 행을 되살린다.
    const mirrored = persistSettled([id]).then(() =>
      db.transaction("rw", db.notes, async () => {
        await setFrameMembership(
          memberIds.map((mid) => ({ id: mid, frameId: undefined })),
        );
        await db.notes.delete(id);
      }),
    );
    if (!held && card.attachmentRef) {
      const ref = card.attachmentRef;
      void mirrored.then(
        () => sweepFiles([ref]),
        () => undefined,
      );
    } else {
      void mirrored;
    }
  },

  setContent: (id, content) => {
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.content === content) return c;
        updated = { ...c, content };
        return updated;
      }),
    }));
    const boardId = get().currentBoardId;
    // n3 급소: 본문은 Y.Doc에 곧바로 쓴다(persistCardDebounced가 문서 반영을 포함).
    if (updated) {
      persistCardDebounced(updated, boardId);
    }
  },

  setTitle: (id, title) => {
    const normalized = normalizeTitleTyping(title);
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || (c.title ?? "") === normalized) return c;
        updated = { ...c, title: normalized || undefined };
        return updated;
      }),
    }));
    if (updated) {
      persistCardDebounced(updated, get().currentBoardId);
    }
  },

  commitTitle: (id) => {
    const card = get().cards.find((c) => c.id === id);
    if (!card) return;
    const normalized = normalizeTitle(card.title ?? "");
    // 타이핑 값이 이미 확정형이면 대기 중인 디바운스 영속이 그대로 처리한다.
    if ((card.title ?? "") === normalized) return;
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || (c.title ?? "") === normalized) return c;
        updated = { ...c, title: normalized || undefined };
        return updated;
      }),
    }));
    if (updated) {
      // 대기 중인 타이핑 영속(잘리지 않은 값)을 버리고 확정 값을 즉시 내보낸다(§4).
      cancelPersist(id);
      void persistCard(updated, get().currentBoardId);
    }
  },

  alignSelected: (edge) => {
    const state = get();
    const ids = new Set(state.selectedIds);
    const picked = state.cards.filter((c) => ids.has(c.id));
    if (picked.length < 2) return;
    const aligned = new Map<string, Card>();
    for (const c of alignCards(picked, edge)) aligned.set(c.id, c);
    // 옮겨진 판의 고르지 않은 멤버는 판과 같은 만큼 따라간다.
    const frameDelta = new Map<string, { dx: number; dy: number }>();
    // spec 220: 옮겨진 카드에 붙은(고르지 않은) 스티커도 같은 만큼 따라간다.
    const holderDelta = new Map<string, { dx: number; dy: number }>();
    for (const c of picked) {
      const next = aligned.get(c.id)!;
      if (next === c) continue;
      const d = { dx: next.x - c.x, dy: next.y - c.y };
      if (c.kind === "frame") frameDelta.set(c.id, d);
      else holderDelta.set(c.id, d);
    }
    // 판을 따라 옮겨진 고르지 않은 멤버 카드의 스티커도 그 판만큼.
    for (const c of state.cards) {
      if (ids.has(c.id) || c.frameId === undefined || holderDelta.has(c.id)) continue;
      const d = frameDelta.get(c.frameId);
      if (d && c.kind !== "sticker") holderDelta.set(c.id, d);
    }
    const moved: Card[] = [];
    set((s) => ({
      cards: s.cards.map((c) => {
        let next = aligned.get(c.id) ?? c;
        const d = ids.has(c.id)
          ? undefined
          : (c.kind === "sticker" && c.stickerOn !== undefined ? holderDelta.get(c.stickerOn) : undefined) ??
            (c.frameId !== undefined ? frameDelta.get(c.frameId) : undefined);
        if (d) next = { ...c, x: c.x + d.dx, y: c.y + d.dy };
        if (next === c) return c;
        moved.push(next);
        return next;
      }),
    }));
    if (moved.length === 0) return;
    const boardId = get().currentBoardId;
    for (const card of moved) persistCardDebounced(card, boardId);
    // 옮겨진 판에 그은 벽 획도 판과 같은 만큼 따라가고, 같은 단계에서 문서에 쓴다.
    for (const [fid, d] of frameDelta) {
      const ids = new Set(get().wallStrokes.filter((x) => x.frameId === fid).map((x) => x.id));
      shiftStrokesInView(set, get, ids, d.dx, d.dy);
    }
    if (frameDelta.size > 0) get().commitStrokeMoves();
    // 고른 메모가 판 안팎으로 옮겨졌을 수 있다 — 같은 단계에서 소속을 다시 잰다.
    const memos = moved.filter((c) => c.kind !== "frame" && ids.has(c.id)).map((c) => c.id);
    if (memos.length > 0) get().resolveMembership(memos);
  },

  setMemoColor: (ids, color) => {
    const want = color ?? undefined;
    const targets = new Set(ids);
    const changed: Card[] = [];
    set((s) => ({
      cards: s.cards.map((c) => {
        if (!targets.has(c.id) || c.kind !== "text" || c.color === want) return c;
        const next: Card = { ...c, color: want };
        if (want === undefined) delete next.color;
        changed.push(next);
        return next;
      }),
    }));
    // ponytail: 카드마다 디바운스 영속 — 여러 장이어도 상태 갱신은 한 번이다. 수백 장이 느리면 일괄 쓰기로.
    const boardId = get().currentBoardId;
    for (const card of changed) persistCardDebounced(card, boardId);
  },

  reorderCards: (ids, to) => {
    const boardId = get().currentBoardId;
    if (!canEditCanvas(boardId)) {
      notifyCanvasViewOnly();
      return;
    }
    const picked = new Set(ids);
    const next = new Map<string, number>();
    for (const frame of [true, false]) {
      const group = get().cards.filter((c) => (c.kind === "frame") === frame);
      const targets = group.filter((c) => picked.has(c.id));
      if (targets.length === 0) continue;
      const ranks = [...new Set(targets.map(layerOf))].sort((a, b) => a - b);
      const layers = group.map(layerOf);
      const base = to === "front" ? Math.max(...layers) + 1 : Math.min(...layers) - ranks.length;
      for (const c of targets) next.set(c.id, base + ranks.indexOf(layerOf(c)));
    }
    if (next.size === 0) return;
    const changed: Card[] = [];
    set((s) => ({
      cards: s.cards.map((c) => {
        const z = next.get(c.id);
        if (z === undefined) return c;
        const moved = { ...c, z };
        changed.push(moved);
        return moved;
      }),
      // 고른 카드는 위로 떠 있어 결과가 안 보인다.
      selectedIds: [],
    }));
    for (const card of changed) persistCardDebounced(card, boardId);
    // 겹친 판의 앞뒤가 바뀌면 소속도 보이는 앞 판을 따른다.
    if (changed.some((c) => c.kind === "frame")) {
      get().resolveMembership(get().cards.filter((c) => c.kind !== "frame").map((c) => c.id), []);
    }
  },

  setMemoTitleStyle: (id, style) => {
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "text") return c;
        const align = style.titleAlign ?? c.titleAlign;
        const size = style.titleSize ?? c.titleSize;
        if (align === c.titleAlign && size === c.titleSize) return c;
        // 한 번 고른 값은 기본값(왼쪽 위·M)이어도 그대로 적는다 — 저장 patch 는 undefined 로 칸을 지우지 못한다.
        updated = {
          ...c,
          ...(align !== undefined ? { titleAlign: align } : {}),
          ...(size !== undefined ? { titleSize: size } : {}),
        };
        return updated;
      }),
    }));
    // 막대 클릭은 드물다 — 새로고침 뒤에도 남게 바로 저장한다(setTextStyle과 같다).
    if (updated) {
      cancelPersist(id);
      void persistCard(updated, get().currentBoardId);
    }
  },

  setCardRotation: (id, deg) => {
    if (!Number.isFinite(deg)) return;
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind === "frame") return c;
        // spec 210: 스티커와 사진은 아무 각도나 된다. 다른 카드는 ±10°.
        const next = c.kind === "sticker" || c.kind === "photo"
          ? normalizeStickerAngle(deg)
          : clamp(Math.round(deg * 100) / 100, -10, 10);
        if ((c.rotation ?? 0) === next) return c;
        updated = { ...c, rotation: next === 0 ? undefined : next };
        return updated;
      }),
    }));
    if (updated) persistCardDebounced(updated, get().currentBoardId);
  },

  /* ─────────── FEAT-text-tool: 평문 텍스트(textbox) ─────────── */

  setTextStyle: (id, style) => {
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "textbox") return c;
        const px = style.textSizePx === undefined ? undefined : clampTextPx(style.textSizePx);
        if (style.textSizePx !== undefined && px === undefined) return c;
        // 단계를 누르면 px도 그 값으로 덮는다 — px 칸에 그 값이 보이고, 지울 필요가 없다.
        const sizePatch = px !== undefined
          ? { textSizePx: px, textSize: nearestTextSize(px) }
          : style.textSize !== undefined
            ? { textSize: style.textSize, textSizePx: TEXT_SIZE_PX[style.textSize] }
            : {};
        updated = {
          ...c,
          ...sizePatch,
          color: style.color ?? c.color,
        };
        return updated;
      }),
    }));
    // AC-5: 새로고침 후에도 유지 — 디바운스가 아니라 즉시 영속(툴바 클릭은 드묾).
    if (updated) {
      cancelPersist(id);
      void persistCard(updated, get().currentBoardId);
    }
  },

  setTextLook: (id, look) => {
    const card = get().cards.find((c) => c.id === id);
    if (!card || card.kind !== "textbox") return;
    const next = { ...textLook(card), ...look };
    saveTextLook(next);
    const updated: Card = { ...card, ...next };
    set((s) => ({ cards: s.cards.map((c) => (c.id === id ? updated : c)) }));
    cancelPersist(id);
    void persistCard(updated, get().currentBoardId);
  },

  setTextWidth: (id, width) => {
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id || c.kind !== "textbox") return c;
        if (width === "auto") {
          updated = { ...c, autoWidth: true };
        } else {
          updated = {
            ...c,
            autoWidth: false,
            width: clamp(width, CARD_MIN_WIDTH, CARD_MAX_WIDTH),
          };
        }
        return updated;
      }),
    }));
    if (updated) persistCardDebounced(updated, get().currentBoardId);
  },

  setTextMeasuredWidth: (id, width) => {
    if (!Number.isFinite(width)) return;
    // 고정 폭 하한(CARD_MIN_WIDTH)과 달리 자동 폭은 작은 라벨을 허용한다(§0).
    const next = Math.max(TEXTBOX_MIN_AUTO_WIDTH, Math.round(width));
    let updated: Card | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        // autoWidth가 아닌 카드는 측정값을 무시한다(고정 폭 우선).
        if (c.id !== id || c.kind !== "textbox" || c.autoWidth === false) return c;
        if (c.width === next) return c;
        updated = { ...c, width: next };
        return updated;
      }),
    }));
    if (updated) persistCardDebounced(updated, get().currentBoardId);
  },

  setFaceHeight: (id, height) => {
    if (!Number.isFinite(height) || height <= 0) return;
    const h = Math.round(height);
    // 잰 높이를 저장한다 — 새로고침 뒤 화면 밖 카드도 연결선·판 판정이 실제 높이를 쓴다.
    const prev = get().cards.find((c) => c.id === id);
    // 손잡이로 정한 높이는 화면이 잰 높이로 덮지 않는다.
    if (!prev || prev.height === h || prev.fixedHeight) return;
    const updated = { ...prev, height: h };
    set((s) => ({ cards: s.cards.map((c) => (c.id === id ? updated : c)) }));
    persistCardDebounced(updated, get().currentBoardId);
    // 만들 땐 정사각 높이로 판 소속을 쟀다 — 실제 높이로 중심이 바뀌었으니 판 밖이던 카드만 다시 잰다.
    if (!get().cards.find((c) => c.id === id)?.frameId) {
      get().resolveMembership([id]);
      if (get().cards.find((c) => c.id === id)?.frameId) set({ snapCardId: id });
    }
  },

  fitPhoto: (id, naturalW, naturalH) => {
    const c = get().cards.find((x) => x.id === id);
    if (c?.kind !== "photo" || !c.height || !(naturalW > 0 && naturalH > 0)) return;
    const ratio = photoRatio(naturalW / naturalH);
    const off = Math.abs(c.width / c.height / ratio - 1);
    // 미리보기는 짧은 변이 1px 안쪽으로 반올림된다 — 원본을 보는 기기와 번갈아 고쳐 쓰지 않게 봐준다.
    if (off * Math.min(naturalW, naturalH) <= 1 || off <= 0.02) return;
    const width = Math.min(c.width, c.height * ratio);
    const height = width / ratio;
    const updated: Card = { ...c, x: c.x + (c.width - width) / 2, y: c.y + (c.height - height) / 2, width, height };
    const strokes = parseStrokes(c.overlay ?? "");
    if (strokes.length > 0) {
      // 획은 폭을 PHOTO_INK_WIDTH 로 본 좌표다. 잘린 사진에서 짚던 곳을 그대로 짚게 옮긴다.
      const drawnW = Math.max(c.width, c.height * ratio);
      const k = c.width / drawnW;
      const left = (PHOTO_INK_WIDTH * (drawnW / c.width - 1)) / 2;
      const top = (PHOTO_INK_WIDTH * (drawnW / ratio - c.height)) / c.width / 2;
      updated.overlay = serializeStrokes(strokes.map((s) => ({
        ...s, points: s.points.map((pt) => ({ ...pt, x: (pt.x + left) * k, y: (pt.y + top) * k })),
      })));
    }
    set((s) => ({ cards: s.cards.map((x) => (x.id === id ? updated : x)) }));
    persistCardDebounced(updated, get().currentBoardId);
  },

  snapCardId: null,
  clearSnapCard: () => set({ snapCardId: null }),

  hardDeleteNote: (id) => {
    // FEAT-text-tool AC-6: 휴지통·되돌리기 우회 삭제. 빈 textbox 전용이라
    // 다른 kind가 이 경로로 들어오면 지우지 않는다(휴지통 경로를 써야 한다).
    const card = get().cards.find((c) => c.id === id);
    if (!card || card.kind !== "textbox") return;
    set((s) => ({
      cards: s.cards.filter((c) => c.id !== id),
      selectedIds: s.selectedIds.filter((x) => x !== id),
      editingId: s.editingId === id ? null : s.editingId,
      expandedCardId: s.expandedCardId === id ? null : s.expandedCardId,
    }));
    cancelPersist(id);
    forgetSharedSnapshot(id);
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    // 원본 문서와 미러에서 연결선·임베딩까지 정리한다. 막 만든 상자는 미러에 없을
    // 수 있어 보드를 넘긴다.
    void storage
      // cmd-z-undo n3: 빈 채로 마친 글상자 지우기는 기록 안 하는 origin.
      .hardDeleteNotes([id], get().currentBoardId, { origin: UNTRACKED_ORIGIN })
      .catch(() => undefined);
  },

  setAttachment: (id, ref, meta) => {
    let updated: Card | undefined;
    let oldRef: string | undefined;
    set((s) => ({
      cards: s.cards.map((c) => {
        if (c.id !== id) return c;
        oldRef = c.attachmentRef;
        updated = {
          ...c,
          attachmentRef: ref,
          mediaType: meta?.mediaType ?? c.mediaType,
          content: meta?.content ?? c.content,
        };
        return updated;
      }),
    }));
    if (updated) {
      const next = updated;
      const { result: saved, item } = captureUndoStep(() => persistCard(next, get().currentBoardId));
      void saved;
      // cmd-z-undo n6: 단계가 옛 ref와 새 ref를 쥔다. 기록에 안 들면 예전처럼 아무것도 안 지운다.
      if (item && oldRef !== ref) addFileStep(item, [oldRef, ref]);
    }
  },

  // 카드 하나만 고르면 함께 고른 벽 획 묶음도 푼다 — 그 카드를 끌 때 획이 딸려 오지 않게.
  selectOne: (id) => set({ selectedIds: id ? [id] : [], selectedConnectionId: null, selectedWallStrokeIds: [] }),
  toggleSelect: (id) =>
    set((s) => {
      const has = s.selectedIds.includes(id);
      return {
        selectedConnectionId: null,
        selectedIds: has
          ? s.selectedIds.filter((x) => x !== id)
          : [...s.selectedIds, id],
      };
    }),
  selectMany: (ids, additive = false) =>
    set((s) => {
      if (!additive) return { selectedIds: ids, selectedConnectionId: null };
      const seen = new Set(s.selectedIds);
      const merged = [...s.selectedIds];
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          merged.push(id);
        }
      }
      return { selectedIds: merged, selectedConnectionId: null };
    }),
  clearSelection: () => set({ selectedIds: [], selectedConnectionId: null }),
  // 글 편집을 시작하면 든 마카·천을 내려놓는다 — "마카를 든 채 글 편집" 조합을 만들지 않는다.
  setEditing: (id) =>
    set(id !== null ? enterMode({ enter: "edit", id }, get()) : { editingId: null }),
  // FEAT-memo-expand: 모달 진입 시 inline 편집을 닫아 같은 카드 이중 에디터를 막는다.
  setExpandedCard: (id, mode) => {
    set(id ? { expandedCardId: id, expandedCardMode: mode ?? null, editingId: null } : { expandedCardId: null, expandedCardMode: null });
    // 표에서 행을 열어 보드가 바뀌었던 경우, 메모창을 닫으면 진입 시점 보드로
    // 복원한다(D1). 캔버스 뷰에서는 no-op(tableReturnBoardId 없음).
    if (!id && get().view === "table") void get().restoreTableReturn();
  },

  /* ─────────── FEAT-connectors: 카드 연결선 ─────────── */
  connectCards: (sourceId, sourceSide, targetId, targetSide) => {
    if (sourceId === targetId) return null;
    const existing = get().connections.find(
      (c) =>
        c.sourceNoteId === sourceId &&
        c.targetNoteId === targetId &&
        c.status === "active",
    );
    if (existing) {
      // AC-8: 같은 방향 중복은 새 행 없이 기존 선을 선택.
      set({ selectedConnectionId: existing.id, selectedIds: [] });
      return existing.id;
    }
    const connection: Connection = {
      id: `conn-${Date.now().toString(36)}-${connCounter++}`,
      sourceNoteId: sourceId,
      targetNoteId: targetId,
      source: "manual",
      status: "active",
      sourceSide,
      targetSide,
      createdAt: Date.now(),
    };
    set((s) => ({
      connections: [...s.connections, connection],
      selectedConnectionId: connection.id,
      selectedIds: [],
    }));
    const storage = useStorage.getState();
    // cmd-z-undo n4: 문서 쓰기는 await 뒤라 지금 문맥 origin을 인자로 넘긴다(브리지면 기록 안 함).
    if (storage.initialized) void storage.saveConnection(connection, { origin: currentWriteOrigin() });
    return connection.id;
  },

  connectToNewMemo: (sourceId, sourceSide, x, y) => {
    const source = get().cards.find((c) => c.id === sourceId);
    const w = widthForKind("text");
    // 놓은 지점이 새 메모 중심이 되도록 좌상단을 되돌린다.
    const id = get().addCardAt("text", x - w / 2, y - w / 2);
    const card = get().cards.find((c) => c.id === id);
    const targetSide: ConnectionSide =
      source && card
        ? nearestSide(card, anchorPoint(source, sourceSide))
        : "top";
    get().connectCards(sourceId, sourceSide, id, targetSide);
    // connectCards가 선택을 비우므로 새 메모 선택·편집 진입(addCardAt이 켠 editingId)을
    // 유지하도록 카드 선택을 되돌린다(AC-3: 제목 입력 포커스).
    set({ selectedIds: [id], selectedConnectionId: null });
    return id;
  },

  removeConnection: (id) => {
    set((s) => ({
      connections: s.connections.filter((c) => c.id !== id),
      selectedConnectionId:
        s.selectedConnectionId === id ? null : s.selectedConnectionId,
    }));
    const storage = useStorage.getState();
    if (storage.initialized) void storage.removeConnection(id, { origin: currentWriteOrigin() });
  },

  setConnectionLabel: (id, label) => {
    const trimmed = label.trim();
    let updated: Connection | undefined;
    set((s) => ({
      connections: s.connections.map((c) => {
        if (c.id !== id) return c;
        const next = { ...c };
        if (trimmed) next.label = trimmed;
        else delete next.label;
        updated = next;
        return next;
      }),
    }));
    if (!updated) return;
    const storage = useStorage.getState();
    if (storage.initialized)
      // label 없는 객체를 patch로 보내면 mergeConnection이 옛 값을 남긴다 —
      // undefined를 명시해 지운다(AC-6: 빈 문자열이면 label 제거).
      void storage.saveConnection(trimmed ? updated : { ...updated, label: undefined }, {
        origin: currentWriteOrigin(),
      });
  },

  selectConnection: (id) => set({ selectedConnectionId: id, selectedIds: [] }),

  setHoveredCard: (id) => {
    if (id === get().hoveredCardId) return;
    set({ hoveredCardId: id });
  },
  setConnectionDraft: (draft) => set({ connectionDraft: draft }),

  // wall-marker n2: 손에 든 도구. 집으면 열린 글 편집을 닫아 상호배타를 지킨다.
  holdMarker: (color) => {
    if (isPhoneViewport()) return;
    const c = resolveMarkerColor(color);
    // 불가능한 조합(마카를 든 채 글 편집·T 배치·벽 획 묶음)은 enterMode가 풀어 준다.
    set({ ...enterMode({ enter: "marker", color: c }, get()), lastMarkerColor: c });
  },
  holdCloth: () => {
    if (isPhoneViewport()) return;
    set(enterMode({ enter: "cloth" }, get()));
  },
  releaseTool: () => {
    if (get().heldTool === null) return;
    set({ heldTool: null });
  },
  setMarkerWidth: (width) => set({ markerWidth: resolveMarkerWidth(width) }),
  setPenMode: (on) =>
    set(
      on
        ? { penMode: true, editingId: null }
        : { penMode: false, penUndoStack: [], penRedoStack: [], lastPenCardId: null },
    ),
  togglePenMode: () => get().setPenMode(!get().penMode),
  setPenTool: (tool) => set({ penTool: tool }),
  setPenWidth: (width) => set({ penWidth: width }),
  penUndo: () => {
    const entry = get().penUndoStack.at(-1);
    if (!entry) return;
    const cur = get().cards.find((c) => c.id === entry.cardId)?.overlay ?? "";
    writeCardOverlay(set, get, entry.cardId, entry.overlay);
    set((s) => ({
      penUndoStack: s.penUndoStack.slice(0, -1),
      penRedoStack: [...s.penRedoStack, { cardId: entry.cardId, overlay: cur }],
      lastPenCardId: entry.cardId,
    }));
  },
  penRedo: () => {
    const entry = get().penRedoStack.at(-1);
    if (!entry) return;
    const cur = get().cards.find((c) => c.id === entry.cardId)?.overlay ?? "";
    writeCardOverlay(set, get, entry.cardId, entry.overlay);
    set((s) => ({
      penRedoStack: s.penRedoStack.slice(0, -1),
      penUndoStack: [...s.penUndoStack, { cardId: entry.cardId, overlay: cur }],
      lastPenCardId: entry.cardId,
    }));
  },
  penClear: () => {
    const id = get().lastPenCardId;
    if (!id) return;
    const cur = get().cards.find((c) => c.id === id)?.overlay ?? "";
    if (!cur) return;
    writeCardOverlay(set, get, id, "");
    set((s) => ({
      penUndoStack: [...s.penUndoStack, { cardId: id, overlay: cur }],
      penRedoStack: [],
    }));
  },
  markCanvasFitted: () => set({ canvasHasFitted: true }),

  recordMarkerEdit: (entry) =>
    set((s) => ({
      markerUndoStack: [...s.markerUndoStack, entry].slice(-MARKER_HISTORY_LIMIT),
      markerRedoStack: [],
    })),
  markerUndo: () => applyMarkerHistory(set, get, "undo"),
  markerRedo: () => applyMarkerHistory(set, get, "redo"),

  setOverlay: (id, overlay) => {
    const prev = get().cards.find((c) => c.id === id)?.overlay ?? "";
    if (prev === overlay) return;
    if (!writeCardOverlay(set, get, id, overlay)) return;
    if (get().penMode) {
      set((s) => ({
        penUndoStack: [...s.penUndoStack, { cardId: id, overlay: prev }],
        penRedoStack: [],
        lastPenCardId: id,
      }));
    }
    const entry = stickyEditEntry(id, prev, overlay);
    if (entry) get().recordMarkerEdit(entry);
  },

  /* ─────────── wall-marker n1: 벽 획 ─────────── */

  addWallStroke: (input) => {
    // 쓰는 쪽도 읽는 쪽과 같은 한계를 지킨다(W2): 한계 밖 좌표는 버리고 점은 상한까지 솎는다.
    const points = sanitizeStrokePoints(input.points);
    if (points.length === 0) return null;
    if (get().wallStrokes.length >= MAX_WALL_STROKES) return null;
    const now = nextStrokeStamp();
    const stroke: WallStroke = {
      id: input.id ?? newStrokeId(),
      boardId: get().currentBoardId,
      points,
      color: resolveMarkerColor(input.color),
      width: resolveMarkerWidth(input.width),
      createdAt: input.createdAt ?? now,
      updatedAt: now,
    };
    const owned = withStrokeFrame(stroke, framesIn(get().cards));
    // 그리기는 마카 기록이 따로 맡는다 — 보드 ⌘Z 기록에는 쌓지 않는다.
    return withWriteOrigin(UNTRACKED_ORIGIN, () => commitWallStrokes(set, get, { put: [owned] })) ? owned : null;
  },

  deleteSelectedWallStrokes: () => {
    const picked = new Set(get().selectedWallStrokeIds);
    const remove = get().wallStrokes.filter((x) => picked.has(x.id)).map((x) => x.id);
    set({ selectedWallStrokeIds: [] });
    if (remove.length > 0) commitWallStrokes(set, get, { remove });
  },

  removeWallStrokes: (ids) => {
    const present = new Set(get().wallStrokes.map((x) => x.id));
    const remove = ids.filter((id) => present.has(id));
    if (remove.length === 0) return;
    withWriteOrigin(UNTRACKED_ORIGIN, () => commitWallStrokes(set, get, { remove }));
  },

  replaceWallStrokes: (removeIds, add) => {
    const boardId = get().currentBoardId;
    const frames = framesIn(get().cards);
    const put: WallStroke[] = add
      .map((input) => ({ input, points: sanitizeStrokePoints(input.points) }))
      .filter(({ points }) => points.length > 0)
      .map(({ input, points }) => {
        const now = nextStrokeStamp();
        return {
          id: input.id ?? newStrokeId(),
          boardId,
          points,
          color: resolveMarkerColor(input.color),
          width: resolveMarkerWidth(input.width),
          createdAt: input.createdAt ?? now,
          updatedAt: now,
        };
      })
      // 지우개 조각·되살린 획은 놓인 자리로 소속을 다시 잰다(원래 판 안이면 같은 판).
      .map((x) => withStrokeFrame(x, frames));
    const present = new Set(get().wallStrokes.map((x) => x.id));
    const remove = removeIds.filter((id) => present.has(id));
    if (put.length === 0 && remove.length === 0) return [];
    // 획 수가 상한이면 늘리는 교체(조각이 원본보다 많음)는 하지 않는다 — 줄이거나 같은 건 허용.
    if (
      put.length > remove.length &&
      get().wallStrokes.length - remove.length + put.length > MAX_WALL_STROKES
    ) {
      return [];
    }
    return withWriteOrigin(UNTRACKED_ORIGIN, () => commitWallStrokes(set, get, { put, remove })) ? put : [];
  },

  moveWallStrokes: (ids, dx, dy) => {
    if ((dx === 0 && dy === 0) || ids.length === 0) return;
    const pick = new Set(ids);
    const now = Date.now();
    const moved = get()
      .wallStrokes.filter((x) => pick.has(x.id))
      .map((x) => ({
        ...x,
        points: x.points.map((p) => ({
          x: clampBoardCoord(p.x + dx),
          y: clampBoardCoord(p.y + dy),
        })),
        updatedAt: now,
      }))
      .map((x) => withStrokeFrame(x, framesIn(get().cards)));
    if (moved.length === 0) return;
    commitWallStrokes(set, get, { update: moved });
  },

  scaleWallStrokes: (ids, sx, sy, ox, oy) => {
    if ((sx === 1 && sy === 1) || ids.length === 0) return;
    const pick = new Set(ids);
    const now = Date.now();
    const scaled = get()
      .wallStrokes.filter((x) => pick.has(x.id))
      .map((x) => ({
        ...x,
        points: x.points.map((p) => ({
          x: clampBoardCoord(Math.round((ox + (p.x - ox) * sx) * 10) / 10),
          y: clampBoardCoord(Math.round((oy + (p.y - oy) * sy) * 10) / 10),
        })),
        updatedAt: now,
      }))
      .map((x) => withStrokeFrame(x, framesIn(get().cards)));
    if (scaled.length === 0) return;
    commitWallStrokes(set, get, { update: scaled });
  },

  selectWallStrokes: (ids) => {
    // 마카·천을 들었거나 T 배치 중이면 고를 수 없다 — 그때의 호출은 묶음을 비운다(enterMode).
    const present = new Set(get().wallStrokes.map((x) => x.id));
    const next = [...new Set(ids)].filter((id) => present.has(id));
    const patch = enterMode({ enter: "wallSelection", ids: next }, get());
    if (
      patch.selectedWallStrokeIds !== undefined &&
      patch.selectedWallStrokeIds.length === 0 &&
      get().selectedWallStrokeIds.length === 0
    ) {
      return; // 이미 비어 있다 — 상태를 새로 만들지 않는다
    }
    set(patch);
  },

  remove: (id) => {
    // FEAT-sticky-redesign: 판은 삭제 경로가 다르다(메모는 제자리, frameId만 해제).
    const card = get().cards.find((c) => c.id === id);
    if (card && card.kind === "frame") {
      get().deleteFrame(id);
      return;
    }
    // spec 220: 붙은 스티커가 있으면 함께 휴지통에 간다 — 한 단계로 지우는 removeSelected 길을 탄다.
    if (card && card.kind !== "sticker" && withAttachedStickers(get().cards, [id]).size > 1) {
      get().removeSelected([id]);
      return;
    }
    const boardAtDeletion = get().currentBoardId;
    set((s) => ({
      cards: s.cards.filter((c) => c.id !== id),
      selectedIds: s.selectedIds.filter((x) => x !== id),
      editingId: s.editingId === id ? null : s.editingId,
      expandedCardId: s.expandedCardId === id ? null : s.expandedCardId,
      // AC-7: 카드를 지우면 닿은 선도 화면에서 사라진다(DB는 trashConnections로 이동).
      connections: s.connections.filter(
        (c) => c.sourceNoteId !== id && c.targetNoteId !== id,
      ),
      selectedConnectionId: s.connections.some(
        (c) =>
          c.id === s.selectedConnectionId &&
          (c.sourceNoteId === id || c.targetNoteId === id),
      )
        ? null
        : s.selectedConnectionId,
    }));
    cancelPersist(id);
    // n3: 카드를 문서에서도 지운다.
    const fromDoc: { doc: Y.Doc; entry: DocTrashEntry }[] = [];
    withActiveDoc(boardAtDeletion, (doc) => {
      // cmd-z-undo n5: 닿은 연결선 가운데 이 보드 문서에 있는 것을 같은 트랜잭션으로 지운다.
      // origin은 바깥 동작을 따른다(브리지 notes.delete면 기록 안 하는 origin). 단계 meta에
      // 휴지통 넣음과 그때의 메모·연결선 내용을 적는다 — 되돌리기·다시 실행이 휴지통을 맞춘다.
      const touching = docConnectionsTouching(doc, new Set([id]));
      const snap = trashStepNote(doc, id, card);
      const { item } = captureUndoStep(() =>
        transactLocal(doc, () => {
          for (const c of touching) deleteConnectionDoc(doc, c.id);
          deleteNoteDoc(doc, id);
        }),
      );
      if (item && snap) addTrashStep(item, [{ action: "put", note: snap, connections: touching }]);
      // 웨이브 4 리뷰(W4-1): 휴지통 행은 지우기 직전 문서 값이다. 막 다른 기기에서 온 선이나
      // cmd+z로 막 되살아난 선은 미러 쓰기가 0.3초 늦어도 연결선 휴지통에 들어간다.
      if (snap) fromDoc.push({ doc, entry: { note: snap, connections: touching } });
    });
    // n23 재심사 2R-2: 삭제한 메모의 스냅샷을 버린다(다른 id 재사용 시 누수 방지).
    forgetSharedSnapshot(id);
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    // FEAT-trash: 메모는 영구 삭제 대신 휴지통으로. n5: 뒤에 오는 되돌리기의 휴지통 쓰기가 이 쓰기를 기다린다.
    // 문서에 메모가 없었으면(활성 문서 밖) 지금처럼 미러에서 넣는다.
    const hit = fromDoc[0];
    const write = hit ? trashNotesFromDoc(hit.doc, [hit.entry]) : storage.trashNote(id);
    void trackTrashWrite(write).then(() => get().refreshTrashCount());
  },

  removeSelected: (ids = get().selectedIds) => {
    if (ids.length === 0) return;
    // FEAT-sticky-redesign: 선택 중 판은 별도 경로(메모는 제자리, frameId만 해제)로
    // 먼저 처리하고, 나머지 선택에서 제외해 아래 일반 삭제 경로로 removeNote 되지 않게 한다.
    const frameIds = get()
      .cards.filter((c) => ids.includes(c.id) && c.kind === "frame")
      .map((c) => c.id);
    for (const fid of frameIds) get().deleteFrame(fid);
    // spec 220: 지우는 카드에 붙은 스티커도 같은 단계로 휴지통에 간다. 되돌리면 함께 돌아온다.
    const remainingIds = [
      ...withAttachedStickers(
        get().cards,
        ids.filter((id) => !frameIds.includes(id)),
      ),
    ];
    if (remainingIds.length === 0) return;
    const idSet = new Set(remainingIds);
    const boardAtDeletion = get().currentBoardId;
    const cardsBefore = get().cards;
    set((s) => ({
      cards: s.cards.filter((c) => !idSet.has(c.id)),
      selectedIds: s.selectedIds.filter((x) => !ids.includes(x) && !idSet.has(x)),
      editingId: s.editingId && idSet.has(s.editingId) ? null : s.editingId,
      expandedCardId:
        s.expandedCardId && idSet.has(s.expandedCardId)
          ? null
          : s.expandedCardId,
      // AC-7: 지운 카드에 닿은 선도 화면에서 사라진다.
      connections: s.connections.filter(
        (c) => !idSet.has(c.sourceNoteId) && !idSet.has(c.targetNoteId),
      ),
      selectedConnectionId: s.connections.some(
        (c) =>
          c.id === s.selectedConnectionId &&
          (idSet.has(c.sourceNoteId) || idSet.has(c.targetNoteId)),
      )
        ? null
        : s.selectedConnectionId,
    }));
    for (const id of remainingIds) cancelPersist(id);
    // n23 재심사 2R-2: 삭제한 메모의 스냅샷을 버린다(누수 방지).
    for (const id of remainingIds) forgetSharedSnapshot(id);
    // n3: 문서에서도 지운다.
    const fromDoc: { doc: Y.Doc; entries: DocTrashEntry[] }[] = [];
    withActiveDoc(boardAtDeletion, (doc) => {
      const general = remainingIds;
      if (general.length > 0) {
        // cmd-z-undo n5: remove와 같다 — 닿은 연결선 가운데 이 보드 문서에 있는 것을 같은
        // 트랜잭션으로 지우고, 단계 meta에 메모마다 휴지통 넣음을 적는다.
        const touching = docConnectionsTouching(doc, new Set(general));
        const entries: TrashStepEntry[] = [];
        for (const id of general) {
          const snap = trashStepNote(doc, id, cardsBefore.find((c) => c.id === id));
          if (!snap) continue;
          const mine = touching.filter((c) => c.sourceNoteId === id || c.targetNoteId === id);
          entries.push({ action: "put", note: snap, connections: mine });
        }
        const { item } = captureUndoStep(() =>
          transactLocal(doc, () => {
            for (const c of touching) deleteConnectionDoc(doc, c.id);
            for (const id of general) deleteNoteDoc(doc, id);
          }),
        );
        if (item) addTrashStep(item, entries);
        // 웨이브 4 리뷰(W4-1): remove와 같다 — 휴지통 행은 지우기 직전 문서 값이다.
        fromDoc.push({ doc, entries: entries.map(({ note, connections }) => ({ note, connections })) });
      }
    });
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    // 메모는 휴지통으로(AC-2). frameIds는 위에서 deleteFrame이 이미
    // 처리했으므로 여기서 다시 지우지 않는다.
    const generalIds = remainingIds;
    // 문서 값이 없는 메모(활성 문서 밖)는 지금처럼 미러에서 넣는다.
    const hit = fromDoc[0];
    const fromDocIds = new Set(hit?.entries.map((e) => e.note.id) ?? []);
    const mirrorIds = generalIds.filter((id) => !fromDocIds.has(id));
    const write = (async () => {
      if (hit) await trashNotesFromDoc(hit.doc, hit.entries);
      if (mirrorIds.length > 0) await storage.trashNotes(mirrorIds);
    })();
    void trackTrashWrite(write).then(() => get().refreshTrashCount());
  },

  setTrashOpen: (open) => set({ trashOpen: open }),

  refreshTrashCount: async () => {
    const storage = useStorage.getState();
    if (!storage.initialized) return;
    try {
      set({ trashCount: await getDB().trash.count() });
    } catch {
      /* DB가 닫히는 중(테스트 teardown·새로고침 경계) — 배지는 다음 기회에 갱신. */
    }
  },

  restoreFromTrash: async (id, at) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    // cmd-z-undo n5: 같은 id 카드가 이미 보드에 있으면 덧붙이지 않는다. 원격이나 되돌리기가
    // 먼저 되살렸고 휴지통 행만 남았다 — 그 행을 빼고 끝낸다(실패 모드 3).
    if (get().cards.some((c) => c.id === id)) {
      const doc = getActiveBoardDoc()?.doc;
      const boardId = get().currentBoardId;
      // 웨이브 4 리뷰 2바퀴(W4-7): 휴지통 행을 먼저 빼고 미러를 쓴다 — 휴지통 행이 남은 동안의
      // 미러 쓰기는 건너뛰었다(휴지통이 이긴다).
      if (doc) {
        await enqueueTrashJob(async () => {
          await untrashOnBoard(doc, [id]);
          if (readNote(doc, id)) await writeMirrorNow([id], boardId);
        });
      }
      void get().refreshTrashCount();
      return;
    }
    const v = get().viewport;
    const { sx, sy } = viewportCenterScreenPoint();
    const boardId = get().currentBoardId;
    if (at && !canEditCanvas(boardId)) {
      notifyCanvasViewOnly();
      return;
    }
    const point = at ?? { x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale };
    // spec 220: 스티커만 되살렸는데 붙었던 카드가 없거나 그 자리를 떠났으면 벽 스티커로 돌아온다.
    const unstick = (n: Note, holder: Card | undefined): Note => {
      const center = { x: n.x + n.width / 2, y: n.y + (n.height ?? n.width) / 2 };
      if (holder && findStickerTarget([holder], center)) return n;
      const loose = { ...n };
      delete loose.stickerOn;
      return loose;
    };
    let viewOnly = false;
    // n5: 휴지통 쓰기 차례에 await 없이 바로 넣는다. 살리는 도중 원격이나 되돌리기가 같은 메모를
    // 되살려도 관찰자의 휴지통 빼기가 이 살리기 뒤에 돈다. 그새 행이 빠졌으면 아무것도 안 한다.
    const restoredAll = await runTrashJob(async () => {
      // 화면 가운데 정렬 — 카드 폭 절반을 빼고 상단 여백 20px(중앙 생성과 같은 규약).
      const entry = await getDB().trash.get(id);
      if (!entry) return null;
      // 쓸 수 없는 다른 보드에 쓰면 서버로 올라가지 않는다 — 휴지통에 둔다(moveCardsToCanvas와 같은 규칙).
      const homeId = normalizeBoardId(entry.note.boardId);
      if (!at && homeId !== boardId && !canEditCanvas(homeId) && (await getDB().boards.get(homeId))) {
        viewOnly = true;
        return null;
      }
      const w = entry.note.width ?? 0;
      // spec 220: 이 카드에 붙어 함께 휴지통에 간 스티커도 카드와 같은 거리로 되살린다.
      // 카드와 함께 휴지통에 간 것만 — 따로 먼저 지운 스티커는 남긴다.
      const stickers =
        entry.note.kind === "sticker"
          ? []
          : (await getDB().trash.toArray()).filter(
              (e) =>
                e.note.kind === "sticker" &&
                e.note.stickerOn === id &&
                Math.abs(e.deletedAt - entry.deletedAt) <= STICKER_TRASH_TOGETHER_MS,
            );
      // n5(U8·W2): 지금 보드 id를 넘겨 다른 보드로 살리면 문서 쓰기를 기록하지 않게 한다.
      return storage.restoreNotes(
        [id, ...stickers.map((e) => e.id)],
        { boardId, x: point.x - w / 2, y: point.y - 20 },
        {
          currentBoardId: boardId,
          toFallback: at !== undefined,
          settle: (n, read) => {
            if (n.id !== id || n.kind !== "sticker" || n.stickerOn === undefined) return n;
            const holder = read(n.stickerOn);
            return unstick(n, holder && decodeNoteToCard(holder as Note));
          },
        },
      );
    });
    if (viewOnly) {
      notifyCanvasViewOnly();
      return;
    }
    if (!restoredAll) {
      void get().refreshTrashCount();
      return;
    }
    const note = restoredAll[0];
    // 자리를 골라 놓았으면 끌어 놓은 것과 같게 판 소속·붙는 카드를 다시 정한다.
    if (at && note.boardId === boardId && note.kind !== "frame") {
      const cards = get().cards;
      const mid = cardCenter(decodeNoteToCard(note));
      const holder = note.kind === "sticker" ? findStickerTarget(cards, mid) : undefined;
      const frameId = holder
        ? holder.frameId
        : findOwningFrame(cards.filter((c) => c.kind === "frame"), mid)?.id;
      if (note.kind === "sticker") note.stickerOn = holder?.id;
      for (const n of restoredAll) {
        n.frameId = frameId;
        await getDB().notes.update(n.id, { frameId, stickerOn: n.stickerOn }).catch(() => undefined);
      }
    }
    const homeId = normalizeBoardId(note.boardId);
    if (homeId !== boardId) {
      // 문서와 미러는 이미 썼다. 그새 그 보드로 옮겨 왔으면 화면에 더하고, 아니면 어디로 갔는지 알린다.
      if (get().currentBoardId === homeId) {
        set((s) => {
          const have = new Set(s.cards.map((c) => c.id));
          return { cards: [...s.cards, ...restoredAll.filter((n) => !have.has(n.id)).map(decodeNoteToCard)] };
        });
      } else {
        const boards = get().boards;
        const name =
          homeId === SYSTEM_BOARD_ID ? systemBoardName(boards) : boards.find((b) => b.id === homeId)?.name.trim();
        useToasts.getState().push({
          tone: "calm",
          placement: "top",
          title: t("workspace.trash.restoredTo", { name: name || t("templates.picker.defaultBoardName") }),
        });
      }
    }
    if (homeId === boardId && note.kind === "sticker" && note.stickerOn !== undefined) {
      const loose = unstick(note, get().cards.find((c) => c.id === note.stickerOn));
      if (loose !== note) {
        delete note.stickerOn;
        await getDB().notes.update(note.id, { stickerOn: undefined }).catch(() => undefined);
      }
    }
    if (homeId === boardId && get().currentBoardId !== boardId) {
      // 되살리는 사이 다른 보드로 떠났다 — 화면과 기록 없이 원래 보드 문서에만 쓴다.
      await writeToBoardDoc(boardId, (doc) => {
        for (const n of restoredAll) if (!readNote(doc, n.id)) putNoteDoc(doc, n, UNTRACKED_ORIGIN);
      });
    } else if (homeId === boardId && !get().cards.some((c) => c.id === id)) {
      const back = restoredAll.filter((n) => !get().cards.some((c) => c.id === n.id));
      set((s) => ({ cards: [...s.cards, ...back.map(decodeNoteToCard)] }));
      // n3: 복구한 메모를 문서에도 되돌린다.
      // n5: 단계 meta에 휴지통 뺌과 그때의 메모·연결선 내용을 적는다 — 되돌리면 휴지통으로 돌려보낸다.
      // spec 220: 붙은 스티커도 같은 단계다 — 되돌리면 함께 휴지통으로 간다.
      withActiveDoc(boardId, (doc) => {
        const { item } = captureUndoStep(() =>
          transactLocal(doc, () => {
            for (const n of back) putNoteDoc(doc, n);
          }),
        );
        if (item) {
          addTrashStep(
            item,
            back.map((n) => ({ action: "take" as const, note: n, connections: docConnectionsTouching(doc, new Set([n.id])) })),
          );
        }
      });
      // n23 재심사 2R-2: 복구도 문서 쓰기 — 스냅샷을 맞춘다.
      for (const n of back) setSharedSnapshot(n.id, toSharedNote(n));
    }
    // AC-7: 복원으로 양 끝이 다시 살아난 선(trashConnections → connections)을 화면에 반영.
    set({ connections: await loadBoardConnections(get().cards.map((c) => c.id)) });
    void get().refreshTrashCount();
  },

  commitAndAddNext: (currentCardId) => {
    const current = get().cards.find((c) => c.id === currentCardId);
    if (!current) {
      // 카드가 사라졌으면 편집 상태만 정리.
      if (get().editingId === currentCardId) set({ editingId: null });
      return null;
    }
    // 캡처 카드가 아니면 next-card 흐름 자체가 의미 없음 — 편집만 종료.
    // FEAT-text-tool: textbox도 양산 의미가 없어 편집만 종료한다.
    if (!isCaptureKind(current.kind) || current.kind === "textbox") {
      if (get().editingId === currentCardId) set({ editingId: null });
      return null;
    }
    // 빈 카드 — 양산 방지. 편집만 종료, 새 카드 생성 안 함.
    if (current.content === "") {
      if (get().editingId === currentCardId) set({ editingId: null });
      return null;
    }
    // 1) 현 편집 해제. addCardAt가 새 카드 id로 editingId를 다시 잡는다.
    set({ editingId: null });
    // 2) 같은 종류의 새 카드 — 아래 64px, 같은 x.
    const toolId = kindToDefaultToolId(current.kind);
    const currentHeight = current.height ?? CARD_MIN_HEIGHT;
    const nextX = current.x;
    const nextY = current.y + currentHeight + 64;
    return get().addCardAt(toolId, nextX, nextY);
  },

  focusNextCard: (direction) => {
    const selected = get().selectedIds;
    if (selected.length !== 1) return;
    const currentId = selected[0];
    // 현재 보드 카드만 — workspace의 cards는 보드 전환 시 이미 갈아끼워지므로
    // cards 전체가 곧 현 보드 카드다. 별도 필터 불필요.
    const ordered = [...get().cards].sort((a, b) => {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
    const idx = ordered.findIndex((c) => c.id === currentId);
    if (idx === -1) return;
    const nextIdx = idx + direction;
    if (nextIdx < 0 || nextIdx >= ordered.length) return; // 경계 — no-op (wrap 안 함).
    set({ selectedIds: [ordered[nextIdx].id] });
  },

  enterEditOnSelected: () => {
    const selected = get().selectedIds;
    if (selected.length !== 1) return;
    const id = selected[0];
    const card = get().cards.find((c) => c.id === id);
    if (!card) return;
    if (!isCaptureKind(card.kind)) return;
    set(enterMode({ enter: "edit", id }, get()));
  },

  promoteCardToNewBoard: async (cardId, boardName = "") => {
    // n23 재심사 2R-1: 이전 중 새 보드로 카드를 옮기지 않는다 — 전환이 막혀
    // 카드만 사라진 것처럼 보인다.
    if (get().migrationPending) return get().currentBoardId;
    if (!(await serverStoreAllowsNewBoard())) return get().currentBoardId;
    // 1) 새 보드 생성 (자동 전환 발생 — 카드 목록이 새 보드 기준으로 리로드됨)
    //    그 직전에 카드의 boardId를 새 보드로 옮겨두어야 한다.
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();

    const id = newBoardId();
    await storage.saveBoard({ id, name: boardName, isSystem: false });
    await writeBoardToDoc(id);

    // 2) 카드의 boardId 변경 — 본문/위치는 그대로.
    const card = get().cards.find((c) => c.id === cardId);
    if (card) {
      // 웨이브 5 리뷰(W5-2): 예약 쓰기와 이미 시작된 쓰기가 끝난 뒤 미러를 고친다 — 안 그러면
      // 늦은 쓰기가 옛 boardId로 덮거나 get·merge·put이 엇갈린다(moveCardToBoard와 같다).
      await flushCard(card.id);
      await persistSettled([card.id]);
      await storage.saveNote({ id: card.id, boardId: id });
      await moveCardBetweenDocs(
        card.id,
        get().currentBoardId,
        id,
      );
    }

    // 3) 보드 목록 갱신 + 새 보드로 전환
    const boards = await storage.loadBoards();
    set({ boards });
    await get().navigateToBoard(id);
    storeNewBoardOnServer();
    return id;
  },


  setPendingAIGate: (p) => set({ pendingAIGate: p }),

  panBy: (dx, dy) => {
    if (get().desktopMode) return;
    set((s) => ({
      viewport: { ...s.viewport, x: s.viewport.x + dx, y: s.viewport.y + dy },
    }));
  },

  zoomAt: (factor, screenX, screenY) => {
    if (get().desktopMode) return;
    set((s) => {
      const next = clamp(s.viewport.scale * factor, Math.min(s.viewport.scale, MIN_SCALE), MAX_SCALE);
      if (next === s.viewport.scale) return s;
      const ratio = next / s.viewport.scale;
      const x = screenX * (1 - ratio) + s.viewport.x * ratio;
      const y = screenY * (1 - ratio) + s.viewport.y * ratio;
      return { viewport: { x, y, scale: next } };
    });
  },

  setScale: (scale) => {
    if (get().desktopMode) return;
    set((s) => ({
      viewport: { ...s.viewport, scale: clamp(scale, Math.min(s.viewport.scale, MIN_SCALE), MAX_SCALE) },
    }));
  },

  resetViewport: () => set({ viewport: { x: 0, y: 0, scale: 1 } }),

  /* ─────────── 드롭 하이라이트 ─────────── */

  setDropTargetCanvas: (id) => {
    if (get().dropTargetCanvasId !== id) set({ dropTargetCanvasId: id });
  },
  setDropTargetTrash: (v) => set({ dropTargetTrash: v }),
  setDropTargetFrame: (id) => set({ dropTargetFrameId: id }),
  setWobbleFrame: (id) => set({ wobbleFrameId: id }),

  /* ─────────── finder-folders N8: 카드를 다른 캔버스로 ─────────── */
  moveCardsToCanvas: async (cardIds, targetBoardId) => {
    const fromBoardId = get().currentBoardId;
    if (!targetBoardId || targetBoardId === fromBoardId) return false;
    if (!get().boards.some((b) => b.id === targetBoardId)) return false;
    // moss/140: 출발·도착 모두 편집 권한이 있어야 한다(spec/finder-folders.md). 보기 전용에 쓰면
    // 도착 쓰기는 sync 에서 거부되고 출발에서는 지워져 카드를 잃는다.
    if (!canEditCanvas(fromBoardId) || !canEditCanvas(targetBoardId)) {
      notifyCanvasViewOnly();
      return false;
    }
    // 문서 쓰기는 await 뒤라 지금 문맥 origin을 잡아 둔다(cmd-z-undo n4).
    const origin = currentWriteOrigin();
    const cards = get().cards;
    const byId = new Map(cards.map((c) => [c.id, c] as const));
    let picked = new Set(cardIds.filter((id) => byId.has(id)));
    for (const c of cards) {
      if (c.frameId && picked.has(c.frameId)) picked.add(c.id);
    }
    // spec 220: 붙은 스티커는 카드와 함께 간다.
    picked = withAttachedStickers(cards, picked);
    if (picked.size === 0) return false;
    const ids = [...picked];

    const storage = useStorage.getState();
    let toHandle: ReturnType<typeof getOrOpenBoardDoc> | null = null;
    try {
      if (!storage.initialized) await storage.init();
      // 드래그 중 예약된 디바운스 저장과의 경쟁 — 남은 미러 쓰기를 내보내고 진행 중 쓰기를 기다린다.
      await Promise.all(ids.map((id) => flushCard(id)));
      await persistSettled(ids);
      toHandle = getOrOpenBoardDoc(targetBoardId);
      await toHandle.whenLoaded;
    } catch (err) {
      // moss/140: 아무것도 쓰기 전이다 — 카드는 출발에 그대로 있다. 삼키지 않고 알린다.
      if (toHandle) discardBoardDocByKey(docKeyForBoard(targetBoardId));
      console.warn("[moveCardsToCanvas] 도착 캔버스를 열지 못했다", err);
      notifyCanvasMoveFailed();
      return false;
    }
    const fromDoc = getActiveBoardDoc()?.doc;
    if (!fromDoc || get().currentBoardId !== fromBoardId || !isActiveBoard(fromBoardId)) {
      if (!isActiveBoard(targetBoardId)) closeBoardDoc(targetBoardId);
      return false;
    }
    // moss/140: 기다리는 동안 공유 권한이 바뀌었을 수 있다 — 쓰기 직전에 다시 본다.
    if (!canEditCanvas(fromBoardId) || !canEditCanvas(targetBoardId)) {
      if (!isActiveBoard(targetBoardId)) closeBoardDoc(targetBoardId);
      notifyCanvasViewOnly();
      return false;
    }

    const sources: SharedNote[] = [];
    for (const id of ids) {
      const shared = readNote(fromDoc, id) ?? ((await getDB().notes.get(id)) as SharedNote | undefined);
      if (shared) sources.push(shared);
    }
    if (sources.length === 0) {
      if (!isActiveBoard(targetBoardId)) closeBoardDoc(targetBoardId);
      return false;
    }

    // 도착 캔버스의 보이는 영역 가운데로 — 옮기는 묶음의 가운데를 거기에 맞춘다.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of sources) {
      const c = byId.get(n.id);
      const w = c?.width ?? n.width ?? 0;
      const h = c?.height ?? n.height ?? 0;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + w);
      maxY = Math.max(maxY, n.y + h);
    }
    const center = canvasDropCenter(targetBoardId, toHandle.doc);
    const dx = Math.round(center.x - (minX + maxX) / 2);
    const dy = Math.round(center.y - (minY + maxY) / 2);
    const now = Date.now();
    const moved: SharedNote[] = sources.map((n) => ({
      ...n,
      boardId: targetBoardId,
      x: n.x + dx,
      y: n.y + dy,
      // 함께 간 판에만 소속이 남는다. 다른 캔버스로 나가면 판 소속은 풀린다.
      frameId: n.frameId && picked.has(n.frameId) ? n.frameId : undefined,
      stickerOn: n.stickerOn && picked.has(n.stickerOn) ? n.stickerOn : undefined,
      updatedAt: now,
    }));
    const allConns = readConnections(fromDoc);
    const inner = allConns.filter((c) => picked.has(c.sourceNoteId) && picked.has(c.targetNoteId));
    const innerIds = new Set(inner.map((c) => c.id));
    const touching = allConns.filter((c) => picked.has(c.sourceNoteId) || picked.has(c.targetNoteId));
    const severed = touching.filter((c) => !innerIds.has(c.id));

    // 1) 도착 문서에 먼저 쓴다(n23 P1-8: 원본에서 먼저 지우면 실패 때 유실된다). 기록 밖이다.
    writeCanvasMoveTarget(targetBoardId, toHandle.doc, (doc) => {
      for (const n of moved) putNoteDoc(doc, n, UNTRACKED_ORIGIN);
      for (const c of inner) putConnectionDoc(doc, c, UNTRACKED_ORIGIN);
    });

    // 2) 출발 문서에서 지운다 — 기록하는 쓰기 한 트랜잭션. 드래그 묶음 안이면 그 단계에 합쳐진다.
    openUndoStep(origin);
    const { item } = captureUndoStep(() =>
      transactLocal(
        fromDoc,
        () => {
          for (const n of sources) notesMap(fromDoc).delete(n.id);
          for (const c of touching) connectionsMap(fromDoc).delete(c.id);
        },
        origin,
      ),
    );
    if (item) {
      const step: CanvasMoveStep = {
        toBoardId: targetBoardId,
        notes: moved,
        connections: inner,
      };
      item.meta.set(CANVAS_MOVE_META, step);
    }
    for (const n of moved) {
      forgetSharedSnapshot(n.id);
      setSharedSnapshot(n.id, n);
    }

    const movedIds = new Set(sources.map((n) => n.id));
    const touchingIds = new Set(touching.map((c) => c.id));
    set((s) => ({
      cards: s.cards.filter((c) => !movedIds.has(c.id)),
      connections: s.connections.filter((c) => !touchingIds.has(c.id)),
      selectedIds: s.selectedIds.filter((x) => !movedIds.has(x)),
      selectedConnectionId:
        s.selectedConnectionId && touchingIds.has(s.selectedConnectionId) ? null : s.selectedConnectionId,
      editingId: s.editingId && movedIds.has(s.editingId) ? null : s.editingId,
      expandedCardId: s.expandedCardId && movedIds.has(s.expandedCardId) ? null : s.expandedCardId,
      dropTargetCanvasId: null,
      dropTargetTrash: false,
    }));

    // 3) 미러 — 메모는 도착 보드로, 끊은 선은 지운다. 함께 간 선의 미러 행은 그대로다(보드 칸이 없다).
    // moss/140: 여기서는 두 문서 쓰기가 끝났다 — 카드는 도착 문서에 있다. 미러 실패로 「옮기지 못했다」고
    // 하거나 던지면 출발에 있다고 잘못 알린다. 경고만 남기고 옮긴 것으로 끝낸다(원본은 Y.Doc 이다).
    try {
      await Promise.all(
        moved.map((n) =>
          storage.saveNote({ id: n.id, boardId: targetBoardId, x: n.x, y: n.y, frameId: n.frameId, updatedAt: now }),
        ),
      );
      if (severed.length > 0) {
        await trackConnectionMirrorWrite(getDB().connections.bulkDelete(severed.map((c) => c.id)));
      }
    } catch (err) {
      console.warn("[moveCardsToCanvas] 미러 쓰기 실패 — 문서 이동은 끝났다", err);
    }
    notifyNoteChanges();
    return true;
  },

  /* ─────────── finder-folders N1: 폴더 ─────────── */
  createFolder: async (name, parentFolderId = null) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    if (parentFolderId !== null && !(await getDB().folders.get(parentFolderId))) {
      throw new FolderOpError("not-found", `폴더를 찾지 못했어요`);
    }
    const id = newBoardId();
    await storage.saveFolder({ id, name: name.trim(), parentFolderId });
    set({ folders: await storage.loadFolders() });
    return id;
  },

  renameFolder: async (id, name) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    if (!(await getDB().folders.get(id))) {
      throw new FolderOpError("not-found", `폴더를 찾지 못했어요`);
    }
    await storage.saveFolder({ id, name: name.trim() });
    set({ folders: await storage.loadFolders() });
    // moss/130: 공유 폴더면 바뀐 이름을 올린다 — 다른 멤버의 「공유받은 폴더」 이름도 바뀐다.
    void import("./membership")
      .then((m) => m.syncRenamedFolder(id))
      .catch(() => {
        /* 다음 syncMyBoards가 다시 올린다 */
      });
  },

  moveFolder: async (id, parentFolderId) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const db = getDB();
    let oldParentId: string | null | undefined;
    // 읽기와 쓰기를 한 트랜잭션에 둔다 — 동시에 도는 두 옮기기가 함께 사이클을 만들지 못하게.
    await db.transaction("rw", db.folders, async () => {
      const folder = await db.folders.get(id);
      if (!folder) throw new FolderOpError("not-found", `폴더를 찾지 못했어요`);
      if (parentFolderId !== null && !(await db.folders.get(parentFolderId))) {
        throw new FolderOpError("not-found", `폴더를 찾지 못했어요`);
      }
      const all = await db.folders.toArray();
      if (wouldCreateFolderCycle(all, id, parentFolderId)) {
        throw new FolderOpError("cycle", "폴더를 자기 아래로 옮길 수 없어요");
      }
      if (!canMoveFolderTo(all, folder, parentFolderId)) {
        throw new FolderOpError("shared-received", "공유받은 폴더는 그 공유 폴더 안에서만 옮길 수 있어요");
      }
      if ((folder.parentFolderId ?? null) === parentFolderId) return;
      oldParentId = folder.parentFolderId ?? null;
      await db.folders.put({ ...folder, parentFolderId, updatedAt: Date.now() });
    });
    set({ folders: await storage.loadFolders() });
    // finder-folders N5: 공유 폴더 안팎으로 옮겼으면 서버 공유를 맞춘다.
    if (oldParentId !== undefined) {
      const from = oldParentId;
      void import("./membership")
        .then((m) => m.syncMovedFolder(id, from, parentFolderId))
        .catch(() => {
          /* 다음 syncMyBoards가 다시 시도한다 */
        });
    }
  },

  moveBoardToFolder: async (boardId, folderId) => {
    if (boardId === SYSTEM_BOARD_ID) {
      throw new FolderOpError("system-board", "기본 보드는 옮길 수 없어요");
    }
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const db = getDB();
    let oldFolderId: string | null | undefined;
    await db.transaction("rw", db.boards, db.folders, async () => {
      const board = await db.boards.get(boardId);
      if (!board) throw new FolderOpError("not-found", `보드를 찾지 못했어요`);
      if (board.isSystem) {
        throw new FolderOpError("system-board", "기본 보드는 옮길 수 없어요");
      }
      if (folderId !== null && !(await db.folders.get(folderId))) {
        throw new FolderOpError("not-found", `폴더를 찾지 못했어요`);
      }
      if ((board.folderId ?? null) === folderId) return;
      if (!canMoveBoardTo(await db.folders.toArray(), board, folderId)) {
        throw new FolderOpError("shared-received", "공유받은 보드는 그 공유 폴더 안에서만 옮길 수 있어요");
      }
      oldFolderId = board.folderId ?? null;
      // 보드 문서에는 쓰지 않는다 — 폴더 자리는 목록 정보다.
      await db.boards.put({ ...board, folderId, updatedAt: Date.now() });
    });
    set({ boards: await storage.loadBoards() });
    // finder-folders N5: 공유 폴더 안으로 넣으면 그 멤버에게 열고, 밖으로 빼면 닫는다.
    if (oldFolderId !== undefined) {
      const from = oldFolderId;
      void import("./membership")
        .then((m) => m.syncMovedBoard(boardId, from, folderId))
        .catch(() => {
          /* 다음 syncMyBoards가 다시 시도한다 */
        });
    }
  },

  removeFolderWithUndo: async (id) => {
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    const db = getDB();
    if (!(await db.folders.get(id))) return; // 이미 지운 폴더 — no-op
    const subtreeIds = folderSubtreeIds(await db.folders.toArray(), [id]);
    const inside = (await db.boards.where("folderId").anyOf(subtreeIds).toArray()).filter(
      (b) => b.id !== SYSTEM_BOARD_ID && !b.isSystem,
    );
    const doomed = inside;
    // remote-mcp D9: 다른 멤버가 있는 공유 보드가 있으면 먼저 묻는다. 거절하면 지우지 않는다.
    if (!(await confirmBoardDeletion(doomed))) return;
    // 지우기 전에 표시하고 되돌리기 기간을 세운다 — 행이 사라진 뒤 sync가 끼어도 되살리거나 지우지 않는다.
    const inFlight = (
      await db.notes.where("boardId").anyOf(doomed.map((b) => b.id)).toArray()
    ).map((n) => n.attachmentRef);
    const release = await markServerDeletes(doomed, true);
    filesInFlight.add(inFlight);
    try {
      const snap = await storage.removeFolderCascade(id, await readDoomedBoards(doomed.map((b) => b.id)));
      const prev = get().pendingFolderUndo;
      const expiresAt = Date.now() + BOARD_UNDO_MS;
      set({
        pendingFolderUndo: { ...snap, expiresAt },
        folders: await storage.loadFolders(),
        boards: await storage.loadBoards(),
      });
      notifyNoteChanges();
      void get().refreshTrashCount();
      // 직전 되돌리기는 확정한다 — 스택은 하나만 둔다.
      if (prev && !prev.undoing) {
        unshareFinalizedBoards(prev.boards);
        sweepFiles(prev.notes.map((n) => n.attachmentRef));
      }
      setTimeout(() => {
        const cur = get().pendingFolderUndo;
        if (cur && cur.expiresAt === expiresAt) get().clearFolderUndo();
      }, BOARD_UNDO_MS);
      // 지운 캔버스를 보고 있었으면 기본 캔버스로 돌아간다.
      const current = get().currentBoardId;
      if (snap.boards.some((b) => b.id === current)) {
        await get().navigateToBoard(SYSTEM_BOARD_ID);
      }
      const last = get().lastNonSystemBoardId;
      if (last && snap.boards.some((b) => b.id === last)) set({ lastNonSystemBoardId: null });
    } finally {
      filesInFlight.delete(inFlight);
      release();
    }
  },

  undoFolderRemove: async () => {
    const pending = get().pendingFolderUndo;
    if (!pending || pending.undoing) return;
    // 미러 행을 다시 쓸 때까지 사진 파일을 쥐다 — 그 사이 청소가 지우지 않게.
    const holding = pending.notes.map((n) => n.attachmentRef);
    filesInFlight.add(holding);
    // 보드 하나를 되돌릴 때와 같다 — 기간을 비우면 그 틈에 낀 sync가 서버 사본을 지운다.
    const undoing = { ...pending, undoing: true };
    set({ pendingFolderUndo: undoing });
    const storage = useStorage.getState();
    if (!storage.initialized) await storage.init();
    try {
      await restoreBoardRows(pending.boards, pending, pending.folders);
      await cancelServerDeletes(pending.boards);
    } finally {
      filesInFlight.delete(holding);
      if (get().pendingFolderUndo === undoing) set({ pendingFolderUndo: null });
    }
    set({ folders: await storage.loadFolders(), boards: await storage.loadBoards() });
  },

  clearFolderUndo: () => {
    const pending = get().pendingFolderUndo;
    if (!pending || pending.undoing) return;
    unshareFinalizedBoards(pending.boards);
    set({ pendingFolderUndo: null });
    sweepFiles(pending.notes.map((n) => n.attachmentRef));
  },

  /* ─────────── FEAT-memo-fulltext-search (W4) ─────────── */
  searchMemos: (query) => searchMemosImpl(get().cards, query),

  filterByKeyword: (word) => {
    const q = word.trim();
    if (!q) {
      // 검색 비우면 원상복귀(AC-2).
      set({ memoSearchQuery: "", memoSearchMatchIds: [] });
      return;
    }
    const matches = searchMemosImpl(get().cards, q);
    set({
      memoSearchQuery: word,
      memoSearchMatchIds: matches.map((m) => m.id),
    });
  },

  panToCard: (id, viewportSize) => {
    const card = get().cards.find((c) => c.id === id);
    if (!card) return;
    // programmatic 이동도 "자리 잡음"으로 본다 — 재마운트 fit이 이 위치를 덮지 않게(P2-4).
    // 이 벽만이다 — 다른 벽의 최초 fit까지 막지 않는다.
    get().markViewSettled(get().currentBoardId);
    const v = get().viewport;
    // addCardAtViewportCenter와 동일한 화면 크기 폴백 규약(FEAT-sticky-redesign n8:
    // 사이드바가 걷혀 캔버스가 window 전체 폭이라 폭 차감 없음).
    const fallbackW = typeof window !== "undefined" ? window.innerWidth : 1100;
    const fallbackH = typeof window !== "undefined" ? window.innerHeight : 700;
    const w = viewportSize?.width ?? fallbackW;
    const h = viewportSize?.height ?? fallbackH;
    // 카드 중심이 화면 중앙에 오도록 viewport 평행이동(scale 유지).
    const cardCx = card.x + card.width / 2;
    const cardCy = card.y + (card.height ?? 80) / 2;
    set({
      viewport: {
        ...v,
        x: w / 2 - cardCx * v.scale,
        y: h / 2 - cardCy * v.scale,
      },
      selectedIds: [id],
    });
  },

  fitAllCards: ({ width, height, insets = canvasControlInsets(width, height), contentOnly = false }) => {
    if (get().desktopMode) return;
    const allCards = get().cards;
    const content = contentOnly ? allCards.filter(c => c.kind !== "frame") : allCards;
    const cards = content.length ? content : allCards;
    // 판 이름표는 판 윗변 바깥에 화면 기준 24px(글자 20 + 여백 4)로 그린다 — 줌과 상관없이 그만큼 더 비운다.
    const labelTop = !get().simpleMode && cards.some(c => c.kind === "frame") ? FRAME_LABEL_SCREEN_HEIGHT : 0;
    const top = insets.top + labelTop;
    const w = width - insets.left - insets.right;
    const h = height - top - insets.bottom;
    if (w <= 0 || h <= 0) return;
    if (!cards.length) { set({ canvasHasFitted: true, viewport: { x: 0, y: 0, scale: 1 } }); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of cards) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.width);
      maxY = Math.max(maxY, c.y + (c.height ?? (c.kind === "text" ? c.width : 160)));
    }
    const scale = Math.min(1, w / Math.max(1, maxX - minX), h / Math.max(1, maxY - minY));
    set({ canvasHasFitted: true, viewport: {
      scale,
      x: insets.left + w / 2 - (minX + maxX) / 2 * scale,
      y: top + h / 2 - (minY + maxY) / 2 * scale,
    } });
  },

  fitToCards: (viewportSize) => {
    // 캔버스의 모든 카드(이미지·링크 포함)를 화면에 담아 포커싱한다.
    const targets = get().cards;
    if (targets.length === 0) return;

    // panToCard와 동일한 화면 크기 폴백 규약.
    const fallbackW = typeof window !== "undefined" ? window.innerWidth : 1100;
    const fallbackH = typeof window !== "undefined" ? window.innerHeight : 700;
    const w = viewportSize?.width ?? fallbackW;
    const h = viewportSize?.height ?? fallbackH;
    if (w <= 0 || h <= 0) return;

    // 대상 카드들의 bounding box — height 미지정 카드는 보수적 기본값.
    const DEFAULT_H = 160;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of targets) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.width);
      maxY = Math.max(maxY, c.y + (c.height ?? DEFAULT_H));
    }

    if (get().desktopMode) {
      get().markViewSettled(get().currentBoardId);
      const alreadyVisible = minX >= 0 && minY >= 0 && maxX <= w && maxY <= h;
      set({
        viewport: alreadyVisible
          ? { x: 0, y: 0, scale: 1 }
          : {
              x: Math.round(w / 2 - (minX + maxX) / 2),
              y: Math.round(h / 2 - (minY + maxY) / 2),
              scale: 1,
            },
      });
      return;
    }

    // 둘레 여백을 포함해 꽉 차게 맞추되, 100% 이상 확대는 막아 단일 메모 과확대를 방지.
    const PAD = 80;
    const boxW = maxX - minX + PAD * 2;
    const boxH = maxY - minY + PAD * 2;
    const scale = clamp(Math.min(w / boxW, h / boxH), FIT_MIN_SCALE, 1);

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    get().markViewSettled(get().currentBoardId);
    set({
      viewport: {
        x: w / 2 - cx * scale,
        y: h / 2 - cy * scale,
        scale,
      },
    });
  },
}));

/* cmd-z-undo n4: 단계를 여는 진입점 — 문서에 쓰는 사용자 동작 전부(구현 메모 「진입점 표」).
 * 카드를 만드는 액션은 열린 편집 묶음을 먼저 닫는다. 기록 안 하는 동작은 문맥으로 감싼다. */
const CREATING_ACTIONS = [
  "addCardAt",
  "addPhotoAt",
  "addIndexAt",
  "addIndexAtViewportCenter",
  "addStickerAt",
  "addStickerAtViewportCenter",
  "duplicateCards",
  "addFrameAt",
  "addCardAtViewportCenter",
  "addFrameAtViewportCenter",
  "connectToNewMemo",
  "commitAndAddNext",
] as const satisfies readonly (keyof WorkspaceState)[];
const RECORDED_ACTIONS = [
  "moveSelectedBy",
  "commitMove",
  "resizeCard",
  "resolveMembership",
  "resizeFrame",
  "renameFrame",
  "setFrameBackground",
  "clearFrameBackground",
  "deleteFrame",
  "setContent",
  "setTitle",
  "commitTitle",
  "setMemoColor",
  "reorderCards",
  "setMemoTitleStyle",
  "alignSelected",
  "setCardRotation",
  "setTextStyle",
  "setTextLook",
  "setTextWidth",
  "setAttachment",
  "connectCards",
  "removeConnection",
  "setConnectionLabel",
  "setOverlay",
  "penUndo",
  "penRedo",
  "penClear",
  "remove",
  "removeSelected",
  "restoreFromTrash",
  "moveWallStrokes",
  "scaleWallStrokes",
  "deleteSelectedWallStrokes",
  "commitStrokeMoves",
] as const satisfies readonly (keyof WorkspaceState)[];
/* 기록 안 하는 동작과 그 자기 칸. 자기 칸이 있으면 문서에는 그 칸만 쓴다(웨이브 3). */
const UNTRACKED_ACTIONS = {
  setFaceHeight: ["height", "frameId"],
  fitPhoto: ["x", "y", "width", "height", "overlay"],
  setTextMeasuredWidth: ["width"],
} as const satisfies Partial<Record<keyof WorkspaceState, readonly string[] | undefined>>;

{
  type AnyFn = (...args: unknown[]) => unknown;
  const st = useWorkspace.getState() as unknown as Record<string, AnyFn>;
  const patch: Record<string, AnyFn> = {};
  for (const name of CREATING_ACTIONS) patch[name] = recorded(st[name], { creates: true });
  for (const name of RECORDED_ACTIONS) patch[name] = recorded(st[name]);
  for (const [name, own] of Object.entries(UNTRACKED_ACTIONS)) {
    patch[name] = untracked(st[name], own);
  }
  useWorkspace.setState(patch as unknown as Partial<WorkspaceState>);
}

/* cmd-z-undo n3: 펜 묶음은 penMode 상태를 따른다. setPenMode만이 아니라
 * 다른 진입 액션처럼 penMode를 바로 끄는 길도 덮으려고 액션이 아니라 구독으로 건다. */
useWorkspace.subscribe((s, prev) => {
  if (s.penMode === prev.penMode) return;
  if (s.penMode) {
    endUndoGroup(penGroupToken);
    penGroupToken = beginUndoGroup();
  } else {
    endUndoGroup(penGroupToken);
    penGroupToken = null;
  }
});

/* cmd-z-undo n4: 편집 묶음은 editingId·expandedCardId·cards를 따른다. setEditing에 걸지
 * 않는다 — editingId를 바꾸는 길 대부분이 setEditing을 거치지 않고, 원격 반영은 편집 중인
 * 카드를 cards에서만 뺀다. */
useWorkspace.subscribe((s, prev) => {
  if (
    s.editingId === prev.editingId &&
    s.expandedCardId === prev.expandedCardId &&
    s.cards === prev.cards
  ) {
    return;
  }
  syncEditGroup();
});

/* 방문 통계: 메모 만들기와 다시 열기. 편집에 들어가는 길이 여러 갈래라 상태 변화로 센다. */
useWorkspace.subscribe((s, prev) => {
  if (s.cards !== prev.cards) countFilledMemos(s.cards);
  const opened =
    s.expandedCardId !== prev.expandedCardId && s.expandedCardId
      ? s.expandedCardId
      : s.editingId !== prev.editingId
        ? s.editingId
        : null;
  const doc = opened ? getActiveBoardDoc()?.doc : undefined;
  if (opened && doc) {
    countReopenedMemo(s.cards.find((c) => c.id === opened), readNote(doc, opened)?.createdAt);
  }
});

/* cmd-z-undo n6: 로그아웃(세션이 있다가 사라짐)이면 지금 보드 기록을 비우고 쥔 파일을 청소한다. */
useAuth.subscribe((s, prev) => {
  if (prev.session && !s.session) resetBoardHistory();
});

/* 테스트·디버깅용 export — 프로덕션 코드는 직접 호출 금지. */
export const __internal = {
  decodeNoteToCard,
  kindForTool,
  widthForKind,
  isCaptureKind,
};

/** n3 테스트·재개 경계 — 열린 보드 문서를 모두 닫는다(멱등). */
export async function __resetBoardDocsForTest(): Promise<void> {
  unbindDocReflection?.();
  unbindDocReflection = null;
  clearSharedSnapshots();
  disposeAllBoardUndo();
  penGroupToken = null;
  editGroup = null;
  await destroyBoardDocs();
}
