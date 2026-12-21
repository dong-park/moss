import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoTitleRow } from "../MemoTitleRow";
import { MEMO_TITLE_ROW_HEIGHT } from "../memoLayout";

describe("MemoTitleRow — 렌더 (AC-2·AC-3·AC-5)", () => {
  it("읽기 전용 + 제목 없음 → null (앞면은 제목 줄을 그리지 않는다)", () => {
    const { container } = render(<MemoTitleRow title="" />);
    expect(container.firstChild).toBeNull();
  });

  it("읽기 전용 + 제목 있음 → 굵은 한 줄, 높이 상수 고정", () => {
    render(<MemoTitleRow title="주간 회고" />);
    const el = screen.getByText("주간 회고");
    expect(el.style.height).toBe(`${MEMO_TITLE_ROW_HEIGHT}px`);
    expect(el.className).toContain("whitespace-nowrap");
    expect(el.className).toContain("text-ellipsis");
  });

  it("편집 가능 → 항상 입력 줄. placeholder·aria-label 있음", () => {
    render(<MemoTitleRow editable title="" />);
    const input = screen.getByLabelText("메모 제목") as HTMLInputElement;
    expect(input.placeholder).toBe("제목");
    expect(input.style.height).toBe(`${MEMO_TITLE_ROW_HEIGHT}px`);
  });

  it("긴 제목도 같은 높이 상수를 쓴다 (AC-6)", () => {
    render(<MemoTitleRow title={"가".repeat(80)} />);
    const el = screen.getByText("가".repeat(80));
    expect(el.style.height).toBe(`${MEMO_TITLE_ROW_HEIGHT}px`);
  });
});

describe("MemoTitleRow — 편집 동작 (AC-2·AC-5)", () => {
  it("편집 모드로 마운트돼도 스스로 포커스를 잡지 않는다 (AC-2)", () => {
    render(<MemoTitleRow editable title="" />);
    const input = screen.getByLabelText("메모 제목");
    expect(document.activeElement).not.toBe(input);
  });

  it("Enter → onEnter, ArrowDown → onArrowDown", () => {
    const onEnter = vi.fn();
    const onArrowDown = vi.fn();
    render(
      <MemoTitleRow
        editable
        title=""
        onEnter={onEnter}
        onArrowDown={onArrowDown}
      />,
    );
    const input = screen.getByLabelText("메모 제목");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onArrowDown).toHaveBeenCalledTimes(1);
  });

  it("blur 시 relatedTarget을 onBlur로 넘긴다 (AC-3 가드용)", () => {
    const onBlur = vi.fn();
    render(<MemoTitleRow editable title="" onBlur={onBlur} />);
    const target = document.createElement("div");
    fireEvent.blur(screen.getByLabelText("메모 제목"), {
      relatedTarget: target,
    });
    expect(onBlur).toHaveBeenCalledWith(target);
  });
});

describe("MemoTitleRow — 앞면 고치기 줄바꿈", () => {
  it("앞면 고치기는 읽기처럼 줄을 바꾸는 textarea 이고, 붙여 넣은 줄바꿈은 지운다", () => {
    const onCommit = vi.fn();
    render(<MemoTitleRow editable variant="front" title="" onCommit={onCommit} />);
    const field = screen.getByLabelText("메모 제목");
    expect(field.tagName).toBe("TEXTAREA");
    expect(field.className).toContain("break-keep");
    fireEvent.change(field, { target: { value: "첫 줄\n둘째 줄" } });
    expect(onCommit).toHaveBeenLastCalledWith("첫 줄둘째 줄");
  });
});
