import * as Y from "yjs";
import type { Connection, Note } from "@/state/db/schema";
import { connectionsMap, notesMap, strokesMap } from "./model";
import { LOCAL_ORIGIN, UNTRACKED_ORIGIN } from "./origin";

/**
 * cmd-z-undo n3 — 보드별 캔버스 기록 장치.
 *
 * 보드 문서마다 Y.UndoManager 하나. 범위는 notes·connections 맵이고 기록하는
 * origin은 LOCAL_ORIGIN뿐이다(UNTRACKED_ORIGIN 쓰기는 기록 밖). 기록은 보드를
 * 불러온 뒤(정리·시드 뒤) 만들고 보드를 떠나면 버린다(D6 B).
 *
 * 단계 규칙(스펙 기술 결정 「단계」, :193):
 * - 가장 바깥 동작의 진입점이 openUndoStep으로 stopCapturing을 불러 새 단계를 연다.
 *   묶음 깊이가 0보다 크면 열지 않는다. 기록 안 하는 origin이면 열지 않는다.
 * - 묶음(편집·펜·크기 조절·드래그)은 깊이를 센다. 가장 바깥 시작에서만 stopCapturing +
 *   captureTimeout 무한, 가장 바깥 끝에서만 captureTimeout 500 + stopCapturing.
 *   yjs는 captureTimeout이 무한이어도 stopCapturing으로 단계를 가른다(UndoManager.js:239).
 * - 묶음 시작은 그 UndoManager 세대를 담은 토큰을 돌려준다. 끝은 토큰 세대가 지금
 *   세대와 같고 아직 안 끝낸 토큰일 때만 깊이를 내린다. 깊이는 0 밑으로 안 간다.
 * - 기록은 100단계까지. 넘치면 가장 오래된 단계를 버린다(D1 A).
 */

export const UNDO_CAPTURE_TIMEOUT_MS = 500;
export const UNDO_MAX_STEPS = 100;

type StackItem = Y.UndoManager["undoStack"][number];
/** 기록 단계 하나(yjs StackItem). n6: 단계 meta에 휴지통 동작과 쥔 사진 파일을 싣는다. */
export type UndoStackItem = StackItem;

/** 묶음 소유자 토큰. 묶음 끝에 그대로 넘긴다. */
export type UndoGroupToken = {
  readonly gen: number;
  readonly id: number;
};

type BoardUndo = {
  key: string;
  um: Y.UndoManager;
  /** UndoManager마다 다른 세대(전역에서 하나씩 늘리는 수). */
  gen: number;
  /** 묶음 깊이 — UndoManager마다 따로 둔다. */
  depth: number;
  /** 아직 안 끝낸 토큰 id. */
  openTokens: Set<number>;
};

/** 보드 키 → 기록. 보통 활성 보드 하나만 있다. */
const boards = new Map<string, BoardUndo>();
let activeKey: string | null = null;
let genSeq = 0;
let tokenSeq = 0;
/** 이 탭이 만든 UndoManager — 탭 사이 방송이 그 쓰기를 알아보는 데 쓴다. */
const managers = new WeakSet<object>();

/** 보드 기록이 없을 때 돌려주는 토큰 — 끝내도 아무 일도 없다. */
const INERT_GEN = -1;

function active(): BoardUndo | null {
  return activeKey === null ? null : (boards.get(activeKey) ?? null);
}

/* ── 단계 hook (n5·n6이 채운다) ─────────────────────────────── */

export type UndoDirection = "undo" | "redo";

export type UndoStepHooks = {
  /** 되돌리기·다시 실행이 바뀐 것 없는 단계를 건너뛰었을 때. 건너뛴 단계는 기록에서 사라진다. */
  onSkipped?: (items: StackItem[], direction: UndoDirection) => void;
  /** 되돌리기·다시 실행이 단계 하나를 적용했을 때. */
  onApplied?: (item: StackItem, direction: UndoDirection) => void;
  /**
   * 단계가 기록에서 빠졌을 때 — 100단계 상한, 새 동작이 버린 다시 실행 기록, clear(보드를
   * 떠날 때·로그아웃 포함). 부를 때 그 단계들은 이미 두 스택에 없다.
   */
  onDropped?: (items: StackItem[]) => void;
  /** 내가 새로 한 일이 기록에 들었을 때(되돌리기·다시 실행은 빼고). */
  onRecorded?: () => void;
};

