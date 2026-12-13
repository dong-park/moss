import { getDB, type MossDB } from "./schema";
import { openBoardDoc } from "../ydoc/doc";
import { deleteConnection, deleteNote, readConnections, readNotes } from "../ydoc/model";
import { transactLocal, UNTRACKED_ORIGIN } from "../ydoc/origin";
import type * as Y from "yjs";

/** 문서에서 지울 파일함 카드 id 와 그 카드에 닿은 연결선 id. */
function targets(doc: Y.Doc, removedNoteIds: ReadonlySet<string>) {
  const noteIds = readNotes(doc)
    .filter((n) => n.kind === "board")
    .map((n) => n.id);
  const gone = new Set([...removedNoteIds, ...noteIds]);
  // 연결선은 시작 메모의 문서에 산다 — 다른 캔버스의 파일함 카드를 가리키는 선도 지운다.
  const connIds = readConnections(doc)
    .filter((c) => gone.has(c.sourceNoteId) || gone.has(c.targetNoteId))
    .map((c) => c.id);
  return { noteIds, connIds };
}

/**
 * finder-folders N2: Dexie v9 업그레이드가 미러에서 지운 파일함 카드를 원본 문서(Y.Doc)에서도 지운다.
 * 그 카드에 붙은 연결선도 함께 지운다. 대상은 `settings.folderDocCleanup`의 보드 id 다.
 *
 * 쓴 뒤 닫아 IndexedDB 저장을 기다리고, 다시 열어 남은 것이 없는지 확인한 문서만 목록에서 뺀다.
 * 실패한 문서는 남겨 다음 부팅에 다시 한다. 다시 돌아도 결과가 같다.
 */
export async function cleanupBoardCardDocs(
  db: MossDB = getDB(),
): Promise<{ cleaned: string[]; failed: string[]; removedNotes: number }> {
  const settings = await db.settings.get("singleton");
  const pending = settings?.folderDocCleanup ?? [];
  if (pending.length === 0) return { cleaned: [], failed: [], removedNotes: 0 };
  const removedIds = new Set(settings?.folderRemovedNoteIds ?? []);

  const cleaned: string[] = [];
  const failed: string[] = [];
  let removedNotes = 0;
  for (const boardId of pending) {
    try {
      const handle = openBoardDoc(boardId);
      let count = 0;
      try {
        await handle.whenLoaded;
        const { noteIds, connIds } = targets(handle.doc, removedIds);
        if (noteIds.length > 0 || connIds.length > 0) {
          // 이전은 사용자 동작이 아니다 — cmd+z 기록에 넣지 않는다.
          transactLocal(
            handle.doc,
            () => {
              for (const id of connIds) deleteConnection(handle.doc, id, UNTRACKED_ORIGIN);
              for (const id of noteIds) deleteNote(handle.doc, id, UNTRACKED_ORIGIN);
            },
            UNTRACKED_ORIGIN,
          );
        }
        count = noteIds.length;
      } finally {
        // destroy 는 IndexedDB 쓰기가 끝나길 기다리고, 실패하면 던진다.
        await handle.destroy();
      }
      const verify = openBoardDoc(boardId);
      try {
        await verify.whenLoaded;
        const left = targets(verify.doc, removedIds);
        if (left.noteIds.length > 0 || left.connIds.length > 0) {
          throw new Error(`파일함 카드 정리 영속 확인 실패: ${boardId}`);
        }
      } finally {
        await verify.destroy();
      }
      removedNotes += count;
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
    const rest = (cur.folderDocCleanup ?? []).filter((id) => !done.has(id));
    await db.settings.put({
      ...cur,
      folderDocCleanup: rest,
      folderRemovedNoteIds: rest.length > 0 ? cur.folderRemovedNoteIds : [],
    });
  });
  return { cleaned, failed, removedNotes };
}
