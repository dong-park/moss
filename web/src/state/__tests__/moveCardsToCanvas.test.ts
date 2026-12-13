/**
 * finder-folders N8 — 카드를 탭이나 Finder 안 캔버스에 떨궈 그 캔버스로 옮긴다.
 *
 * - 메모 2장과 둘 사이 선을 옮기면 도착 캔버스에 둘과 선이 있고 출발 캔버스엔 없다.
 * - 남는 카드와 이어진 선은 끊는다.
 * - 도착 캔버스의 보이는 영역 가운데에 놓는다.
 * - cmd+z 한 번에 원래대로, 다시 실행하면 다시 옮겨진다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __trashIdleForTest, useWorkspace } from "@/state/workspace";
import { getDB } from "@/state/db/schema";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readConnection, readNote } from "@/state/ydoc/model";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { useToasts } from "@/state/notifications";
import { useShare } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import {
  addMemo,
  bootBoard,
  doc,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  sleep,
  teardown,
  um,
  waitFor,
  ws,
} from "@/components/workspace/__tests__/undoTestKit";

beforeEach(() => {
  setupNavigatorStorage();
});

afterEach(async () => {
  await __trashIdleForTest();
  await teardown();
});

async function connect(a: string, b: string): Promise<string> {
  const cid = ws().connectCards(a, "right", b, "left")!;
  await waitFor(
    async () => !!readConnection(doc(), cid) && !!(await getDB().connections.get(cid)),
    "준비 연결선",
  );
  return cid;
}

async function targetDoc(boardId: string) {
  const h = getOrOpenBoardDoc(boardId);
  await h.whenLoaded;
  return h.doc;
}

/** 출발 P(메모 A·B·C, 선 A→B·A→C)와 도착 Q를 만든다. 지금 보드는 P다. */
async function setup() {
  const q = await bootBoard("Q");
  const p = await ws().createBoard("P");
  const a = addMemo(0, 0);
  const b = addMemo(300, 0);
  const c = addMemo(0, 400);
  const ab = await connect(a, b);
  const ac = await connect(a, c);
  await readyCheck(p);
  return { p, q, a, b, c, ab, ac };
}