const hookSet = new Set<UndoStepHooks>();

/** 단계 hook 등록. 해제 함수를 돌려준다. */
export function registerUndoStepHooks(hooks: UndoStepHooks): () => void {
  hookSet.add(hooks);
  return () => {
    hookSet.delete(hooks);
  };
}

function callHooks(fn: (h: UndoStepHooks) => void): void {
  for (const h of [...hookSet]) {
    try {
      fn(h);
    } catch {
      /* hook 오류가 기록 장치를 멈추지 않게 한다 */
    }
  }
}

/* ── 시간 순서 ─────────────────────────────────────────────────
 *
 * 카드 위 획은 보드 기록 밖(markerUndoStack)에 쌓인다. 두 기록이 같은 번호표를 써서 더 나중
 * 것부터 되돌린다(undoLatest). 번호는 단계를 되돌리고 다시 실행해도 meta를 따라 남는다.
 */

const SEQ_META = "moss-seq";
let undoSeq = 0;

/** 다음 번호표. 나중에 한 일이 더 크다. */
export function nextUndoSeq(): number {
  return ++undoSeq;
}

const seqOf = (item: StackItem): number => (item.meta.get(SEQ_META) as number | undefined) ?? 0;

/* ── 수명 ─────────────────────────────────────────────────────── */

/**
 * 보드 문서의 기록을 새로 만들고 활성으로 둔다. 같은 키의 옛 기록은 버린다.
 * 보드 불러오기·정리·시드가 끝난 뒤에 부른다.
 */
export function createBoardUndo(key: string, doc: Y.Doc): Y.UndoManager {
  disposeBoardUndo(key);
  // 벽 획도 담는다 — 그리기·지우기·옮기기가 모두 여기 든다. 지우기만 기록 밖에서 되살리면 획이 새
  // Y.Map이 되어 그 앞의 옮기기를 되돌릴 수 없다.
  const um = new Y.UndoManager([notesMap(doc), connectionsMap(doc), strokesMap(doc)], {
    captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
    trackedOrigins: new Set<unknown>([LOCAL_ORIGIN]),
  });
  managers.add(um);
  // n6: clear로 빠진 단계도 알린다. yjs는 새 동작이 오면 다시 실행 기록을 clear(false, true)로
  // 버리고(UndoManager.js:227), 보드를 떠날 때도 clear 뒤 destroy한다. 빠진 단계가 쥔 파일은
  // hook이 파일 규칙으로 청소한다.
  const rawClear = um.clear.bind(um);
  um.clear = (clearUndoStack = true, clearRedoStack = true) => {
    const dropped = [
      ...(clearUndoStack ? um.undoStack : []),
      ...(clearRedoStack ? um.redoStack : []),
    ];
    rawClear(clearUndoStack, clearRedoStack);
    if (dropped.length > 0 && !quietClear) callHooks((h) => h.onDropped?.(dropped));
    notifyStacks();
  };
  const entry: BoardUndo = { key, um, gen: ++genSeq, depth: 0, openTokens: new Set() };
  um.on("stack-item-added", (event) => {
    // n5: 되돌리기·다시 실행이 반대편 기록에 새로 쌓는 단계는 빈 meta로 만들어진다.
    // 적용한 단계(currStackItem)의 meta를 옮겨 실어야 다음 방향에서도 휴지통을 맞춘다.
    if ((um.undoing || um.redoing) && um.currStackItem && um.currStackItem !== event.stackItem) {
      for (const [k, v] of um.currStackItem.meta) event.stackItem.meta.set(k, v);
    }
    if (!um.undoing && !um.redoing) {
      event.stackItem.meta.set(SEQ_META, nextUndoSeq());
      callHooks((h) => h.onRecorded?.());
    }
    if (event.type !== "undo") return;
    const over = um.undoStack.length - UNDO_MAX_STEPS;
    if (over <= 0) return;
    const dropped = um.undoStack.splice(0, over);
    callHooks((h) => h.onDropped?.(dropped));
  });
  um.on("stack-item-updated", (event) => {
    // 묶음(드래그·글 고치기)은 사용자가 이어 가는 일이라 마지막 쓰기가 그 단계의 때다.
    // 묶음 밖에서 붙는 것은 한 동작의 늦은 쓰기다 — 그사이 쓴 획을 앞지르지 않게 첫 때를 지킨다.
    if (entry.depth > 0) event.stackItem.meta.set(SEQ_META, nextUndoSeq());
    callHooks((h) => h.onRecorded?.());
  });
  // n5: 적용 hook은 yjs의 stack-item-popped에서 부른다 — 트랜잭션이 끝난 직후라 원격 반영
  // 관찰자가 모은 변경이 모두 들어와 있다. 기록 장치를 직접 부른 undo()도 같은 길을 탄다.
  um.on("stack-item-popped", (event) => {
    callHooks((h) => h.onApplied?.(event.stackItem, event.type));
  });
  // moss/200: 화면 되돌리기 단추가 기록 길이를 따라간다. 상한 자르기 뒤에 알리도록 마지막에 건다.
  um.on("stack-item-added", notifyStacks);
  um.on("stack-item-popped", notifyStacks);
  boards.set(key, entry);
  activeKey = key;
  notifyStacks();
  return um;
}

