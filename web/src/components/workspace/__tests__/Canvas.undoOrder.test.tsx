/**
 * 아이패드 되돌리기 — 글씨와 카드의 ⌘Z가 한 시간 순서로 움직인다(wall-marker D9 변경).
 * 실제 Canvas의 포인터·키 처리기와 보드 문서를 탄다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import * as Y from "yjs";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { useWorkspace } from "@/state/workspace";
import { parseStrokes, serializeStrokes } from "@/state/cardContent";
import { readStrokes, strokeToYMap } from "@/state/ydoc/model";
import { beginUndoGroup, endUndoGroup } from "@/state/ydoc/undo";
import { __resetPenInputForTest } from "@/state/marker/penInput";
import { addMemo, bootBoard, card, doc, readyCheck, setupNavigatorStorage, teardown, ws } from "./undoTestKit";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({ value }: { value: string }) => <div data-testid="inline-editor">{value}</div>,
  ExpandedMarkdownEditor: (props: { value: string }) => <div>{props.value}</div>,
}));

const size = { w: window.innerWidth, h: window.innerHeight };
beforeEach(() => {
  setupNavigatorStorage();
  Object.assign(window, { innerWidth: 1194, innerHeight: 834 });
});
afterEach(async () => {
  await teardown();
  useWorkspace.setState({ heldTool: null, wallStrokes: [], markerUndoStack: [], markerRedoStack: [] });
  __resetPenInputForTest();
  Object.assign(window, { innerWidth: size.w, innerHeight: size.h });
});

async function mount() {
  const { container } = render(<I18nProvider locale="ko"><Canvas /></I18nProvider>);
  await act(async () => { await Promise.resolve(); });
  act(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } }));
  return container.querySelector<HTMLElement>('[data-canvas-root="true"]')!;
}

function pen(root: HTMLElement, from: [number, number], to: [number, number]) {
  const at = (type: "pointerDown" | "pointerMove" | "pointerUp", [x, y]: [number, number]) => {
    const e = new MouseEvent(type.toLowerCase(), { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerUp" ? 0 : 1 });
    Object.defineProperties(e, { pointerId: { value: 7 }, pointerType: { value: "pen" } });
    act(() => { root.dispatchEvent(e); });
  };
  at("pointerDown", from);
  at("pointerMove", [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
  at("pointerMove", to);
  at("pointerUp", to);
}

const key = (shift = false) => act(() => { fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true, shiftKey: shift }); });
const ink = (id: string, x: number) => ({ id, points: [{ x, y: 10 }, { x: x + 20, y: 30 }], color: "red" as const, width: "thin" as const });
/** 카드 위에 획 하나를 더 쓴다. */
const writeOn = (cardId: string, strokeId: string, x = 10) =>
  act(() => ws().setOverlay(cardId, serializeStrokes([...parseStrokes(card(cardId).overlay ?? ""), ink(strokeId, x)])));
const move = (id: string, dx: number, dy: number) => act(() => {
  // 실제 끌기처럼 처음부터 놓을 때까지 한 묶음이다.
  ws().selectOne(id);
  const group = beginUndoGroup();
  ws().moveSelectedBy(dx, dy);
  ws().commitMove([id]);
  endUndoGroup(group);
  ws().selectOne(null);
});
const edit = (id: string, content: string) => act(() => {
  ws().setEditing(id);
  ws().setContent(id, content);
  ws().setEditing(null);
});
/** 화면에 보이는 것 — 카드 자리·글·카드 위 글씨와 벽 글씨. */
const scene = () => ({
  cards: ws().cards.map((c) => ({ id: c.id, x: c.x, y: c.y, content: c.content, ink: parseStrokes(c.overlay ?? "").map((s) => s.id) })),
  wall: ws().wallStrokes.map((s) => ({ id: s.id, points: s.points, color: s.color, frameId: s.frameId })),
});

