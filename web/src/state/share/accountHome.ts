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
 */
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { useAuth } from "@/state/auth";

const NAMESPACE = "moss-account-home:";

/** 32비트 해시 한 줄(FNV-1a 뒤 murmur 마무리). 씨앗을 바꿔 네 줄을 이어 128비트를 만든다. */
function lane(input: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 계정의 기본 캔버스 서버 id. 같은 계정이면 어느 기기에서나 같다. UUID 꼴(v4 표기)이다. */
export function accountHomeBoardId(userId: string): string {
  const input = NAMESPACE + userId;
  const words = [0x9e3779b9, 0x7f4a7c15, 0x94d049bb, 0xbf58476d].map((seed) => lane(input, seed));
  const bytes: number[] = [];
  for (const w of words) bytes.push((w >>> 24) & 0xff, (w >>> 16) & 0xff, (w >>> 8) & 0xff, w & 0xff);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function currentUserId(): string | null {
  return useAuth.getState().user?.id ?? null;
}

/** 이 기기의 보드 id → 서버 id. 기본 캔버스만 바뀐다. 로그인 전이면 그대로다. */
export function toServerBoardId(boardId: string, userId: string | null = currentUserId()): string {
  if (boardId !== SYSTEM_BOARD_ID || !userId) return boardId;
  return accountHomeBoardId(userId);
}

/** 서버 id → 이 기기의 보드 id. 이 계정의 기본 캔버스 서버 id 만 고정 id 로 돌린다. */
export function fromServerBoardId(boardId: string, userId: string | null = currentUserId()): string {
  if (!userId) return boardId;
  return boardId === accountHomeBoardId(userId) ? SYSTEM_BOARD_ID : boardId;
}
