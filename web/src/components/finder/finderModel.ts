/**
 * finder-folders N6: Finder 창이 보는 트리. 순수 함수만 둔다 — 화면과 테스트가 같이 쓴다.
 *
 * 보기는 셋이다.
 * - 최근: 모든 캔버스를 마지막으로 연 순서로.
 * - 내 캔버스: 내 root 트리. 공유받은 항목은 여기에 들어오지 않는다(설계 「Finder 창」).
 * - 공유받은 항목: 남이 나에게 공유한 폴더 꼭대기와 따로 공유받은 캔버스.
 */
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import type { Board, Folder } from "@/state/db/schema";
import { canMoveBoardTo, canMoveFolderTo, receivedTopOf, wouldCreateFolderCycle } from "@/state/folders";

export type FinderFolder = Pick<Folder, "id" | "name" | "parentFolderId" | "share" | "remote">;
export type FinderBoard = Pick<Board, "id" | "name" | "isSystem" | "folderId" | "remote"> &
  Partial<Pick<Board, "lastOpenedAt" | "wallMaterial">>;

export interface FinderData {
  folders: readonly FinderFolder[];
  boards: readonly FinderBoard[];
  /**
   * 이 기기에 원본이 없는(remote) 캔버스 가운데 내가 주인인 것인가. 다른 기기에서 만든 내 캔버스는
   * 내 root 트리에 남고, 남이 따로 공유한 캔버스만 「공유받은 폴더」로 간다. 모르면 공유받은 것으로 본다.
   */
  isOwnBoard?: (boardId: string) => boolean;
}

/** 끌거나 고르는 항목. */
export type FinderItem = { kind: "folder"; id: string } | { kind: "board"; id: string };

/** 폴더가 공유받은 폴더 줄 안에 있는가. */
export function isReceivedFolder(data: FinderData, folderId: string): boolean {
  return receivedTopOf(data.folders, folderId) !== null;
}

/** 캔버스가 공유받은 것인가 — 공유받은 폴더 안이거나, 남이 따로 공유한 캔버스. */
export function isReceivedBoard(data: FinderData, board: FinderBoard): boolean {
  if (receivedTopOf(data.folders, board.folderId) !== null) return true;
  if (!board.remote) return false;
  return !(data.isOwnBoard?.(board.id) ?? false);
}

/** 「공유받은 폴더」 칸의 맨 윗줄: 공유받은 폴더 꼭대기와 따로 공유받은 캔버스. */
export function receivedTops(data: FinderData): { folders: FinderFolder[]; boards: FinderBoard[] } {
  const folders = data.folders.filter((f) => f.remote && receivedTopOf(data.folders, f.id)?.id === f.id);
  const boards = data.boards.filter(
    (b) => isReceivedBoard(data, b) && receivedTopOf(data.folders, b.folderId) === null,
  );
  return { folders: sortByName(folders), boards: sortBoards(boards) };
}

/**
 * folderId 폴더 바로 안의 폴더와 캔버스. null 이면 내 root — 공유받은 항목은 빼고,
 * 기본 캔버스는 맨 앞에 둔다.
 */
export function childrenOf(
  data: FinderData,
  folderId: string | null,
): { folders: FinderFolder[]; boards: FinderBoard[] } {
  if (folderId === null) {
    const folders = data.folders.filter((f) => !f.parentFolderId && !isReceivedFolder(data, f.id));
    const boards = data.boards.filter((b) => !b.folderId && !isReceivedBoard(data, b));
    return { folders: sortByName(folders), boards: sortBoards(boards) };
  }
  return {
    folders: sortByName(data.folders.filter((f) => f.parentFolderId === folderId)),
    boards: sortBoards(data.boards.filter((b) => b.folderId === folderId)),
  };
}

/** 폴더 바로 안의 항목 수 — 아이콘 아래 「N개 항목」. */
export function itemCount(data: FinderData, folderId: string): number {
  const c = childrenOf(data, folderId);
  return c.folders.length + c.boards.length;
}