/** 참이면 clear가 빠진 단계를 알리지 않는다 — 새로고침과 같은 재개 경계(청소 안 함, 스펙 비목표). */
let quietClear = false;

/**
 * 보드 기록을 버린다. 묶음 깊이와 captureTimeout을 처음 값으로 되돌리고 destroy한다.
 * 세대가 사라지므로 이 기록에서 받은 토큰은 이후 모두 무시된다.
 * n6: 순서는 하나다 — 기록을 비우고(onDropped가 비운 단계의 파일 청소를 건다), 그 뒤 destroy.
 * quiet면 청소를 걸지 않는다.
 */
export function disposeBoardUndo(key: string, opts?: { quiet?: boolean }): void {
  const entry = boards.get(key);
  if (!entry) return;
  boards.delete(key);
  if (activeKey === key) activeKey = null;
  entry.depth = 0;
  entry.openTokens.clear();
  entry.um.captureTimeout = UNDO_CAPTURE_TIMEOUT_MS;
  const prevQuiet = quietClear;
  quietClear = !!opts?.quiet;
  try {
    entry.um.clear();
    entry.um.destroy();
  } catch {
    /* 문서가 먼저 닫혔으면 UndoManager도 이미 destroy됐다 */
  } finally {
    quietClear = prevQuiet;
  }
  notifyStacks();
}

/** 지금 활성 보드의 기록을 버린다(보드를 떠날 때·로그아웃). */
export function disposeActiveBoardUndo(): void {
  if (activeKey !== null) disposeBoardUndo(activeKey);
}

/** 테스트·재개 경계용 — 모든 기록을 버린다. 새로고침과 같아 파일 청소는 걸지 않는다. */
export function disposeAllBoardUndo(): void {
  for (const key of [...boards.keys()]) disposeBoardUndo(key, { quiet: true });
  activeKey = null;
}

/** 지금 보드의 UndoManager. 기록이 없으면 null. n4~n6 시험이 undoStack 길이를 재고 clear한다. */
export function getBoardUndoManager(): Y.UndoManager | null {
  return active()?.um ?? null;
}

/**
 * 지금 보드 기록의 맨 위 단계 표지. 같은 값이면 그사이 새 단계가 쌓이거나 되돌려지지 않았다.
 * yjs는 이어 붙는 쓰기를 맨 위 단계 객체에 합치므로 표지가 그대로다. 기록이 없으면 null.
 */