async function setup() {
  const board = await bootBoard();
  const frame = ws().addFrameAt(100, 100)!;
  const memo = addMemo(700, 100);
  const photo = ws().addCardAt("photo" as never, 700, 500);
  useWorkspace.setState({ editingId: null, selectedIds: [] });
  const f = card(frame);
  await readyCheck(board);
  useWorkspace.setState({ markerUndoStack: [], markerRedoStack: [] });
  return { root: await mount(), frame, memo, photo, f };
}

describe("⌘Z는 글씨와 카드를 한 시간 순서로 되돌린다", () => {
  for (const held of ["맨 펜", "지우개를 든 채"] as const) {
    it(`${held}: 여섯 가지 일이 거꾸로 하나씩 돌아오고 ⇧⌘Z로 다시 온다`, async () => {
      const { root, frame, memo, photo, f } = await setup();
      const y = f.y + 60;
      const steps: (() => void)[] = [
        () => pen(root, [f.x + 40, y], [f.x + 200, y]), // 영역 위 글씨
        () => move(frame, 30, 20), // 영역이 글씨를 데리고 간다
        () => writeOn(memo, "on-memo"),
        () => edit(memo, "고친 글"),
        () => writeOn(photo, "on-photo"),
        () => { // 지우개가 획을 둘로 나눈다
          act(() => ws().holdCloth());
          pen(root, [f.x + 145, y + 20], [f.x + 155, y + 20]);
          act(() => ws().releaseTool());
        },
      ];
      const seen = [scene()];
      for (const step of steps) { step(); seen.push(scene()); }
      expect(seen[1].wall).toHaveLength(1);
      expect(seen[2].wall[0].points[0].x).toBe(seen[1].wall[0].points[0].x + 30);
      expect(seen[6].wall).toHaveLength(2);
      if (held !== "맨 펜") act(() => ws().holdCloth());
      for (let i = 5; i >= 0; i--) { key(); expect(scene(), `되돌리기 ${6 - i}번`).toEqual(seen[i]); }
      for (let i = 1; i <= 6; i++) { key(true); expect(scene(), `다시 하기 ${i}번`).toEqual(seen[i]); }
      for (let i = 5; i >= 0; i--) { key(); expect(scene(), `두 번째 되돌리기 ${6 - i}번`).toEqual(seen[i]); }
    });
  }

  it("벽 글씨를 쓰고 지운 뒤에도 그 앞에 옮긴 자리까지 차례로 돌아간다", async () => {
    const { root } = await setup();
    pen(root, [300, 700], [460, 700]);
    const first = scene();
    act(() => ws().moveWallStrokes([ws().wallStrokes[0].id], 40, 0));
    const moved = scene();
    act(() => ws().holdCloth());
    pen(root, [415, 700], [425, 700]);
    expect(ws().wallStrokes).toHaveLength(2);
    key();
    expect(scene()).toEqual(moved);
    key();
    expect(scene()).toEqual(first);
    key();
    expect(ws().wallStrokes).toEqual([]);
    key(true);
    key(true);
    expect(scene()).toEqual(moved);
  });

  it("카드와 벽 글씨를 함께 지운 일은 한 번에 함께 돌아온다", async () => {
    const { root, memo } = await setup();
    pen(root, [300, 700], [460, 700]);
    writeOn(memo, "a");
    const before = scene();
    act(() => {
      ws().selectOne(memo);
      useWorkspace.setState({ selectedWallStrokeIds: [ws().wallStrokes[0].id] });
    });
    act(() => { fireEvent.keyDown(window, { key: "Delete" }); });
    expect(ws().wallStrokes).toEqual([]);
    expect(ws().cards.some((c) => c.id === memo)).toBe(false);
    key();
    expect(new Set(scene().cards.map((c) => JSON.stringify(c)))).toEqual(new Set(before.cards.map((c) => JSON.stringify(c))));
    expect(scene().wall).toEqual(before.wall);
  });

  it("되돌린 뒤 새로 한 일은 두 기록의 다시 하기를 모두 비운다", async () => {
    const { root, memo } = await setup();
    // 카드 일을 되돌린 뒤 글씨를 쓴다.
    move(memo, 50, 0);
    key();
    writeOn(memo, "new");
    const a = scene();
    key(true);
    expect(scene()).toEqual(a);
    // 글씨를 되돌린 뒤 카드를 옮긴다.
    key();
    move(memo, 10, 0);
    const b = scene();
    key(true);
    expect(scene()).toEqual(b);
    // 메모 글씨를 되돌린 뒤 벽에 쓴다.
    writeOn(memo, "again");
    key();
    pen(root, [300, 700], [460, 700]);
    const c = scene();
    key(true);
    expect(scene()).toEqual(c);
  });

  it("글을 고치는 동안 쓴 벽 글씨는 글과 따로 돌아온다", async () => {
    const { memo } = await setup();
    act(() => { ws().setEditing(memo); ws().setContent(memo, "친 글"); });
    act(() => { ws().addWallStroke({ points: [{ x: 300, y: 700 }, { x: 460, y: 700 }], color: "black", width: "thin" }); });
    expect(ws().wallStrokes).toHaveLength(1);
    act(() => ws().setEditing(null));
    key();
    expect(ws().wallStrokes).toEqual([]);
    expect(card(memo).content).toBe("친 글");
    key();
    expect(card(memo).content).toBe("");
  });
});

