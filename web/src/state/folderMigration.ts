/**
 * finder-folders N2: 캔버스 밑 캔버스(parentBoardId)와 캔버스 위 파일함 카드를 폴더로 바꾼다.
 *
 * 규칙(spec/finder-folders.md 「마이그레이션」):
 * - 다른 캔버스를 품은 캔버스는 같은 이름 폴더로 감싼다. 원래 캔버스와 그 아래 캔버스를 그 폴더에 넣는다.
 *   아래 캔버스에도 같은 규칙을 다시 적용한다.
 * - 기본 캔버스(SYSTEM_BOARD_ID)가 품은 캔버스는 감싸지 않고 root로 올린다.
 * - 파일함 카드(kind "board")와 그 카드에 붙은 연결선을 지운다.
 * - 두 번 돌아도 같다. 끝나면 parentBoardId가 없으므로 다시 돌면 바뀌는 것이 없다.
 *
 * 순수 함수만 둔다. Dexie 업그레이드(schema v9)와 `.moss.zip` 불러오기가 같은 함수를 쓴다.
 */
import type { Board, Connection, Folder, LegacyBoard, Note, TrashEntry } from "@/state/db/schema";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";

/**
 * 감싼 캔버스 id → 폴더 id. server V13(moss/020)의 `'f-' || id`와 같아야 한다 —
 * 같은 보드는 web과 server에서 같은 폴더 id가 된다.
 */
export function folderIdForCanvas(canvasId: string): string {
  return `f-${canvasId}`;
}

/** 옛 시스템 보드 표기. parentBoardId가 이 값이면 기본 캔버스가 품은 것이다. */
const SYSTEM_PARENT_IDS = new Set<string>([SYSTEM_BOARD_ID, "system"]);

export interface FolderMigrationInput {
  boards: readonly LegacyBoard[];
  /** 이미 있는 폴더. 같은 id 폴더가 있으면 새로 만들지 않고 그대로 둔다. */
  folders?: readonly Folder[];
  notes?: readonly Pick<Note, "id" | "kind">[];
  connections?: readonly Pick<Connection, "id" | "sourceNoteId" | "targetNoteId">[];
}

export interface FolderMigrationPlan {
  /** 새로 만들 폴더. */
  newFolders: Folder[];
  /** 바뀐 보드 행 전체(folderId를 정하고 parentBoardId를 뺐다). 부모도 자식도 없던 보드는 손대지 않는다. */
  changedBoards: Board[];
  /** 지울 파일함 카드 id. */
  removedNoteIds: string[];
  /** 지울 연결선 id(파일함 카드에 붙은 것). */
  removedConnectionIds: string[];
}

/** parentBoardId 사이클을 끊는다. 사이클마다 id가 가장 작은 보드를 꼭대기로 본다. */
function resolveParents(boards: readonly LegacyBoard[]): Map<string, string | null> {
  const ids = new Set(boards.map((b) => b.id));
  const parent = new Map<string, string | null>();
  for (const b of boards) {
    const p = b.parentBoardId ?? null;
    const ok =
      p !== null &&
      !SYSTEM_PARENT_IDS.has(p) &&
      b.id !== SYSTEM_BOARD_ID &&
      p !== b.id &&
      ids.has(p);
    parent.set(b.id, ok ? p : null);
  }
  const sorted = [...ids].sort();
  for (const start of sorted) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | null = start;
    while (cur !== null && !onPath.has(cur)) {
      path.push(cur);
      onPath.add(cur);
      cur = parent.get(cur) ?? null;
    }
    if (cur !== null) {
      const cycle = path.slice(path.indexOf(cur));
      const top = [...cycle].sort()[0];
      parent.set(top, null);
    }
  }
  return parent;
}