describe("moveCardsToCanvas", () => {
  it("메모 2장과 둘 사이 선을 옮기면 도착에 둘과 선이 있고 출발엔 없다 — 남는 카드와 이은 선은 끊는다", async () => {
    const { p, q, a, b, c, ab, ac } = await setup();

    const ok = await ws().moveCardsToCanvas([a, b], q);
    expect(ok).toBe(true);

    // 출발 캔버스: 문서·스토어에 A·B와 두 선이 없고 C는 남는다.
    expect(note(a)).toBeUndefined();
    expect(note(b)).toBeUndefined();
    expect(note(c)).toBeDefined();
    expect(readConnection(doc(), ab)).toBeUndefined();
    expect(readConnection(doc(), ac)).toBeUndefined();
    expect(ws().cards.map((x) => x.id)).toEqual([c]);
    expect(ws().connections).toEqual([]);

    // 도착 캔버스 문서: A·B와 A→B 선. 끊긴 A→C는 없다.
    const qd = await targetDoc(q);
    expect(readNote(qd, a)?.boardId).toBe(q);
    expect(readNote(qd, b)?.boardId).toBe(q);
    expect(readConnection(qd, ab)).toBeDefined();
    expect(readConnection(qd, ac)).toBeUndefined();

    // 미러: 메모는 도착 보드, 함께 간 선은 남고 끊긴 선은 지워진다.
    await waitFor(async () => (await getDB().notes.get(a))?.boardId === q, "A 미러");
    expect((await getDB().notes.get(b))?.boardId).toBe(q);
    expect(await getDB().connections.get(ab)).toBeDefined();
    expect(await getDB().connections.get(ac)).toBeUndefined();

    // 도착 캔버스를 열면 두 메모와 선이 그려진다.
    await ws().navigateToBoard(q);
    expect(ws().cards.map((x) => x.id).sort()).toEqual([a, b].sort());
    expect(ws().connections.map((x) => x.id)).toEqual([ab]);
    // 출발로 돌아가면 C만 있다.
    await ws().navigateToBoard(p);
    expect(ws().cards.map((x) => x.id)).toEqual([c]);
  });

  it("도착 캔버스의 보이는 영역 가운데에 서로의 배치를 지켜 놓는다", async () => {
    const { q, a, b } = await setup();
    const before = { a: note(a)!, b: note(b)! };
    const w = ws().cards.find((x) => x.id === b)!.width;
    const h = ws().cards.find((x) => x.id === b)!.height ?? 0;
    const ha = ws().cards.find((x) => x.id === a)!.height ?? 0;
    // Q를 화면 왼쪽 위가 world (1000, 2000)이고 배율 2인 상태로 본 적이 있다.
    useWorkspaceViewport(q, { x: -2000, y: -4000, scale: 2 });

    await ws().moveCardsToCanvas([a, b], q);
    const qd = await targetDoc(q);
    const na = readNote(qd, a)!;
    const nb = readNote(qd, b)!;
    // 서로의 배치는 그대로다.
    expect(nb.x - na.x).toBe(before.b.x - before.a.x);
    expect(nb.y - na.y).toBe(before.b.y - before.a.y);
    // 묶음 가운데 = 화면 가운데(world).
    const cx = 1000 + window.innerWidth / 2 / 2;
    const cy = 2000 + window.innerHeight / 2 / 2;
    const boxCx = (na.x + nb.x + w) / 2;
    const boxCy = (na.y + Math.max(na.y + ha, nb.y + h)) / 2;
    expect(Math.abs(boxCx - cx)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxCy - cy)).toBeLessThanOrEqual(1);
  });

  it("드래그 묶음 안에서 옮긴 것을 cmd+z 한 번에 되돌리고, 다시 실행하면 다시 옮긴다", async () => {
    const { p, q, a, b, c, ab, ac } = await setup();
    const posA = { x: note(a)!.x, y: note(a)!.y };

    // 화면 드래그처럼 — 묶음 안에서 끌다가 탭에 떨군다.
    const token = beginUndoGroup();
    ws().moveCard(a, 900, 900);
    await ws().moveCardsToCanvas([a, b], q);
    endUndoGroup(token);
    expect(um().undoStack.length).toBe(1);

    expect(pressUndo()).toBe(true);
    // 출발 캔버스에 두 메모와 두 선이 원래 자리로 돌아온다.
    expect(note(a)).toMatchObject(posA);
    expect(note(b)).toBeDefined();
    expect(readConnection(doc(), ab)).toBeDefined();
    expect(readConnection(doc(), ac)).toBeDefined();
    expect(ws().cards.map((x) => x.id).sort()).toEqual([a, b, c].sort());
    await waitFor(() => ws().connections.length === 2, "스토어 연결선");
    // 도착 캔버스에서는 사라진다.
    const qd = await targetDoc(q);
    await waitFor(() => !readNote(qd, a) && !readNote(qd, b) && !readConnection(qd, ab), "도착 비움");
    // 미러는 출발 보드로, 선 미러 둘 다 있다.
    await waitFor(async () => (await getDB().notes.get(a))?.boardId === p, "A 미러 되돌림");
    expect((await getDB().notes.get(b))?.boardId).toBe(p);
    await waitFor(async () => !!(await getDB().connections.get(ac)), "끊긴 선 미러 되살림");
    expect(await getDB().connections.get(ab)).toBeDefined();
    // 휴지통에 들어간 것은 없다.
    await __trashIdleForTest();
    expect(await getDB().trash.count()).toBe(0);

    // 다시 실행 — 다시 도착 캔버스로.
    expect(pressUndo(true)).toBe(true);
    expect(note(a)).toBeUndefined();
    expect(readConnection(doc(), ab)).toBeUndefined();
    await waitFor(() => !!readNote(qd, a) && !!readNote(qd, b) && !!readConnection(qd, ab), "도착 다시");
    expect(readConnection(qd, ac)).toBeUndefined();
    await __trashIdleForTest();
    await sleep(400); // 연결선 미러 디바운스
    await waitFor(async () => (await getDB().notes.get(a))?.boardId === q, "A 미러 다시");
    expect(await getDB().notes.get(b)).toBeDefined();
    expect(await getDB().connections.get(ab)).toBeDefined();
    expect(await getDB().connections.get(ac)).toBeUndefined();
    expect(await getDB().trash.count()).toBe(0);
  });

  it("판을 옮기면 그 판 위 메모도 함께 가고, 지금 캔버스로는 옮기지 않는다", async () => {
    const { p, q } = await setup();
    const frame = ws().addFrameAt(2000, 2000);
    const inside = addMemo(2050, 2100);
    ws().resolveMembership([inside]);
    await waitFor(() => note(inside)?.frameId === frame, "판 소속");

    expect(await ws().moveCardsToCanvas([frame], p)).toBe(false);
    expect(await ws().moveCardsToCanvas([frame], q)).toBe(true);
    const qd = await targetDoc(q);
    expect(readNote(qd, frame)).toBeDefined();
    expect(readNote(qd, inside)?.frameId).toBe(frame);
    expect(note(inside)).toBeUndefined();
  });
});

