import type { DocumentStore, Queryable } from "./documentStore.ts";
import type { McpBoardInfo, McpBoardSource } from "./mcp.ts";
import { MAX_SHARE_DEPTH } from "./membership.ts";

/** Boards `list_boards` shows; a member of more than this sees the first ones by name and is told the list was cut. */
export const MAX_LISTED_BOARDS = 200;

/** Postgres-backed board lookups for the MCP read tools. Snapshots come from the same store the sync server uses. */
export function createPostgresBoardSource(db: Queryable, store: Pick<DocumentStore, "fetch">): McpBoardSource {
  return {
    async listBoards(userId) {
      // Same rule as the membership check and server roleOf: a canvas's own member row, else the nearest
      // folder member row up its folder line. The line counts the board itself, so a shared folder reaches
      // canvases down to 31 folders deep (the shared folder included); the ids array also stops a parent cycle.
      // folderPath names only folders the caller can open: from the outermost shared folder down.
      const result = await db.query(
        `WITH RECURSIVE ftree(id, role, path, ids, depth) AS (
           SELECT f.id, fm.role, ARRAY[f.name], ARRAY[f.id], 1
             FROM folder_members fm JOIN folders f ON f.id = fm.folder_id WHERE fm.user_id = $1
           UNION ALL
           SELECT f.id, t.role, t.path || f.name, t.ids || f.id, t.depth + 1
             FROM folders f JOIN ftree t ON f.parent_id = t.id
            WHERE t.depth < $3 AND NOT f.id = ANY(t.ids)
         ),
         nearest AS (SELECT DISTINCT ON (id) id, role, depth FROM ftree ORDER BY id, depth),
         widest AS (SELECT DISTINCT ON (id) id, path FROM ftree ORDER BY id, depth DESC),
         reachable AS (
           SELECT b.id, b.name, b.folder_id, m.role, 0 AS rank
             FROM members m JOIN boards b ON b.id = m.board_id WHERE m.user_id = $1
           UNION ALL
           SELECT b.id, b.name, b.folder_id, n.role, n.depth
             FROM boards b JOIN nearest n ON b.folder_id = n.id
         )
         SELECT r.id, r.name, r.folder_id, r.role, w.path AS folder_path FROM (
           SELECT DISTINCT ON (id) id, name, folder_id, role FROM reachable ORDER BY id, rank
         ) r LEFT JOIN widest w ON w.id = r.folder_id
         ORDER BY r.name, r.id LIMIT $2`,
        // One more than shown, so the caller can tell that the list was cut.
        [userId, MAX_LISTED_BOARDS + 1, MAX_SHARE_DEPTH - 1],
      );
      // The query's ORDER BY name, id is the list order; nothing is re-sorted here.
      return result.rows.map((row): McpBoardInfo => ({
        id: String(row.id),
        name: String(row.name),
        folderId: typeof row.folder_id === "string" ? row.folder_id : null,
        folderPath: Array.isArray(row.folder_path) ? row.folder_path.map(String) : [],
        role: String(row.role),
      }));
    },
    fetchSnapshot: (boardId) => store.fetch(boardId),
    async fileNames(boardId) {
      const result = await db.query("SELECT id, name FROM files WHERE board_id = $1", [boardId]);
      return new Map(result.rows.map((row) => [String(row.id), String(row.name)]));
    },
  };
}
