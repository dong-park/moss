/**
 * moss/140 — 옮기기를 시작하지 못하면(저장소·도착 문서를 못 엶) 실패를 알리고 카드는 출발에 그대로 있다.
 * 예전에는 던진 오류를 모바일 고르기가 삼켜 아무 안내가 없었다.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __trashIdleForTest } from "@/state/workspace";
import { getDB } from "@/state/db/schema";
import { useToasts } from "@/state/notifications";
import { useStorage } from "@/state/storage";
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
