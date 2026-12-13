/**
 * finder-folders N1: 폴더 트리 판정. 순수 함수만 둔다 — workspace 액션이 쓴다.
 * 폴더는 보드와 따로인 목록이다(B안). parentFolderId=null이 root 바로 아래다.
 */
import type { Folder } from "@/state/db/schema";

export type FolderOpErrorCode =
  /** 폴더를 자기 자신이나 자기 아래로 옮기려 했다. */
  | "cycle"
  /** 기본 캔버스(SYSTEM_BOARD_ID)를 옮기거나 지우려 했다. */
  | "system-board"
  /** 대상 폴더나 보드가 없다. */
  | "not-found"
  /**
   * finder-folders N5: 공유받은 폴더·캔버스를 그 공유 폴더 밖(내 root 트리, 다른 공유)으로 옮기려 했다.
   * 설계 「공유받은 항목은 내 root 트리에 들어오지 않는다」.
   */
  | "shared-received";

export class FolderOpError extends Error {
  readonly code: FolderOpErrorCode;
  constructor(code: FolderOpErrorCode, message: string) {
    super(message);
    this.name = "FolderOpError";
    this.code = code;
  }
}

/** rootIds 폴더와 그 아래 폴더 전부의 id. 사이클이 있는 옛 데이터에도 멈춘다. */
export function folderSubtreeIds(
  folders: readonly Pick<Folder, "id" | "parentFolderId">[],
  rootIds: readonly string[],
): string[] {
  const ids = new Set(rootIds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) {
      if (f.parentFolderId && ids.has(f.parentFolderId) && !ids.has(f.id)) {
        ids.add(f.id);
        grew = true;
      }
    }
  }
  return [...ids];
}

/**
 * folderId 폴더를 newParentId 아래로 옮기면 사이클이 생기는가.
 * newParentId가 자기 자신이거나 자기 아래 폴더면 true. root(null)는 늘 false.
 */
export function wouldCreateFolderCycle(
  folders: readonly Pick<Folder, "id" | "parentFolderId">[],
  folderId: string,
  newParentId: string | null,
): boolean {
  if (newParentId === null) return false;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>();
  let cur: string | null = newParentId;
  while (cur !== null && !seen.has(cur)) {
    if (cur === folderId) return true;
    seen.add(cur);
    cur = byId.get(cur)?.parentFolderId ?? null;
  }
  return false;
}

/**
 * finder-folders N5: folderId 폴더부터 위로 올라가며 처음 만난 서버 공유 폴더(share 가 있는 폴더).
 * 그 폴더가 공유 폴더 줄 안에 있다는 뜻이다. root(null)거나 줄 위에 공유 폴더가 없으면 null.
 */
export function sharedFolderOf<F extends Pick<Folder, "id" | "parentFolderId" | "share">>(
  folders: readonly F[],
  folderId: string | null | undefined,
): F | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>();
  let cur: string | null = folderId ?? null;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) return null;
    if (f.share) return f;
    cur = f.parentFolderId ?? null;
  }
  return null;
}

/**
 * finder-folders N5: folderId 까지의 폴더 줄 가운데 서버 공유 폴더 아래에 있지만 아직 서버에 없는
 * 폴더들. 위에서 아래 순서다 — 이 순서로 올리면 부모가 늘 먼저 서버에 있다. 공유 줄 밖이면 [].
 */
export function unsharedChainUnder<F extends Pick<Folder, "id" | "parentFolderId" | "share">>(
  folders: readonly F[],
  folderId: string | null | undefined,
): F[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: F[] = [];
  const seen = new Set<string>();
  let cur: string | null = folderId ?? null;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) return [];
    if (f.share) return chain.reverse();
    chain.push(f);
    cur = f.parentFolderId ?? null;
  }
  return [];
}

