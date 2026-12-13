/**
 * moss/140 — 옮기기를 시작하지 못하면(저장소·도착 문서를 못 엶) 실패를 알리고 카드는 출발에 그대로 있다.
 * 예전에는 던진 오류를 모바일 고르기가 삼켜 아무 안내가 없었다.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __trashIdleForTest } from "@/state/workspace";
import { getDB } from "@/state/db/schema";
import { useToasts } from "@/state/notifications";
import { useStorage } from "@/state/storage";
import { useShare } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readNote } from "@/state/ydoc/model";
import { addMemo, bootBoard, note, readyCheck, setupNavigatorStorage, teardown, ws } from "@/components/workspace/__tests__/undoTestKit";

beforeEach(() => {
  setupNavigatorStorage();
});
afterEach(async () => {
  useToasts.getState().clear();
  vi.restoreAllMocks();
  await __trashIdleForTest();
  await teardown();
});

it("옮기기를 시작하지 못하면 알림을 띄우고 카드는 출발에 남는다", async () => {
  const q = await bootBoard("Q");
  const p = await ws().createBoard("P");
  const a = addMemo(0, 0);
  await readyCheck(p);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const storage = useStorage.getState();
  // 저장소가 닫혀 다시 여는 데 실패했다 — 아무것도 쓰기 전이다.
  useStorage.setState({ initialized: false, init: () => Promise.reject(new Error("저장소를 못 열었다")) });
  let result: boolean;
  try {
    result = await ws().moveCardsToCanvas([a], q);
  } finally {
    useStorage.setState({ initialized: storage.initialized, init: storage.init });
  }

  expect(result).toBe(false);
  expect(note(a)).toBeDefined();
  expect(ws().cards.map((c) => c.id)).toContain(a);
  expect((await getDB().notes.get(a))?.boardId).toBe(p);
  expect(useToasts.getState().toasts.map((t) => t.title)).toContain("카드를 옮기지 못했어요. 카드는 그대로 있어요");
});

it("기다리는 동안 도착 권한이 끊기면 쓰기 전에 멈추고 카드는 출발에 남는다", async () => {
  const q = await bootBoard("Q");
  const p = await ws().createBoard("P");
  const a = addMemo(0, 0);
  await readyCheck(p);
  const storage = useStorage.getState();
  // 저장소를 다시 여는 동안 공유가 끊긴다.
  useStorage.setState({
    initialized: false,
    init: async () => {
      useShare.setState({ byBoard: { [q]: { status: "revoked", inviteToken: null } } });
      useStorage.setState({ initialized: true });
    },
  });
  let result: boolean;
  try {
    result = await ws().moveCardsToCanvas([a], q);
  } finally {
    useStorage.setState({ initialized: storage.initialized, init: storage.init });
    resetShareStore();
  }

  expect(result).toBe(false);
  expect(note(a)).toBeDefined();
  const h = getOrOpenBoardDoc(q);
  await h.whenLoaded;
  expect(readNote(h.doc, a)).toBeUndefined();
  expect(useToasts.getState().toasts.map((t) => t.title)).toContain("보기 권한만 있는 캔버스예요");
});

it("문서 이동 뒤 미러 쓰기가 실패해도 옮긴 것으로 끝내고 「그대로 있어요」라고 하지 않는다", async () => {
  const q = await bootBoard("Q");
  const p = await ws().createBoard("P");
  const a = addMemo(0, 0);
  await readyCheck(p);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const storage = useStorage.getState();
  useStorage.setState({ saveNote: () => Promise.reject(new Error("미러 실패")) });
  let result: boolean;
  try {
    result = await ws().moveCardsToCanvas([a], q);
  } finally {
    useStorage.setState({ saveNote: storage.saveNote });
  }

  expect(result).toBe(true);
  const h = getOrOpenBoardDoc(q);
  await h.whenLoaded;
  expect(readNote(h.doc, a)).toBeDefined();
  expect(useToasts.getState().toasts).toEqual([]);
});
