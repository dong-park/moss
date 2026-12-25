import { isBoardId, isUuid } from "./auth.ts";
import type { Queryable } from "./documentStore.ts";
import type { BoardExists } from "./guardedStore.ts";

/**
 * Re-checks membership on every connection (n4 review security P1, brief
 * implementation note). A board token is a 1h stateless JWT, so a removed
 * editor could otherwise reconnect with a token they kept (AC-14).
 */
/** Steps the share line may climb, the board itself included. Same as server `BoardRepository.MAX_DEPTH`. */
export const MAX_SHARE_DEPTH = 32;

export type MembershipChecker = (boardId: string, userId: string) => Promise<boolean>;

export function createPostgresMembership(db: Queryable): MembershipChecker {
  return async (boardId, userId) => {
    if (!isBoardId(boardId) || !isUuid(userId)) return false;
    // 정지된 계정은 정지 전에 받은 보드 토큰(1시간)으로도 다시 붙지 못한다 (V14).
    // server roleOf와 같은 규칙 (spec/finder-folders.md 권한 판정): 그 보드의 멤버 행 → 없으면
    // folder_id부터 폴더 부모 줄을 올라가며 만나는 폴더 멤버 행. 보드까지 포함해 깊이 32에서 끊는다.
    // 보드 한 단계 + 폴더 31개(캔버스의 폴더와 조상 30개)라서 사이클이 생겨도 멈춘다.
    const result = await db.query(
      `WITH RECURSIVE chain(id, depth) AS (
         SELECT folder_id, 1 FROM boards WHERE id = $1 AND folder_id IS NOT NULL
         UNION ALL
         SELECT f.parent_id, c.depth + 1 FROM folders f
           JOIN chain c ON f.id = c.id WHERE f.parent_id IS NOT NULL AND c.depth < $3
       )
       SELECT 1 FROM (
         SELECT 1 FROM members WHERE board_id = $1 AND user_id = $2
         UNION ALL
         SELECT 1 FROM folder_members fm JOIN chain c ON fm.folder_id = c.id WHERE fm.user_id = $2
       ) allowed
       WHERE NOT EXISTS (SELECT 1 FROM user_suspensions WHERE user_id = $2)
       LIMIT 1`,
      [boardId, userId, MAX_SHARE_DEPTH - 1],
    );
    return result.rows.length > 0;
  };
}

/**
 * Board liveness, checked at store time instead of keeping a process-local
 * revocation registry: n4 deletes the `boards` row when the owner revokes a
 * share, so an absent row means "drop this snapshot" (spec §7).
 */
export function createPostgresBoardExists(db: Queryable): BoardExists {
  return async (boardId) => {
    if (!isBoardId(boardId)) return false;
    const result = await db.query("SELECT 1 FROM boards WHERE id = $1 LIMIT 1", [boardId]);
    return result.rows.length > 0;
  };
}