/** folderId 까지의 폴더 줄(위에서 아래). 사이클이 있는 옛 데이터에도 멈춘다. */
export function folderPath(data: FinderData, folderId: string | null): FinderFolder[] {
  const byId = new Map(data.folders.map((f) => [f.id, f]));
  const out: FinderFolder[] = [];
  const seen = new Set<string>();
  let cur = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) break;
    out.unshift(f);
    cur = f.parentFolderId ?? null;
  }
  return out;
}

/**
 * item 을 targetFolderId 폴더(null 이면 내 root)에 끌어 놓을 수 있는가.
 * - 공유받은 항목은 그 공유 폴더 안에서만 옮긴다 — root 트리로 놓지 못한다.
 * - 폴더를 자기·자기 아래로 놓지 못한다. 기본 캔버스는 옮기지 못한다.
 * - 이미 그 자리에 있으면 놓을 곳이 아니다.
 */
export function canDropOn(data: FinderData, item: FinderItem, targetFolderId: string | null): boolean {
  if (targetFolderId !== null && !data.folders.some((f) => f.id === targetFolderId)) return false;
  if (item.kind === "board") {
    const board = data.boards.find((b) => b.id === item.id);
    if (!board || board.id === SYSTEM_BOARD_ID || board.isSystem) return false;
    if ((board.folderId ?? null) === targetFolderId) return false;
    if (isReceivedBoard(data, board) && receivedTopOf(data.folders, board.folderId) === null) return false;
    return canMoveBoardTo(data.folders, board, targetFolderId);
  }
  const folder = data.folders.find((f) => f.id === item.id);
  if (!folder) return false;
  if ((folder.parentFolderId ?? null) === targetFolderId) return false;
  if (wouldCreateFolderCycle(data.folders, folder.id, targetFolderId)) return false;
  return canMoveFolderTo(data.folders, folder, targetFolderId);
}

/** 「최근」 보기: 모든 캔버스를 마지막으로 연 순서로. */
export function recentBoards(data: FinderData): FinderBoard[] {
  return [...data.boards].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
}

/** 이름에 query 가 든 폴더와 캔버스. 대소문자를 가리지 않는다. 빈 query 면 빈 결과. */
export function searchItems(
  data: FinderData,
  query: string,
  boardLabel: (b: FinderBoard) => string,
): { folders: FinderFolder[]; boards: FinderBoard[] } {
  const q = query.trim().toLocaleLowerCase("ko");
  if (q === "") return { folders: [], boards: [] };
  return {
    folders: sortByName(data.folders.filter((f) => f.name.toLocaleLowerCase("ko").includes(q))),
    boards: sortBoards(data.boards.filter((b) => boardLabel(b).toLocaleLowerCase("ko").includes(q))),
  };
}

/** 캔버스 목록 정렬: 최근 연 순서 또는 이름 순. 기본 캔버스는 이름 순일 때만 맨 앞이다. */
export function sortBoardsBy(list: readonly FinderBoard[], by: "recent" | "name"): FinderBoard[] {
  return by === "recent"
    ? [...list].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    : sortBoards([...list]);
}

export type Ago =
  | { key: "justNow" }
  | { key: "minutes" | "hours" | "days"; count: number }
  | { key: "date"; month: number; day: number };

/** 「N분 전」 같은 지난 시간. 7일이 넘으면 날짜로. */
export function agoOf(at: number, now: number): Ago {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return { key: "justNow" };
  if (min < 60) return { key: "minutes", count: min };
  if (min < 60 * 24) return { key: "hours", count: Math.floor(min / 60) };
  if (min < 60 * 24 * 7) return { key: "days", count: Math.floor(min / (60 * 24)) };
  const d = new Date(at);
  return { key: "date", month: d.getMonth() + 1, day: d.getDate() };
}

function sortByName<T extends { name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

/** 기본 캔버스를 앞에, 나머지는 이름 순. */
function sortBoards<T extends FinderBoard>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const sa = a.id === SYSTEM_BOARD_ID || a.isSystem ? 0 : 1;
    const sb = b.id === SYSTEM_BOARD_ID || b.isSystem ? 0 : 1;
    return sa - sb || a.name.localeCompare(b.name, "ko");
  });
}