/** 무엇을 바꿀지 계산한다. 입력은 바꾸지 않는다. */
export function planFolderMigration(input: FolderMigrationInput): FolderMigrationPlan {
  const { boards } = input;
  const parent = resolveParents(boards);
  const hasKids = new Set<string>();
  for (const [, p] of parent) if (p !== null && p !== SYSTEM_BOARD_ID) hasKids.add(p);
  hasKids.delete(SYSTEM_BOARD_ID);

  const existingFolders = new Map((input.folders ?? []).map((f) => [f.id, f]));
  const newFolders: Folder[] = [];
  const changedBoards: Board[] = [];

  for (const b of boards) {
    const p = parent.get(b.id) ?? null;
    const hadParentField = b.parentBoardId !== undefined && b.parentBoardId !== null;
    const wrapped = hasKids.has(b.id);
    if (!wrapped && !hadParentField) continue;

    let folderId: string | null;
    if (b.id === SYSTEM_BOARD_ID) folderId = null;
    else if (wrapped) folderId = folderIdForCanvas(b.id);
    else if (p !== null) folderId = folderIdForCanvas(p);
    else if (hadParentField) folderId = null; // 기본 캔버스가 품었거나 부모가 없는 보드는 root
    else folderId = b.folderId ?? null;

    if (wrapped) {
      const fid = folderIdForCanvas(b.id);
      if (!existingFolders.has(fid)) {
        const folder: Folder = {
          id: fid,
          name: b.name,
          parentFolderId:
            p !== null ? folderIdForCanvas(p) : hadParentField ? null : (b.folderId ?? null),
          createdAt: b.createdAt,
          updatedAt: b.createdAt,
        };
        existingFolders.set(fid, folder);
        newFolders.push(folder);
      }
    }

    const next: LegacyBoard = { ...b, folderId };
    delete next.parentBoardId;
    changedBoards.push(next);
  }

  const removedNoteIds = (input.notes ?? []).filter((n) => n.kind === "board").map((n) => n.id);
  const removedSet = new Set(removedNoteIds);
  const removedConnectionIds = (input.connections ?? [])
    .filter((c) => removedSet.has(c.sourceNoteId) || removedSet.has(c.targetNoteId))
    .map((c) => c.id);

  return { newFolders, changedBoards, removedNoteIds, removedConnectionIds };
}

export interface FolderMigrationSnapshot {
  boards: Board[];
  folders: Folder[];
  notes: Note[];
  connections: Connection[];
}

/** 스냅샷 전체에 변환을 적용한 결과. 테스트와 불러오기가 쓴다. */
export function applyFolderMigration(snap: FolderMigrationSnapshot): FolderMigrationSnapshot {
  const plan = planFolderMigration(snap);
  const changed = new Map(plan.changedBoards.map((b) => [b.id, b]));
  const removedNotes = new Set(plan.removedNoteIds);
  const removedConns = new Set(plan.removedConnectionIds);
  return {
    boards: snap.boards.map((b) => changed.get(b.id) ?? b),
    folders: [...snap.folders, ...plan.newFolders],
    notes: snap.notes.filter((n) => !removedNotes.has(n.id)),
    connections: snap.connections.filter((c) => !removedConns.has(c.id)),
  };
}

/** 휴지통의 파일함 카드와 그 카드에 닿은 휴지통 연결선. 되살리면 파일함 카드가 돌아오므로 함께 지운다. */
export function trashBoardCardIds(
  trash: readonly Pick<TrashEntry, "id" | "note">[],
  trashConnections: readonly Pick<Connection, "id" | "sourceNoteId" | "targetNoteId">[],
): { trashIds: string[]; trashConnectionIds: string[] } {
  const trashIds = trash.filter((t) => t.note?.kind === "board").map((t) => t.id);
  const set = new Set(trashIds);
  const trashConnectionIds = trashConnections
    .filter((c) => set.has(c.sourceNoteId) || set.has(c.targetNoteId))
    .map((c) => c.id);
  return { trashIds, trashConnectionIds };
}
