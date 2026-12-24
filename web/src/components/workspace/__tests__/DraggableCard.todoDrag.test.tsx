/** 편집 중 할 일의 제목·항목 입력칸을 끌면 카드가 움직인다. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { DraggableCard } from "@/components/workspace/DraggableCard";
import {
  addMemo,
  bootBoard,
  card,
  expectGroupClosed,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  teardown,
  um,
  ws,
} from "./undoTestKit";

beforeEach(() => setupNavigatorStorage());
afterEach(async () => {
  await teardown();
});

function Live({ id }: { id: string }) {
  const c = useWorkspace((s) => s.cards.find((x) => x.id === id));
  return c ? <DraggableCard card={c} /> : null;
}

async function editingTodo() {
  const p = await bootBoard();
  const a = addMemo(100, 100);
  ws().setContent(a, "- [ ] 우유");
  await readyCheck(p);
  ws().setEditing(a);
  render(
    <I18nProvider locale="ko">
      <Live id={a} />
    </I18nProvider>,
  );
  return a;
}

const item = () => screen.getByLabelText("할 일 항목") as HTMLInputElement;
const title = () => screen.getByLabelText("제목") as HTMLInputElement;

function drag(el: Element, dx: number, init: MouseEventInit = {}) {
  fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0, ...init });
  fireEvent.mouseMove(window, { clientX: dx, clientY: 0 });
  fireEvent.mouseUp(window, { clientX: dx, clientY: 0 });
}

describe("DraggableCard 할 일 입력칸 끌기", () => {
  it.each([
    ["제목", title],
    ["항목", item],
  ])("%s 입력칸을 3px 넘게 끌면 카드가 움직이고, 글·편집이 남고, 되돌리기 1단계다", async (_, field) => {
    const a = await editingTodo();
    field().focus();
    fireEvent.change(item(), { target: { value: "우유 두 개" } });
    drag(field(), 40);
    expect(card(a).x).toBe(140);
    expect(ws().editingId).toBe(a);
    expect(item().value).toBe("우유 두 개");
    ws().setEditing(null);
    (document.activeElement as HTMLElement | null)?.blur?.();
    expectGroupClosed();
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    expect(note(a)).toMatchObject({ x: 100, content: "- [ ] 우유" });
  });

  it("3px 이하면 움직이지 않고 기본 동작(커서 놓기)을 막지 않는다", async () => {
    const a = await editingTodo();
    expect(fireEvent.mouseDown(item(), { button: 0, clientX: 0, clientY: 0 })).toBe(true);
    fireEvent.mouseMove(window, { clientX: 3, clientY: 0 });
    fireEvent.mouseUp(window, { clientX: 3, clientY: 0 });
    expect(card(a).x).toBe(100);
    expect(ws().editingId).toBe(a);
  });

  it("끄는 동안 생긴 글자 선택을 접고 글자 끌어 놓기를 막는다. 놓은 뒤에는 선택된다", async () => {
    await editingTodo();
    const input = item();
    input.focus();
    input.setSelectionRange(1, 1);
    fireEvent.mouseDown(input, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientX: 40, clientY: 0 });
    input.setSelectionRange(0, 2);
    fireEvent.select(input);
    expect(input.selectionStart).toBe(input.selectionEnd);
    expect(fireEvent.dragStart(input)).toBe(false);
    fireEvent.mouseUp(window, { clientX: 40, clientY: 0 });
    input.setSelectionRange(0, 2);
    fireEvent.select(input);
    expect(input.selectionEnd).toBe(2);
  });

  it("체크 상자는 끌어도 카드가 안 움직이고 누르면 토글만 한다", async () => {
    const a = await editingTodo();
    const box = screen.getByLabelText("완료 표시");
    drag(box, 40);
    expect(card(a).x).toBe(100);
    fireEvent.click(box);
    expect(card(a).content).toBe("- [x] 우유");
  });
});
