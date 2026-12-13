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
  | "not-found";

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
