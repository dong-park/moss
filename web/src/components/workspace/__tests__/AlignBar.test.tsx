import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { AlignBar } from "../AlignBar";

const cards: Card[] = [
  { id: "a", kind: "text", content: "", x: 100, y: 200, width: 200, height: 100 },
  { id: "b", kind: "text", content: "", x: 400, y: 300, width: 120, height: 80 },
  { id: "c", kind: "text", content: "", x: 250, y: 500, width: 160, height: 120 },
];
beforeEach(() => {
  useWorkspace.setState({
    cards, selectedIds: [], editingId: null, expandedCardId: null, penMode: false,
    desktopMode: false, draggingId: null, viewport: { x: 0, y: 0, scale: 1 },
  });
});
const mount = () => render(<I18nProvider locale="ko"><AlignBar /></I18nProvider>);

it("고른 카드가 없거나 1장이면 막대가 없다", () => {
  const { rerender } = mount();
  expect(screen.queryByRole("toolbar")).toBeNull();
  useWorkspace.setState({ selectedIds: ["a"] });
  rerender(<I18nProvider locale="ko"><AlignBar /></I18nProvider>);
  expect(screen.queryByRole("toolbar")).toBeNull();
});

it("2장 이상이면 선택 묶음 위에 네 버튼 막대가 뜬다", () => {
  useWorkspace.setState({ selectedIds: ["a", "b"] });
  mount();
  const bar = screen.getByRole("toolbar", { name: "정렬" });
  for (const name of ["왼쪽 맞춤", "오른쪽 맞춤", "위 맞춤", "아래 맞춤"]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
  // 묶음 가운데(x=310) 위, 위 끝(y=200)보다 위에 놓인다.
  expect(bar.style.left).toBe("310px");
  expect(parseFloat(bar.style.top)).toBeLessThan(200);
});

it("편집 중이면 숨긴다", () => {
  useWorkspace.setState({ selectedIds: ["a", "b"], editingId: "a" });
  mount();
  expect(screen.queryByRole("toolbar")).toBeNull();
});

it("버튼을 누르면 그 변으로 alignSelected 를 부르고 선택은 그대로다", () => {
  const align = vi.fn();
  useWorkspace.setState({ selectedIds: ["a", "b", "c"], alignSelected: align });
  mount();
  const btn = screen.getByRole("button", { name: "아래 맞춤" });
  fireEvent.mouseDown(btn);
  fireEvent.click(btn);
  expect(align).toHaveBeenCalledExactlyOnceWith("bottom");
  expect(useWorkspace.getState().selectedIds).toEqual(["a", "b", "c"]);
});

it("막대를 눌러도 포커스를 가져가지 않고, 막대 위 키(⌘Z)도 캔버스 키 처리기까지 간다", () => {
  const onKey = vi.fn();
  window.addEventListener("keydown", onKey);
  try {
    useWorkspace.setState({ selectedIds: ["a", "b"] });
    mount();
    const btn = screen.getByRole("button", { name: "왼쪽 맞춤" });
    expect(fireEvent.mouseDown(btn)).toBe(false); // preventDefault — 포커스 이동 없음
    fireEvent.keyDown(btn, { key: "z", code: "KeyZ", metaKey: true });
    expect(onKey).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("keydown", onKey);
  }
});
