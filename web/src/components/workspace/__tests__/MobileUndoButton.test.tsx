/**
 * moss/200 — 폰에서 카드를 옮긴 뒤 화면 단추 하나로 원래 자리로 돌아간다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import { MobileUndoButton, UNDO_BUTTON_VISIBLE_MS } from "@/components/workspace/MobileUndoButton";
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
    // 아무것도 바꾸지 않았으면 단추가 없다.
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();

    const el = container.querySelector(`[data-card-id="${a}"]`) as HTMLElement;
    act(() => dragBy(el, 300, 200));
    expect(note(a)).toMatchObject({ x: 1120, y: 580 });
    expect(ws().selectedIds).toEqual([a]);
    expect(um().undoStack.length).toBe(1);
    expect(undoButton().disabled).toBe(false);

    act(() => fireEvent.click(undoButton()));
    expect(note(a)).toMatchObject({ x: 820, y: 380 });
    expect(card(a)).toMatchObject({ x: 820, y: 380 });
    // 되돌릴 것이 없으면 단추도 사라진다.
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  });

  it("바꾼 뒤 5초가 지나면 사라지고, 다시 바꾸면 돌아온다", async () => {
    const p = await bootBoard();
    await readyCheck(p);
    // 저장소가 타이머를 쓰므로 가짜 타이머 대신 단추의 5초 타이머만 잡아 직접 부른다.
    const realSetTimeout = globalThis.setTimeout;
    let hide: (() => void) | undefined;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === UNDO_BUTTON_VISIBLE_MS && new Error().stack?.includes("/MobileUndoButton.tsx")) { hide = fn; return 0 as unknown as ReturnType<typeof setTimeout>; }
      return realSetTimeout(fn, ms, ...rest);
    }) as typeof setTimeout);
    try {
      render(<I18nProvider locale="ko"><MobileUndoButton /></I18nProvider>);
      act(() => { addMemo(100, 100); });
      expect(undoButton()).toBeTruthy();
      expect(hide).toBeDefined();
      act(() => hide!());
      expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
      act(() => { addMemo(300, 100); });
      expect(undoButton()).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it("펜 모드·편집 중에는 숨고, 폰보다 넓은 화면에는 그리지 않는다", async () => {
    const p = await bootBoard();
    const a = addMemo(100, 100);
    await readyCheck(p);
    const { rerender } = render(<I18nProvider locale="ko"><MobileUndoButton /></I18nProvider>);
    act(() => { addMemo(300, 300); });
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
