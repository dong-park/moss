/**
 * 펼친 편집기가 덮어쓴 남의 본문을 휴지통에 메모 한 장으로 남긴다.
 *
 * 본문은 한 칸이라 나중에 쓴 쪽이 이긴다(FEAT-collab-auth §14). 아직 안 내보낸 내 글이 있는
 * 동안 남의 본문이 도착하면 그 본문이 덮인다. copyId는 창을 한 번 펼친 동안 하나다 — 같은
 * 행을 최신 본문으로 갱신해서, 둘이 동시에 쳐도 사본은 한 장이다.
 */
import { t } from "@/i18n";
import { newBoardId } from "./boardIds";
import { getDB, type Note } from "./db/schema";
import { useToasts } from "./notifications";
import { enqueueTrashJob } from "./undoTrash";
import { useWorkspace } from "./workspace";
import { getActiveBoardDoc } from "./ydoc/activeDoc";
import { readNote } from "./ydoc/model";

/** 복구한 사본이 원래 메모를 가리지 않게 비켜 놓는 거리. */
const COPY_OFFSET = 24;

export function keepOverwrittenBody(cardId: string, copyId: string, body: string): void {
  const doc = getActiveBoardDoc()?.doc;
  const source = doc && readNote(doc, cardId);
  if (!doc || !source) return;
  const now = Date.now();
  const copy: Note = {
    ...source,
    // 다른 탭에서 벌써 복구한 사본은 살아 있는 메모다 — 그 id로 휴지통 행을 만들지 않는다.
    id: readNote(doc, copyId) ? newBoardId() : copyId,
    content: body,
    overlay: undefined,
    x: source.x + COPY_OFFSET,
    y: source.y + COPY_OFFSET,
    updatedAt: now,
    lastVisitedAt: now,
  };
  void enqueueTrashJob(async () => {
    const db = getDB();
    const first = await db.transaction("rw", [db.trash, db.boards], async () => {
      const known = await db.trash.get(copy.id);
      const board = copy.boardId === null ? undefined : await db.boards.get(copy.boardId);
      await db.trash.put({ id: copy.id, note: copy, boardName: board?.name ?? null, deletedAt: now });
      return !known;
    });
    if (first) {
      useToasts.getState().push({ tone: "calm", title: t("workspace.memoEditor.overwrittenKept"), duration: 5000 });
    }
    void useWorkspace.getState().refreshTrashCount();
  });
}
