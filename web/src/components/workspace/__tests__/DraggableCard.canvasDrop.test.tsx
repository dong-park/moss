/**
 * finder-folders N8 — 카드를 끌어 탭이나 Finder 안 캔버스(data-canvas-drop-board-id)에 떨구면
 * 그 캔버스로 옮긴다. 여러 장이면 함께, 둘 사이 선도 함께 간다. cmd+z 1번에 원래대로.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import { getOrOpenBoardDoc } from "@/state/ydoc/activeDoc";
import { readConnection, readNote } from "@/state/ydoc/model";
import { getBoardUndoGroupState } from "@/state/ydoc/undo";
import { useShare } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import { useToasts } from "@/state/notifications";
import {
  addMemo,
  bootBoard,
  card,
  doc,
  expectGroupClosed,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  teardown,
  um,
  under,
  waitFor,
  ws,
} from "./undoTestKit";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({ value }: { value: string }) => <div data-testid="inline-editor">{value}</div>,
  ExpandedMarkdownEditor: (props: { value: string }) => <div>{props.value}</div>,
}));

function wrap(ui: ReactNode) {
  return render(<I18nProvider locale="ko">{ui}</I18nProvider>);
}
const root = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-card-id="${id}"]`) as HTMLElement;

function dragBy(el: HTMLElement, dx: number, dy: number, onMove?: (i: number) => void) {
  fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
  for (let i = 1; i <= 5; i++) {
    onMove?.(i);
    fireEvent.mouseMove(window, { clientX: (dx * i) / 5, clientY: (dy * i) / 5 });
  }
  fireEvent.mouseUp(window, { clientX: dx, clientY: dy });
}

function tabEl(boardId: string): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("data-canvas-drop-board-id", boardId);
  return el;
}

beforeEach(() => setupNavigatorStorage());
afterEach(async () => {
  resetShareStore();
  useToasts.getState().clear();
  await teardown();
});

describe("DraggableCard · 탭·Finder 캔버스에 떨구기", () => {
  it("메모 2장과 둘 사이 선을 탭에 떨구면 도착 캔버스로 옮기고, cmd+z 1번에 원래대로", async () => {
    const q = await bootBoard("Q");
    const p = await ws().createBoard("P");
    const a = addMemo(100, 100);
    const b = addMemo(400, 100);
    const ab = ws().connectCards(a, "right", b, "left")!;
    await waitFor(() => !!readConnection(doc(), ab), "준비 연결선");
    await readyCheck(p);
    useWorkspace.setState({ selectedIds: [a, b] });

    const tab = tabEl(q);
    const { container } = wrap(<DraggableCard card={card(a)} />);
    // 끄는 중 탭 위에 오면 강조된다.
    dragBy(root(container, a), 0, -300, (i) => {
      if (i === 3) under([tab]);
    });
    await waitFor(() => getBoardUndoGroupState()?.depth === 0, "옮기기 commit");

    expect(note(a)).toBeUndefined();
    expect(note(b)).toBeUndefined();
    expect(readConnection(doc(), ab)).toBeUndefined();
    expect(ws().dropTargetCanvasId).toBeNull();
    const h = getOrOpenBoardDoc(q);
    await h.whenLoaded;
    expect(readNote(h.doc, a)).toBeDefined();
    expect(readNote(h.doc, b)).toBeDefined();
    expect(readConnection(h.doc, ab)).toBeDefined();
    expectGroupClosed();
    expect(um().undoStack.length).toBe(1);

    pressUndo();
    expect(note(a)).toMatchObject({ x: 100, y: 100 });
    expect(note(b)).toMatchObject({ x: 400, y: 100 });
    expect(readConnection(doc(), ab)).toBeDefined();
    await waitFor(() => !readNote(h.doc, a) && !readNote(h.doc, b), "도착 비움");
  });

  it("끄는 중 탭 위에 오면 그 캔버스를 강조하고, 지금 캔버스 탭은 대상이 아니다", async () => {
    const q = await bootBoard("Q");
    const p = await ws().createBoard("P");
    const a = addMemo(100, 100);
    await readyCheck(p);
    const { container } = wrap(<DraggableCard card={card(a)} />);
    const el = root(container, a);
    fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
    under([tabEl(q)]);
    fireEvent.mouseMove(window, { clientX: 30, clientY: 0 });
    expect(ws().dropTargetCanvasId).toBe(q);
    under([tabEl(p)]);
    fireEvent.mouseMove(window, { clientX: 40, clientY: 0 });
    expect(ws().dropTargetCanvasId).toBeNull();
    // 지금 캔버스 탭에 놓으면 보통 드롭이다.
    fireEvent.mouseUp(window, { clientX: 40, clientY: 0 });
    expect(note(a)).toMatchObject({ x: 140, y: 100 });
    expectGroupClosed();
  });

  it("moss/140 · 보기 권한만 있는 캔버스 탭은 강조하지 않고, 놓아도 옮기지 않고 안내한다", async () => {
    const q = await bootBoard("Q");
    const p = await ws().createBoard("P");
    const a = addMemo(100, 100);
    await readyCheck(p);
    useShare.setState({ byBoard: { [q]: { status: "shared", inviteToken: null, role: "viewer" as never } } });
    const { container } = wrap(<DraggableCard card={card(a)} />);
    const el = root(container, a);
    fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
    under([tabEl(q)]);
    fireEvent.mouseMove(window, { clientX: 30, clientY: 0 });
    expect(ws().dropTargetCanvasId).toBeNull();
    fireEvent.mouseMove(window, { clientX: 40, clientY: 0 });
    fireEvent.mouseUp(window, { clientX: 40, clientY: 0 });

    // 제자리 드롭 — 카드는 출발에 있고 도착 문서에는 없다.
    expect(note(a)).toMatchObject({ x: 140, y: 100 });
    const h = getOrOpenBoardDoc(q);
    await h.whenLoaded;
    expect(readNote(h.doc, a)).toBeUndefined();
    expect(useToasts.getState().toasts.map((t) => t.title)).toContain("보기 권한만 있는 캔버스예요");
    expectGroupClosed();
  });
});