describe("moss/140 · 편집 권한과 실패", () => {
  afterEach(() => {
    resetShareStore();
    useToasts.getState().clear();
  });

  function setRole(boardId: string, info: Record<string, unknown>) {
    useShare.setState((s) => ({
      byBoard: { ...s.byBoard, [boardId]: { status: "shared", inviteToken: null, ...info } as never },
    }));
  }

  async function expectStayed(p: string, q: string, ids: string[]) {
    for (const id of ids) expect(note(id)).toBeDefined();
    expect(ws().cards.map((x) => x.id)).toEqual(expect.arrayContaining(ids));
    const qd = await targetDoc(q);
    for (const id of ids) expect(readNote(qd, id)).toBeUndefined();
    for (const id of ids) expect((await getDB().notes.get(id))?.boardId).toBe(p);
  }

  it("도착이 보기 권한만 있는 공유 캔버스면 옮기지 않고 출발에 그대로 두며 안내한다", async () => {
    const { p, q, a, b } = await setup();
    setRole(q, { role: "viewer" });

    expect(await ws().moveCardsToCanvas([a, b], q)).toBe(false);

    await expectStayed(p, q, [a, b]);
    expect(useToasts.getState().toasts.map((x) => x.title)).toContain("보기 권한만 있는 캔버스예요");
  });

  it("출발이 보기 전용(공유가 끊김)이어도 옮기지 않는다", async () => {
    const { p, q, a } = await setup();
    setRole(p, { status: "revoked" });

    expect(await ws().moveCardsToCanvas([a], q)).toBe(false);

    await expectStayed(p, q, [a]);
    expect(useToasts.getState().toasts.map((x) => x.title)).toContain("보기 권한만 있는 캔버스예요");
  });

  it("편집자로 공유된 캔버스로는 그대로 옮긴다", async () => {
    const { q, a } = await setup();
    setRole(q, { role: "editor" });
    expect(await ws().moveCardsToCanvas([a], q)).toBe(true);
    expect(note(a)).toBeUndefined();
    expect(useToasts.getState().toasts).toEqual([]);
  });
});

function useWorkspaceViewport(boardId: string, v: { x: number; y: number; scale: number }) {
  useWorkspace.setState({ viewportByBoard: { ...ws().viewportByBoard, [boardId]: v } });
}
