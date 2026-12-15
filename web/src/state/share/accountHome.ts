/**
 * moss/160 — 계정 기본 캔버스.
 *
 * 기본 캔버스(시스템 보드)는 모든 기기·모든 계정이 같은 고정 id(`SYSTEM_BOARD_ID`)를 쓴다.
 * 그대로 서버에 올리면 다른 계정의 기본 캔버스와 행이 겹친다. 그래서 이 기기 안에서는 고정 id를
 * 그대로 쓰고, 서버(Ktor 보드 행·Hocuspocus 문서 이름·첨부 경로)와 만나는 자리에서만 계정마다
 * 정해진 id로 바꾼다. 같은 계정의 기기들은 같은 서버 id를 얻으므로 각자 쓴 기본 캔버스가 한
 * 문서로 합쳐진다(Yjs 합치기 — 메모가 겹쳐 보여도 된다, 결정 2026-12-15).
 *
 * 서버 id 는 계정 id 로 정해진다(무작위가 아님). 새 기기에서도 묻지 않고 같은 값을 얻는다.
 * 계정 id 가 UUID 가 아니면(시험 대역) 바꾸지 않는다.
 */
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { useAuth } from "@/state/auth";

/**
 * 계정 id(UUID)에 XOR 하는 고정 마스크. server `boards/AccountHome.kt` 와 같은 값이다.
 * 서버는 이 식을 거꾸로 풀어 자리의 주인을 알고, 남이 그 자리에 보드를 만들면 거절한다(moss/160 R2).
 * 버전 니블과 변형 비트가 0 이라 계정 id 의 UUID 꼴이 그대로 남는다.
 */
const MASK = "6d6f7373686f0d65206163636f756e74";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 계정의 기본 캔버스 서버 id. 같은 계정이면 어느 기기에서나 같다. 계정 id 가 UUID 가 아니면 null. */
export function accountHomeBoardId(userId: string): string | null {
  if (!UUID_RE.test(userId)) return null;
  const hex = userId.replace(/-/g, "").toLowerCase();
  let out = "";
  for (let i = 0; i < 32; i++) out += (parseInt(hex[i], 16) ^ parseInt(MASK[i], 16)).toString(16);
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

function currentUserId(): string | null {
  return useAuth.getState().user?.id ?? null;
}

/** 이 기기의 보드 id → 서버 id. 기본 캔버스만 바뀐다. 로그인 전이면 그대로다. */
export function toServerBoardId(boardId: string, userId: string | null = currentUserId()): string {
  if (boardId !== SYSTEM_BOARD_ID || !userId) return boardId;
  return accountHomeBoardId(userId) ?? boardId;
}

/** 서버 id → 이 기기의 보드 id. 이 계정의 기본 캔버스 서버 id 만 고정 id 로 돌린다. */
export function fromServerBoardId(boardId: string, userId: string | null = currentUserId()): string {
  if (!userId) return boardId;
  return boardId === accountHomeBoardId(userId) ? SYSTEM_BOARD_ID : boardId;
}
