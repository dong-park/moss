/**
 * FEAT-collab-auth n8 — Ktor 보드 공유 API 클라이언트 (n4 계약).
 *
 * 로그인 안 한 경로에서 이 모듈의 함수를 아무도 호출하지 않으면 네트워크는 0건이다 (AC-1).
 * 모듈 로드 시점에 fetch하지 않는다.
 */
import { apiBaseUrl, AuthRequestError, type BoardSummary } from "@/state/auth";
import type { FolderSummary } from "@/state/auth/types";
import { readErrorBody } from "@/state/auth/api";
import type { BoardMember, BoardToken, ServerUsage } from "./types";
import { fromServerBoardId, toServerBoardId } from "./accountHome";

/** moss/160: 보드 경로 조각. 기본 캔버스는 계정 기본 캔버스 서버 id 로 바꾼다. */
function boardPath(boardId: string): string {
  return encodeURIComponent(toServerBoardId(boardId));
}

export interface ShareApi {
  /**
   * POST /boards/{id}/share — 이 보드만 서버에 올린다 (AC-4).
   * finder-folders N5: folderId 가 있으면 그 공유 폴더 안 캔버스로 넣거나 옮긴다.
   */
  share(boardId: string, name: string, accessToken: string, folderId?: string): Promise<BoardSummary>;
  /** POST /boards/{id}/token — Hocuspocus 접속용 보드 토큰 (AC-11). 멤버만. */
  boardToken(boardId: string, accessToken: string): Promise<BoardToken>;
  /** DELETE /boards/{id}/share — 소유자가 공유를 해제한다 (AC-13). */
  unshare(boardId: string, accessToken: string): Promise<void>;
  /** POST /boards/{id}/invites — 링크 재발급. 옛 토큰은 무효가 된다 (AC-6). */
  reissueInvite(boardId: string, accessToken: string): Promise<string>;
  /** DELETE /boards/{id}/members/{userId} — 편집자를 내보낸다 (AC-14). */
  removeMember(boardId: string, userId: string, accessToken: string): Promise<void>;
  /** GET /boards/{id}/members — 팝오버 멤버 목록. 멤버만 (n9). */
  members(boardId: string, accessToken: string): Promise<BoardMember[]>;
  /** GET /me/boards — 계정의 공유 보드 목록 (AC-17). */
  myBoards(accessToken: string): Promise<BoardSummary[]>;
  /** GET /me/usage — 저장 상한 확인. 새 보드를 만들기 전에 부른다 (T2). */
  usage(accessToken: string): Promise<ServerUsage>;
}

interface RequestInit_ {
  method: "GET" | "POST" | "DELETE";
  path: string;
  accessToken: string;
  body?: unknown;
}

async function request<T>({ method, path, accessToken, body }: RequestInit_): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${apiBaseUrl()}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    // 서버 문구("소유자만 링크를 만들 수 있어요")가 팝오버에 그대로 뜬다 — 없을 때만 기계 문구.
    const { code, message } = await readErrorBody(res);
    throw new AuthRequestError(message ?? `${method} ${path} ${res.status}`, res.status, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** moss/160: 서버가 돌려준 보드 요약의 id 를 이 기기 id 로 바꾼다(계정 기본 캔버스 → 고정 id). */
function localSummary(summary: BoardSummary): BoardSummary {
  const id = fromServerBoardId(summary.id);
  return id === summary.id ? summary : { ...summary, id };
}

export const realShareApi: ShareApi = {
  share: async (boardId, name, accessToken, folderId) =>
    localSummary(await request<BoardSummary>({
      method: "POST",
      path: `/boards/${boardPath(boardId)}/share`,
      accessToken,
      body: folderId ? { name, folderId } : { name },
    })),

  boardToken: (boardId, accessToken) =>
    request<BoardToken>({
      method: "POST",
      path: `/boards/${boardPath(boardId)}/token`,
      accessToken,
    }),

  unshare: (boardId, accessToken) =>
    request<void>({ method: "DELETE", path: `/boards/${boardPath(boardId)}/share`, accessToken }),

  reissueInvite: async (boardId, accessToken) => {
    const res = await request<{ inviteToken: string }>({
      method: "POST",
      path: `/boards/${boardPath(boardId)}/invites`,
      accessToken,
    });
    return res.inviteToken;
  },

  removeMember: (boardId, userId, accessToken) =>
    request<void>({
      method: "DELETE",
      path: `/boards/${boardPath(boardId)}/members/${encodeURIComponent(userId)}`,
      accessToken,
    }),

  members: (boardId, accessToken) =>
    request<BoardMember[]>({
      method: "GET",
      path: `/boards/${boardPath(boardId)}/members`,
      accessToken,
    }),

  myBoards: async (accessToken) =>
    (await request<BoardSummary[]>({ method: "GET", path: "/me/boards", accessToken })).map(localSummary),

  usage: (accessToken) => request<ServerUsage>({ method: "GET", path: "/me/usage", accessToken }),
};

/**
 * finder-folders N5: 공유 폴더 API (server FolderRoutes). ShareApi 와 따로 둔다 —
 * 보드 공유만 쓰는 곳과 그 테스트 대역은 바뀌지 않는다.
 */
export interface FolderApi {
  /** GET /me/folders — 이 계정이 볼 수 있는 공유 폴더 전부(내가 연 것 포함). */
  myFolders(accessToken: string): Promise<FolderSummary[]>;
  /**
   * POST /folders/{id}/share — parentId 가 없으면 공유 꼭대기로 연다(소유자만).
   * 있으면 그 공유 폴더 안에 넣거나 옮긴다(폴더 줄 멤버면 편집자도).
   */
  shareFolder(folderId: string, name: string, accessToken: string, parentId?: string): Promise<FolderSummary>;
  /** DELETE /folders/{id}/share — 서버가 아래 폴더·캔버스까지 지운다. */
  unshareFolder(folderId: string, accessToken: string): Promise<void>;
  /** POST /folders/{id}/invites — 공유 꼭대기의 초대 링크를 (다시) 만든다. */
  reissueFolderInvite(folderId: string, accessToken: string): Promise<string>;
}

export const realFolderApi: FolderApi = {
  myFolders: (accessToken) =>
    request<FolderSummary[]>({ method: "GET", path: "/me/folders", accessToken }),

  shareFolder: (folderId, name, accessToken, parentId) =>
    request<FolderSummary>({
      method: "POST",
      path: `/folders/${encodeURIComponent(folderId)}/share`,
      accessToken,
      body: parentId ? { name, parentId } : { name },
    }),

  unshareFolder: (folderId, accessToken) =>
    request<void>({ method: "DELETE", path: `/folders/${encodeURIComponent(folderId)}/share`, accessToken }),

  reissueFolderInvite: async (folderId, accessToken) => {
    const res = await request<{ inviteToken: string }>({
      method: "POST",
      path: `/folders/${encodeURIComponent(folderId)}/invites`,
      accessToken,
    });
    return res.inviteToken;
  },
};
