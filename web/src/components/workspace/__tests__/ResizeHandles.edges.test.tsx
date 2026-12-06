/**
 * spec 020 — 테두리가 크기 조절이다. 변 가운데를 끌어도 크기가 바뀌고, 변은 선으로 강조된다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { ResizeHandles } from "@/components/workspace/ResizeHandles";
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

describe("spec 020 · 테두리 크기 조절", () => {
  it("사진: 변 4개가 변 길이 전체를 덮고, 변 가운데(e)를 끌면 크기가 바뀐다", async () => {
    const p = await bootBoard();
    const id = ws().addPhotoAt(100, 100, { ref: "r1", naturalW: 800, naturalH: 600 });
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={card(id).height ?? w0} />);
    for (const dir of ["n", "s"]) {
      expect(handle(container, dir).style.left).toBe("0px");
      expect(handle(container, dir).style.right).toBe("0px");
    }
    for (const dir of ["e", "w"]) {
      expect(handle(container, dir).style.top).toBe("0px");
      expect(handle(container, dir).style.bottom).toBe("0px");
    }
    dragBy(handle(container, "e"), 60, 0);
    expect(note(id)?.width).toBe(w0 + 60);
  });

  it("변마다 강조 선이 있고 네모 점은 없다. 커서는 방향대로다", async () => {
    const p = await bootBoard();
    const id = ws().addPhotoAt(100, 100, { ref: "r1", naturalW: 800, naturalH: 600 });
    await readyCheck(p);
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={180} />);
    const cursors: Record<string, string> = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize" };
    for (const [dir, cursor] of Object.entries(cursors)) {
      const h = handle(container, dir);
      expect(h.style.cursor).toBe(cursor);
      expect(h.querySelector(".rounded-sm")).toBeNull();
      if (dir.length === 1) expect(h.querySelector("[data-resize-edge-line]")).not.toBeNull();
    }
  });

  it("높이가 내용을 따르는 글상자: 좌우 변 전체가 폭 조절 칸이다(아래 공중 점 없음)", async () => {
    const p = await bootBoard();
    const id = addMemo(100, 100, "textbox");
    await readyCheck(p);
    const w0 = card(id).width;
    const { container } = render(<ResizeHandles card={card(id)} measuredHeight={120} />);
    expect(container.querySelectorAll("[data-resize-handle]")).toHaveLength(2);
    for (const dir of ["e", "w"]) {
      const h = handle(container, dir);
      expect(h.style.bottom).toBe("0px");
      expect(h.style.top).toBe("0px");
      expect(h.querySelector("[data-resize-edge-line]")).not.toBeNull();
    }
    dragBy(handle(container, "e"), 200, 0);
    expect(note(id)?.width).toBe(w0 + 200);
  });
});
