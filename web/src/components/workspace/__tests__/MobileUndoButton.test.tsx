/**
 * moss/200 — 폰에서 카드를 옮긴 뒤 화면 단추 하나로 원래 자리로 돌아간다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import { MobileUndoButton } from "@/components/workspace/MobileUndoButton";
import { addMemo, bootBoard, card, note, readyCheck, setupNavigatorStorage, teardown, um, ws } from "./undoTestKit";

vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({ value }: { value: string }) => <div data-testid="inline-editor">{value}</div>,
  ExpandedMarkdownEditor: (props: { value: string }) => <div>{props.value}</div>,
}));

const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;
function phone() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
}

beforeEach(() => {
  setupNavigatorStorage();
  phone();
});
afterEach(async () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalHeight });
  await teardown();
});

const undoButton = () => screen.getByRole("button", { name: "되돌리기" }) as HTMLButtonElement;

function dragBy(el: HTMLElement, dx: number, dy: number) {
  fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
  for (let i = 1; i <= 5; i++) fireEvent.mouseMove(window, { clientX: (dx * i) / 5, clientY: (dy * i) / 5 });
  fireEvent.mouseUp(window, { clientX: dx, clientY: dy });
}

describe("MobileUndoButton", () => {
  it("카드를 옮긴 뒤 선택이 남아 있어도 단추 한 번에 원래 좌표로 돌아간다", async () => {
    const p = await bootBoard();
    const a = addMemo(820, 380);
    await readyCheck(p);
    const { container } = render(
      <I18nProvider locale="ko">
        <DraggableCard card={card(a)} />
        <MobileUndoButton />
      </I18nProvider>,
    );
    expect(undoButton().disabled).toBe(true);

    const el = container.querySelector(`[data-card-id="${a}"]`) as HTMLElement;
    act(() => dragBy(el, 300, 200));
    expect(note(a)).toMatchObject({ x: 1120, y: 580 });
    expect(ws().selectedIds).toEqual([a]);
    expect(um().undoStack.length).toBe(1);
    expect(undoButton().disabled).toBe(false);

    act(() => fireEvent.click(undoButton()));
    expect(note(a)).toMatchObject({ x: 820, y: 380 });
    expect(card(a)).toMatchObject({ x: 820, y: 380 });
    expect(undoButton().disabled).toBe(true);
  });

  it("펜 모드·편집 중에는 숨고, 폰보다 넓은 화면에는 그리지 않는다", async () => {
    const p = await bootBoard();
    const a = addMemo(100, 100);
    await readyCheck(p);
    const { rerender } = render(<I18nProvider locale="ko"><MobileUndoButton /></I18nProvider>);
    expect(undoButton()).toBeTruthy();
    act(() => useWorkspace.setState({ penMode: true }));
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
    act(() => useWorkspace.setState({ penMode: false, editingId: a }));
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
    act(() => useWorkspace.setState({ editingId: null, expandedCardId: a }));
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
    act(() => useWorkspace.setState({ expandedCardId: null }));

    // 키 경로와 같이(undoKeyStateFrom, 웨이브 2 F2): 다른 기기가 지워 없는 카드의 남은 id 는 세지 않는다.
    act(() => useWorkspace.setState({ editingId: "gone", expandedCardId: "gone" }));
    expect(undoButton()).toBeTruthy();
    act(() => useWorkspace.setState({ editingId: null, expandedCardId: null }));

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    act(() => window.dispatchEvent(new Event("resize")));
    rerender(<I18nProvider locale="ko"><MobileUndoButton /></I18nProvider>);
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  });
});