export function undoTopMarker(): object | null {
  return active()?.um.undoStack.at(-1) ?? null;
}

/** 지금 보드 기록의 보드 키. */
export function getBoardUndoKey(): string | null {
  return active()?.key ?? null;
}

/** 지금 보드의 묶음 깊이와 captureTimeout. 기록이 없으면 null. */
export function getBoardUndoGroupState(): { depth: number; captureTimeout: number } | null {
  const entry = active();
  if (!entry) return null;
  return { depth: entry.depth, captureTimeout: entry.um.captureTimeout };
}

/** 이 탭의 보드 UndoManager인가 — 탭 사이 방송이 되돌리기 쓰기를 고른다. */
export function isBoardUndoManager(origin: unknown): boolean {
  return typeof origin === "object" && origin !== null && managers.has(origin);
}

/* ── 단계 ─────────────────────────────────────────────────────── */

/**
 * 기록하는 동작의 진입점에서 부른다 — 새 단계를 연다(stopCapturing).
 * 묶음 안(깊이 > 0)이거나 기록 안 하는 origin이면 아무것도 안 한다.
 */
export function openUndoStep(origin: unknown = LOCAL_ORIGIN): void {
  if (origin === UNTRACKED_ORIGIN) return;
  const entry = active();
  if (!entry || entry.depth > 0) return;
  entry.um.stopCapturing();
}

/** 묶음 열기·닫기 옵션. quiet면 깊이와 captureTimeout만 바꾸고 단계를 가르지 않는다(stopCapturing 없음). */
export type UndoGroupOptions = { quiet?: boolean };

/**
 * 묶음 시작. 소유자 토큰을 돌려준다. 가장 바깥 묶음만 단계를 열고 captureTimeout을 무한으로 둔다.
 * quiet: 기록 안 하는 동작(브리지 등)이 바꾼 상태로 여는 묶음 — 사용자 단계를 끊지 않는다.
 */
export function beginUndoGroup(opts?: UndoGroupOptions): UndoGroupToken {
  const entry = active();
  const token: UndoGroupToken = { gen: entry ? entry.gen : INERT_GEN, id: ++tokenSeq };
  if (!entry) return token;
  if (entry.depth === 0) {
    if (!opts?.quiet) entry.um.stopCapturing();
    entry.um.captureTimeout = Number.POSITIVE_INFINITY;
  }
  entry.depth += 1;
  entry.openTokens.add(token.id);
  return token;
}

/**
 * 묶음 끝. 토큰 세대가 지금 보드 기록 세대와 같고 아직 안 끝낸 토큰일 때만 깊이를 내린다.
 * 가장 바깥 묶음이 끝나면 captureTimeout을 500으로 되돌리고 단계를 닫는다. quiet면 단계는 닫지 않는다.
 */
export function endUndoGroup(
  token: UndoGroupToken | null | undefined,
  opts?: UndoGroupOptions,
): void {
  if (!token) return;
  const entry = active();
  if (!entry || token.gen !== entry.gen) return;
  if (!entry.openTokens.delete(token.id)) return;
  entry.depth = Math.max(0, entry.depth - 1);
  if (entry.depth === 0) {
    entry.um.captureTimeout = UNDO_CAPTURE_TIMEOUT_MS;
    if (!opts?.quiet) entry.um.stopCapturing();
  }
}

/* ── 단계 meta: 휴지통 동작 (n5) ─────────────────────────────── */

/**
 * 단계가 휴지통에 한 일. put은 보드에서 휴지통으로 넣음(삭제), take는 휴지통에서 뺌(살리기).
 * 새로 만듦은 적지 않는다 — 되돌리기·다시 실행으로 사라진 메모에 휴지통 동작이 없으면
 * 기록 보관(미러 행만 지움)이 기본이다.
 * note·connections는 그때의 메모 내용과 그 메모에 닿은 연결선 내용이다. 휴지통 넣기는 미러 대신
 * 이 내용으로 휴지통 행과 연결선 휴지통 행을 만든다(미러는 0.3초 늦다).
 */
