import { getDB, type MossDB } from "./schema";
import { writeToBoardDoc } from "../ydoc/writeThrough";
import { deleteConnection, deleteNote, readConnections, readNotes } from "../ydoc/model";
import { transactLocal, UNTRACKED_ORIGIN } from "../ydoc/origin";

/**
 * finder-folders N2: Dexie v9 업그레이드가 미러에서 지운 파일함 카드를 원본 문서(Y.Doc)에서도 지운다.
 * 그 카드에 붙은 연결선도 함께 지운다. 대상은 `settings.folderDocCleanup`의 보드 id 다.
 * 끝낸 문서는 목록에서 빼고, 실패한 문서는 남겨 다음 부팅에 다시 한다. 다시 돌아도 결과가 같다.
 */
export async function cleanupBoardCardDocs(
  db: MossDB = getDB(),
): Promise<{ cleaned: string[]; failed: string[]; removedNotes: number }> {
  const settings = await db.settings.get("singleton");
  const pending = settings?.folderDocCleanup ?? [];
  if (pending.length === 0) return { cleaned: [], failed: [], removedNotes: 0 };

  const cleaned: string[] = [];
  const failed: string[] = [];
  let removedNotes = 0;
  for (const boardId of pending) {
    try {
      await writeToBoardDoc(
        boardId,
        (doc) => {
          const ids = new Set(readNotes(doc).filter((n) => n.kind === "board").map((n) => n.id));
          if (ids.size === 0) return;
          const conns = readConnections(doc).filter(
            (c) => ids.has(c.sourceNoteId) || ids.has(c.targetNoteId),
          );
          // 이전은 사용자 동작이 아니다 — cmd+z 기록에 넣지 않는다.
          transactLocal(
            doc,
            () => {
              for (const c of conns) deleteConnection(doc, c.id, UNTRACKED_ORIGIN);
              for (const id of ids) deleteNote(doc, id, UNTRACKED_ORIGIN);
            },
            UNTRACKED_ORIGIN,
          );
          removedNotes += ids.size;
        },
        { closeNow: true },
      );
      cleaned.push(boardId);
    } catch (err) {
      console.warn("[moss] 파일함 카드 문서 정리를 다음에 다시 합니다", boardId, err);
      failed.push(boardId);
    }
  }

  const done = new Set(cleaned);
  await db.transaction("rw", db.settings, async () => {
    const cur = await db.settings.get("singleton");
    if (!cur) return;
    await db.settings.put({
      ...cur,
      folderDocCleanup: (cur.folderDocCleanup ?? []).filter((id) => !done.has(id)),
    });
  });
  return { cleaned, failed, removedNotes };
}
