/** Ktor `/auth/*` 응답의 사용자 표현. */
export interface AuthUser {
  id: string;
  name: string;
  avatar: string | null;
}

/** IndexedDB에 보관하는 로그인 세션. */
export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

/** Ktor 보드 표현 (BoardDto). */
export interface BoardSummary {
  id: string;
  name: string;
  role: "owner" | "editor";
  ownerName: string;
  /** finder-folders N5: 공유 폴더 안 캔버스면 그 폴더 id. 따로 공유한 캔버스면 없다. */
  folderId?: string | null;
  /** N11: 초대 수락 응답은 폴더일 수 있다(서버 BoardDto·FolderDto 의 kind). */
  kind?: "board" | "folder";
}

/** finder-folders N5: Ktor 폴더 표현 (FolderDto, `GET /me/folders`). */
export interface FolderSummary {
  id: string;
  name: string;
  role: "owner" | "editor";
  /** 공유 꼭대기 폴더를 연 사람 이름. 공유받은 폴더 옆에 붙는다. */
  ownerName: string;
  /** 공유 폴더 안 폴더면 부모 폴더 id. 공유 꼭대기면 null. */
  parentId?: string | null;
}

/** 무인증 초대 미리보기 (POST /invites/preview) — 카드 표시용 이름만. */
export interface InvitePreview {
  boardName: string;
  ownerName: string;
}