export type TrashStepEntry = {
  action: "put" | "take";
  note: Note;
  connections: Connection[];
};

const TRASH_META = "moss-trash";

/** fn 동기 구간의 기록하는 쓰기가 들어간 단계. 기록에 안 들어갔으면 item이 null이다. */
export function captureUndoStep<T>(fn: () => T): { result: T; item: StackItem | null } {
  const entry = active();
  if (!entry) return { result: fn(), item: null };
  let item: StackItem | null = null;
  const onStep = (event: { stackItem: StackItem; type: UndoDirection }) => {
    if (event.type === "undo" && !entry.um.undoing && !entry.um.redoing) item = event.stackItem;
  };
  entry.um.on("stack-item-added", onStep);
  entry.um.on("stack-item-updated", onStep);
  try {
    return { result: fn(), item };
  } finally {
    entry.um.off("stack-item-added", onStep);
    entry.um.off("stack-item-updated", onStep);
  }
}

/** 단계에 휴지통 동작을 더한다. 한 단계에 여러 메모가 들 수 있다(여러 장 지우기, 드래그 휴지통). */
export function addTrashStep(item: StackItem, entries: TrashStepEntry[]): void {
  if (entries.length === 0) return;
  const prev = (item.meta.get(TRASH_META) as TrashStepEntry[] | undefined) ?? [];
  item.meta.set(TRASH_META, [...prev, ...entries]);
}

export function readTrashStep(item: StackItem): TrashStepEntry[] {
  return (item.meta.get(TRASH_META) as TrashStepEntry[] | undefined) ?? [];
}

/** 건너뛴 단계의 휴지통 동작은 적용하지 않는다 — 기록에서 사라지므로 meta도 버린다. */
export function dropTrashStep(items: StackItem[]): void {
  for (const item of items) item.meta.delete(TRASH_META);
}

/**
 * 이 방향으로 적용할 휴지통 동작. 되돌리기는 반대로, 다시 실행은 그대로다.
 * put이면 휴지통에 넣고, take면 휴지통에서 뺀다.
 */
export function trashActionFor(entry: TrashStepEntry, direction: UndoDirection): "put" | "take" {
  if (direction === "redo") return entry.action;
  return entry.action === "put" ? "take" : "put";
}

/* ── 단계 meta: 쥔 사진 파일 (n6) ────────────────────────────── */

const FILES_META = "moss-files";

/**
 * 단계에 그 단계가 되살릴 수 있는 사진 파일 ref를 더한다. 판 배경 교체는 옛 ref와 새 ref,
 * 배경 지우기와 판 삭제는 옛 ref, 사진 카드 만들기는 그 ref다. 휴지통 단계는 meta의 메모
 * 내용이 ref를 갖고 있어 따로 적지 않는다(readFileStep이 함께 본다).
 */
export function addFileStep(item: StackItem, refs: readonly (string | undefined)[]): void {
  const add = refs.filter((r): r is string => !!r);
  if (add.length === 0) return;
  const prev = (item.meta.get(FILES_META) as string[] | undefined) ?? [];
  item.meta.set(FILES_META, [...new Set([...prev, ...add])]);
}

/** 단계가 쥔 사진 파일 ref — 적어 둔 ref와 휴지통 동작의 메모 첨부. */
export function readFileStep(item: StackItem): string[] {
  const refs = new Set((item.meta.get(FILES_META) as string[] | undefined) ?? []);
  for (const e of readTrashStep(item)) if (e.note.attachmentRef) refs.add(e.note.attachmentRef);
  return [...refs];
}

/** 이 탭의 남은 기록 단계(되돌리기와 다시 실행 둘 다)가 쥔 사진 파일 ref. 파일 규칙 넷째. */
export function heldFileRefs(): Set<string> {
  const out = new Set<string>();
  for (const entry of boards.values()) {
    for (const item of [...entry.um.undoStack, ...entry.um.redoStack]) {
      for (const ref of readFileStep(item)) out.add(ref);
    }
  }
  return out;
}

