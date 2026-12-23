import * as Y from "yjs";
import { boardDocName } from "@/state/ydoc/doc";

/**
 * 저장된 보드 문서를 읽기만 한다. 앱의 문서 여는 길은 열 때 기록을 덧붙이므로, 옛 주소의 자료를 그대로
 * 두고 새 주소에서 정말 저장됐는지 확인하는 데는 이 함수를 쓴다. 문서가 없으면 null 이고 만들지 않는다.
 */
export function readStoredBoardUpdate(boardId: string): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(boardDocName(boardId));
    let absent = false;
    open.onupgradeneeded = () => {
      absent = true;
      open.transaction?.abort();
    };
    open.onerror = () => (absent ? resolve(null) : reject(open.error));
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("updates")) {
        db.close();
        resolve(null);
        return;
      }
      const all = db.transaction("updates", "readonly").objectStore("updates").getAll();
      all.onerror = () => {
        db.close();
        reject(all.error);
      };
      all.onsuccess = () => {
        db.close();
        const updates = (all.result as (Uint8Array | ArrayBuffer)[]).map((u) =>
          u instanceof Uint8Array ? u : new Uint8Array(u),
        );
        resolve(updates.length > 0 ? Y.mergeUpdates(updates) : null);
      };
    };
  });
}

/** `have`가 `want`의 변경과 삭제를 모두 담고 있는가. */
export function coversUpdate(have: Uint8Array | null, want: Uint8Array): boolean {
  const doc = new Y.Doc();
  if (have) Y.applyUpdate(doc, have);
  let changed = false;
  doc.on("update", () => {
    changed = true;
  });
  Y.applyUpdate(doc, want);
  doc.destroy();
  return !changed;
}
