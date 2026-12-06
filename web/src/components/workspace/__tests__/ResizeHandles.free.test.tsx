/**
 * 메모·텍스트는 손잡이로 폭과 높이를 따로 바꾼다. 한 번 손잡이로 바꾸면 높이가 고정된다(fixedHeight).
 * 메모판은 최대 크기가 없다(최소 240×160은 유지).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { ResizeHandles } from "@/components/workspace/ResizeHandles";
import { INDEX_CONTENT } from "@/state/indexContent";
import { addMemo, bootBoard, card, note, readyCheck, setupNavigatorStorage, teardown, ws } from "./undoTestKit";

beforeEach(() => setupNavigatorStorage());
afterEach(async () => {
  await teardown();
});

const handle = (c: HTMLElement, dir: string) => c.querySelector<HTMLElement>(`[data-resize-handle="${dir}"]`)!;

function dragBy(el: HTMLElement, dx: number, dy: number) {
  fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.mouseMove(window, { clientX: dx / 2, clientY: dy / 2 });
  fireEvent.mouseMove(window, { clientX: dx, clientY: dy });
  fireEvent.mouseUp(window, { clientX: dx, clientY: dy });
}

describe("자유 크기 조절", () => {
  it("종이 메모: 아래 변은 높이만, 오른쪽 변은 폭만 바꾸고 높이를 고정한다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100);
    await readyCheck(p);
    const w0 = card(id).width;
    let r = render(<ResizeHandles card={card(id)} measuredHeight={w0} />);
    expect(r.container.querySelectorAll("[data-resize-handle]")).toHaveLength(8);
    dragBy(handle(r.container, "s"), 0, 100);
    expect(note(id)).toMatchObject({ width: w0, height: w0 + 100, fixedHeight: true, y: 100 });
    r.unmount();
    r = render(<ResizeHandles card={card(id)} measuredHeight={w0} />);
    dragBy(handle(r.container, "e"), 50, 0);
    expect(note(id)).toMatchObject({ width: w0 + 50, height: w0 + 100, fixedHeight: true });
    expect(card(id)).toMatchObject({ width: w0 + 50, height: w0 + 100 });
  });

  it("종이 메모: 위 변을 올리면 아래 변이 제자리에 남는다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 300);
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={w0} />);
    dragBy(handle(container, "n"), 0, -80);
    expect(note(id)).toMatchObject({ width: w0, height: w0 + 80, y: 220, fixedHeight: true });
  });

  it("텍스트: 손잡이 8개, 아래로 끌면 높이가 고정되고 폭도 고정 폭이 된다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100, "textbox");
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={120} />);
    expect(container.querySelectorAll("[data-resize-handle]")).toHaveLength(8);
    dragBy(handle(container, "se"), 40, 80);
    expect(note(id)).toMatchObject({ width: w0 + 40, height: 200, fixedHeight: true, autoWidth: false });
  });

  it("할 일 메모: 높이를 줄여도 정한 높이를 지킨다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100);
    ws().setContent(id, "- [ ] a\n- [ ] b\n- [ ] c");
    ws().setFaceHeight(id, 150);
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={150} />);
    dragBy(handle(container, "s"), 0, -70);
    expect(note(id)).toMatchObject({ width: w0, height: 80, fixedHeight: true });
    // 화면이 다시 잰 높이가 정한 높이를 덮지 않는다.
    ws().setFaceHeight(id, 150);
    expect(card(id).height).toBe(80);
  });

  it("최소 크기 120×60 아래로는 줄지 않는다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100);
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={w0} />);
    dragBy(handle(container, "se"), -1000, -1000);
    expect(note(id)).toMatchObject({ width: 120, height: 60, x: 100, y: 100 });
  });

  it("인덱스 메모는 지금처럼 폭만 바꾼다", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100);
    ws().setContent(id, INDEX_CONTENT);
    await readyCheck(p);
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={40} />);
    expect(container.querySelectorAll("[data-resize-handle]")).toHaveLength(2);
  });

  it("메모판: 1200px을 넘어 늘어난다", async () => {
    const p = await bootBoard();
    const id = ws().addFrameAt(0, 0);
    await readyCheck(p);
    const w0 = card(id).width;
    const h0 = card(id).height!;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={h0} />);
    dragBy(handle(container, "se"), 2000 - w0, 1800 - h0);
    expect(note(id)).toMatchObject({ width: 2000, height: 1800 });
  });
});