/* ── 되돌리기·다시 실행 ───────────────────────────────────────── */

export type UndoResult = {
  /** 문서를 바꾼 단계가 있었는가. */
  applied: boolean;
  /** 바뀐 것이 없어 건너뛴 단계. 기록에서 사라졌다. */
  skipped: StackItem[];
};

/**
 * bound를 주면 그 번호표 너머의 단계는 이번에 건드리지 않는다 — yjs가 바뀐 것 없는 단계를 건너뛰다
 * 다른 기록의 더 나중 일을 앞지르지 않게 한다.
 */
function runStack(direction: UndoDirection, bound?: number): UndoResult {
  const entry = active();
  if (!entry) return { applied: false, skipped: [] };
  const { um } = entry;
  const from = direction === "undo" ? um.undoStack : um.redoStack;
  const beyond =
    bound === undefined
      ? 0
      : from.filter((i) => (direction === "undo" ? seqOf(i) < bound : seqOf(i) > bound)).length;
  if (from.length === beyond) return { applied: false, skipped: [] };
  const held = from.splice(0, beyond);
  // yjs는 바뀐 것 없는 단계를 건너뛰며 계속 꺼내고 건너뛴 단계엔 이벤트가 없다
  // (UndoManager.js popStackItem). 전후 길이를 비교해 빠진 단계를 모두 찾는다.
  const fromBefore = [...from];
  const toBefore = (direction === "undo" ? um.redoStack : um.undoStack).length;
  const item = direction === "undo" ? um.undo() : um.redo();
  const fromAfter = (direction === "undo" ? um.undoStack : um.redoStack).length;
  const toAfter = (direction === "undo" ? um.redoStack : um.undoStack).length;
  const popped = fromBefore.slice(fromAfter);
  if (held.length > 0) {
    from.unshift(...held);
    notifyStacks();
  }
  const applied = item !== null && toAfter > toBefore;
  // popStackItem은 끝에서부터 꺼낸다. 적용된 단계는 마지막으로 꺼낸 것(popped[0])이다.
  const skipped = applied ? popped.slice(1).reverse() : popped.reverse();
  // onApplied는 stack-item-popped에서 이미 불렸다(createBoardUndo).
  if (skipped.length > 0) callHooks((h) => h.onSkipped?.(skipped, direction));
  return { applied, skipped };
}

/* ── 기록 길이 구독 (moss/200 화면 되돌리기 단추) ────────────────── */

const stackListeners = new Set<() => void>();

function notifyStacks(): void {
  for (const l of [...stackListeners]) {
    try {
      l();
    } catch {
      /* 구독자 오류가 기록 장치를 멈추지 않게 한다 */
    }
  }
}

/** 지금 보드 기록이 쌓이거나 꺼내지거나 비워지거나 바뀔 때 부른다. 해제 함수를 돌려준다. */
export function subscribeBoardUndoStacks(listener: () => void): () => void {
  stackListeners.add(listener);
  return () => {
    stackListeners.delete(listener);
  };
}

/** 지금 보드에 되돌릴 단계가 있는가. */
export function canUndoBoard(): boolean {
  return (active()?.um.undoStack.length ?? 0) > 0;
}

/** 지금 보드에서 이 방향으로 다음에 움직일 단계의 번호표. 없으면 null. */
export function boardTopSeq(direction: UndoDirection): number | null {
  const um = active()?.um;
  const top = (direction === "undo" ? um?.undoStack : um?.redoStack)?.at(-1);
  return top ? seqOf(top) : null;
}

/** 다시 실행 기록을 버린다 — 보드 기록 밖에서 새로 한 일이 생겼을 때. */
export function clearBoardRedo(): void {
  active()?.um.clear(false, true);
}

/** 지금 보드의 마지막 단계를 되돌린다. */
export function undoBoard(bound?: number): UndoResult {
  return runStack("undo", bound);
}

/** 지금 보드의 마지막으로 되돌린 단계를 다시 실행한다. */
export function redoBoard(bound?: number): UndoResult {
  return runStack("redo", bound);
}
