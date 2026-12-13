/**
 * finder-folders N9 — 캔버스 위 파일함 카드가 없어졌다(옛 subcanvas.test.ts 를 대신한다).
 *
 * 폴더는 Finder 안에만 있다. 옛 파일함 카드 행(kind "board")은 N2 마이그레이션이 지우지만, 다른
 * 기기의 옛 문서나 옛 백업에서 들어와도 캔버스에 싣지 않는다. 파일함으로 드나들던 동작
 * (만들기·들어가기·Esc 로 올라가기·넣기·꺼내기)은 스토어에 없다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useWorkspace, SYSTEM_BOARD_ID, isLegacyBoardNote } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, type Note } from "@/state/db/schema";
import { getActiveBoardDoc, getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { notesMap, noteToYMap, putNote, readNote } from "@/state/ydoc/model";
import { dispatchOp } from "@/state/bridge/mossBridge";
import {
  setupNavigatorStorage,
  sleep,
  teardown,
  waitFor,
  ws,
} from "@/components/workspace/__tests__/undoTestKit";

beforeEach(() => setupNavigatorStorage());
afterEach(() => teardown());

const note = (id: string, kind: Note["kind"], boardId: string = SYSTEM_BOARD_ID): Note => ({
  id,
  boardId,
  kind,
  x: 0,
  y: 0,
  width: 200,
  rotation: 0,
  content: kind === "board" ? JSON.stringify({ __moss_subcanvas_v1__: true, boardRef: "old-child" }) : "메모",
  aiOptOut: false,
  createdAt: 1,
  updatedAt: 1,
  lastVisitedAt: 1,
});

describe("옛 파일함 카드 행은 캔버스에 싣지 않는다", () => {
  it("isLegacyBoardNote 는 kind board 만 옛 파일함 카드로 본다", () => {
    expect(isLegacyBoardNote({ kind: "board" })).toBe(true);
    expect(isLegacyBoardNote({ kind: "text" })).toBe(false);
    expect(isLegacyBoardNote({ kind: "frame" })).toBe(false);
  });

  it("보드를 열 때 문서에 남은 파일함 카드는 빼고 메모만 싣는다", async () => {
    await useStorage.getState().init();
    const handle = getOrOpenBoardDoc(SYSTEM_BOARD_ID);
    await handle.whenLoaded;
    putNote(handle.doc, note("memo", "text"));
    putNote(handle.doc, note("old-funnel", "board"));

    await ws().loadFromStorage();

    expect(ws().cards.map((c) => c.id)).toEqual(["memo"]);
  });

  it("다른 기기가 문서에 파일함 카드를 써도 캔버스에 나타나지 않는다", async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
    const doc = getActiveBoardDoc()!.doc;

    doc.transact(() => {
      notesMap(doc).set("remote-memo", noteToYMap(note("remote-memo", "text")));
      notesMap(doc).set("remote-funnel", noteToYMap(note("remote-funnel", "board")));
    }, { kind: "remote" });
    await waitFor(() => ws().cards.some((c) => c.id === "remote-memo"), "원격 메모");

    expect(ws().cards.map((c) => c.id)).toEqual(["remote-memo"]);
    // 문서 원본은 건드리지 않는다 — 지우는 것은 N2 문서 정리의 몫이다.
    expect(readNote(doc, "remote-funnel")).toBeDefined();
  });

  it("브리지 notes.list·notes.get 도 다른 보드의 옛 파일함 카드를 돌려주지 않는다", async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
    const other = await ws().createBoard("다른 캔버스");
    await ws().setCurrentBoard(SYSTEM_BOARD_ID);
    await getDB().notes.bulkPut([note("m-other", "text", other), note("f-other", "board", other)]);

    const listed = (await dispatchOp("notes.list", { boardId: other })) as { id: string }[];
    expect(listed.map((n) => n.id)).toEqual(["m-other"]);
    await expect(dispatchOp("notes.get", { id: "f-other" })).rejects.toThrow("카드를 찾을 수 없습니다");
  });
});

describe("파일함으로 드나들던 동작은 스토어에 없다", () => {
  it("만들기·들어가기·올라가기·넣기·꺼내기·브레드크럼 액션이 없다", () => {
    const state = ws() as unknown as Record<string, unknown>;
    for (const name of [
      "createSubcanvas",
      "createSubcanvasAtViewportCenter",
      "enterSubcanvas",
      "goToParent",
      "getBreadcrumb",
      "moveCardToSubcanvas",
      "moveCardToBoard",
      "refreshSubcanvasCounts",
      "subcanvasCounts",
      "dropTargetFunnelId",
      "dropTargetCrumbId",
      "pendingSubcanvasUndo",
    ]) {
      expect(state[name], name).toBeUndefined();
    }
  });

  it("복제(⌘C → ⌘V)는 모든 카드를 복제한다 — 건너뛰는 종류가 없다", async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
    const memo = ws().addCardAt("text", 0, 0);
    const frame = ws().addFrameAt(500, 0);
    const source = ws().cards.filter((c) => c.id === memo || c.id === frame);

    const copies = ws().duplicateCards(source, 20, 20);

    expect(copies).toHaveLength(2);
  });
});

/* 회귀(옛 moveCardTo* 경쟁에서 옮겨 옴): 드래그 중 moveCard가 예약한 300ms 디바운스 저장이 다른
 * 캔버스로 옮긴 카드의 boardId를 옛 보드로 덮어쓰면 새로고침 때 카드가 원래 캔버스에 되살아난다.
 * 남은 캔버스 이동(새 캔버스로 올리기)도 saveNote 전에 대기 저장을 확정해야 한다. */
describe("새 캔버스로 올리기와 디바운스 persist 경쟁 (회귀)", () => {
  it("moveCard 직후 promoteCardToNewBoard — 늦은 디바운스가 boardId를 되돌리지 않는다", async () => {
    await useStorage.getState().init();
    await ws().loadFromStorage();
    const id = ws().addCardAt("text", 10, 10);
    useWorkspace.setState({ editingId: null, selectedIds: [] });
    await waitFor(async () => !!(await getDB().notes.get(id)), "메모 미러");

    // 드래그: moveCard가 지금 보드로 디바운스 저장 예약.
    ws().moveCard(id, 220, 330);
    // 놓기 대신 새 캔버스로 올린다 — 즉시 이동 저장.
    const target = await ws().promoteCardToNewBoard(id, "새 캔버스");
    // 예약된 디바운스가 발화할 시간을 충분히 준다.
    await sleep(350);

    const row = await getDB().notes.get(id);
    expect(row?.boardId).toBe(target); // 옛 보드로 되돌아가지 않는다.
    expect(row?.x).toBe(220); // 대기 중이던 좌표 편집은 보존된다(flush).
    expect(row?.y).toBe(330);
  });
});