/**
 * finder-folders N5: folderId 가 든 서버 공유 폴더 줄의 꼭대기. 공유 정보가 이어지는 동안 위로 올라가
 * share.top 인 폴더(없으면 줄의 가장 위 폴더)를 돌려준다. 공유 줄 밖이면 null.
 */
export function shareTopOf<F extends Pick<Folder, "id" | "parentFolderId" | "share">>(
  folders: readonly F[],
  folderId: string | null | undefined,
): F | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const start = sharedFolderOf(folders, folderId);
  let top: F | null = start;
  const seen = new Set<string>();
  while (top && !top.share?.top && !seen.has(top.id)) {
    seen.add(top.id);
    const parent = top.parentFolderId ? byId.get(top.parentFolderId) : undefined;
    if (!parent?.share) break;
    top = parent;
  }
  return top;
}

/** folderId 가 공유받은(원격) 공유 폴더 줄 안이면 그 꼭대기. 아니면 null. */
export function receivedTopOf<F extends Pick<Folder, "id" | "parentFolderId" | "share" | "remote">>(
  folders: readonly F[],
  folderId: string | null | undefined,
): F | null {
  const top = shareTopOf(folders, folderId);
  return top?.remote ? top : null;
}

/**
 * finder-folders N5: 공유받은 캔버스를 newFolderId 로 옮겨도 되는가. 공유받은 것이 아니면 늘 된다.
 * 공유받은 캔버스는 같은 공유받은 꼭대기 안에서만 옮긴다 — 내 root 트리나 다른 공유로 빼면
 * 모든 멤버에게서 지워진다. 따로 공유받은 캔버스(폴더 없음)는 옮기지 못한다.
 */
export function canMoveBoardTo(
  folders: readonly Pick<Folder, "id" | "parentFolderId" | "share" | "remote">[],
  board: { remote?: boolean; folderId?: string | null },
  newFolderId: string | null,
): boolean {
  const srcTop = receivedTopOf(folders, board.folderId);
  if (!board.remote && !srcTop) return true;
  if (!srcTop) return false;
  return receivedTopOf(folders, newFolderId)?.id === srcTop.id;
}

/**
 * finder-folders N5: 폴더를 newParentId 아래로 옮겨도 되는가. 공유받은 꼭대기 폴더는 옮기지 못하고,
 * 공유받은 안 폴더는 같은 꼭대기 안에서만 옮긴다.
 */
export function canMoveFolderTo(
  folders: readonly Pick<Folder, "id" | "parentFolderId" | "share" | "remote">[],
  folder: Pick<Folder, "id" | "remote" | "share">,
  newParentId: string | null,
): boolean {
  const srcTop = receivedTopOf(folders, folder.id);
  if (!folder.remote && !srcTop) return true;
  if (!srcTop || srcTop.id === folder.id) return false;
  return receivedTopOf(folders, newParentId)?.id === srcTop.id;
}

/**
 * moss/140: 부모가 사라진 내 폴더·캔버스. 공유가 끝나 원격 사본 부모가 지워지면 그 안에 내가 만든
 * 폴더(원본)는 남지만 없는 부모를 가리켜 Finder 어디에도 보이지 않는다. 이것들을 root 로 올린다.
 * 원격 사본(remote)은 고르지 않는다 — 공유받은 줄은 Finder 가 「공유받은 항목」으로 따로 보인다.
 */
export function orphanedItems(
  folders: readonly Pick<Folder, "id" | "parentFolderId" | "remote">[],
  boards: readonly { id: string; folderId?: string | null; remote?: boolean }[],
): { folderIds: string[]; boardIds: string[] } {
  const ids = new Set(folders.map((f) => f.id));
  return {
    folderIds: folders
      .filter((f) => !f.remote && f.parentFolderId != null && !ids.has(f.parentFolderId))
      .map((f) => f.id),
    boardIds: boards.filter((b) => !b.remote && b.folderId != null && !ids.has(b.folderId)).map((b) => b.id),
  };
}