describe("공유 보드 — 남이 한 일은 되돌리지 않는다", () => {
  /** 상대 기기의 문서. 상대가 바꾼 것만 내 문서로 들여온다. */
  function peer(change: (d: Y.Doc) => void) {
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc()));
    const sv = Y.encodeStateVector(other);
    other.transact(() => change(other));
    act(() => Y.applyUpdate(doc(), Y.encodeStateAsUpdate(other, sv), "remote-peer"));
    return other;
  }
  const noteMap = (d: Y.Doc, id: string) => d.getMap("notes").get(id) as Y.Map<unknown>;

  it("남의 이동과 남의 획은 그대로고 내 일만 돌아온다", async () => {
    const { root, frame, memo } = await setup();
    pen(root, [300, 700], [460, 700]);
    const mine = ws().wallStrokes[0].id;
    writeOn(memo, "mine");
    peer((d) => {
      noteMap(d, frame).set("x", 555);
      noteMap(d, memo).set("overlay", serializeStrokes([...parseStrokes(String(noteMap(d, memo).get("overlay"))), ink("theirs", 60)]));
      d.getMap("strokes").set("peer-wall", strokeToYMap({ ...ws().wallStrokes[0], id: "peer-wall" }));
    });
    expect(ws().wallStrokes.map((s) => s.id).sort()).toEqual([mine, "peer-wall"].sort());
    key();
    expect(parseStrokes(card(memo).overlay ?? "").map((s) => s.id)).toEqual(["theirs"]);
    key();
    expect(ws().wallStrokes.map((s) => s.id)).toEqual(["peer-wall"]);
    expect(readStrokes(doc()).map((s) => s.id)).toEqual(["peer-wall"]);
    key();
    key();
    expect(card(frame).x).toBe(555);
    expect(ws().wallStrokes.map((s) => s.id)).toEqual(["peer-wall"]);
    expect(parseStrokes(card(memo).overlay ?? "").map((s) => s.id)).toEqual(["theirs"]);
  });

  it("남이 덮어 건너뛴 이동 대신, 그 앞 이동이 아니라 더 나중의 글씨가 돌아온다", async () => {
    const { memo, photo, frame } = await setup();
    move(frame, 30, 0); // 1
    writeOn(photo, "ink"); // 2
    move(memo, 50, 0); // 3 — 남이 덮는다
    peer((d) => {
      noteMap(d, memo).set("x", 900);
      noteMap(d, memo).set("updatedAt", 1);
    });
    const frameX = card(frame).x;
    key();
    expect(card(memo).x).toBe(900);
    expect(card(photo).overlay ?? "").toBe("");
    expect(card(frame).x).toBe(frameX);
  });
});
