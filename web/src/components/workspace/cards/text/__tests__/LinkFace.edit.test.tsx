import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { useLinkEdit } from "../../../linkMemo";
import { useCardFlowShortcuts } from "../../../useCardFlowShortcuts";
import { useShare } from "@/state/share/store";
import { memoFace } from "@/state/memoFace";
import { useWorkspace, type Card } from "@/state/workspace";
import { LinkFace } from "../LinkFace";

/* 링크 앞면 ✎·⌘E → 주소·제목 칸 → 저장. */

const content = () => useWorkspace.getState().cards[0].content;

function Face() {
  useCardFlowShortcuts();
  const card = useWorkspace((s) => s.cards[0]);
  const face = memoFace(card.content);
  return face.t === "link" ? <LinkFace cardId={card.id} face={face} /> : null;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
  useLinkEdit.setState({ id: null });
  useShare.setState({ byBoard: {} });
  useWorkspace.setState({
    currentBoardId: "wall",
    selectedIds: [],
    editingId: null,
    cards: [{ id: "a", kind: "text", x: 0, y: 0, width: 240, content: '[https://a.example](https://a.example "moss-link")' } as Card],
  });
});

const mount = () => render(<I18nProvider locale="ko"><Face /></I18nProvider>);

it("✎로 칸을 열어 제목을 붙이면 앞면에 새 제목이 보인다", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
  const url = screen.getByRole("textbox", { name: "링크" }) as HTMLInputElement;
  const title = screen.getByRole("textbox", { name: "링크 제목" }) as HTMLInputElement;
  expect(url.value).toBe("https://a.example");
  expect(title.value).toBe("");
  fireEvent.change(title, { target: { value: "내 제목" } });
  fireEvent.submit(url.closest("form")!);
  expect(content()).toBe('[내 제목](https://a.example "moss-link")');
  expect(screen.getByText("내 제목")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "링크" })).toBeNull();
});

it("⌘E로 고른 링크 메모의 칸을 열고 주소를 고친다. 잘못된 주소는 안내만 하고 저장하지 않는다", () => {
  useWorkspace.setState({ selectedIds: ["a"] });
  mount();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  const url = screen.getByRole("textbox", { name: "링크" });
  fireEvent.change(url, { target: { value: "javascript:alert(1)" } });
  fireEvent.submit(url.closest("form")!);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(content()).toBe('[https://a.example](https://a.example "moss-link")');
  fireEvent.change(url, { target: { value: "https://b.example" } });
  fireEvent.submit(url.closest("form")!);
  expect(content()).toBe('[https://b.example](https://b.example "moss-link")');
});

it("제목을 비우고 저장하면 주소가 제목 자리에 보인다", () => {
  useWorkspace.setState({ cards: [{ ...useWorkspace.getState().cards[0], content: '[옛 제목](https://a.example "moss-link")' }] });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
  const title = screen.getByRole("textbox", { name: "링크 제목" }) as HTMLInputElement;
  expect(title.value).toBe("옛 제목");
  fireEvent.change(title, { target: { value: "" } });
  fireEvent.submit(title.closest("form")!);
  expect(screen.getByText("https://a.example")).toBeTruthy();
});

it("Esc는 저장하지 않고 닫는다", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
  const title = screen.getByRole("textbox", { name: "링크 제목" });
  fireEvent.change(title, { target: { value: "버릴 제목" } });
  fireEvent.keyDown(title, { key: "Escape" });
  expect(content()).toBe('[https://a.example](https://a.example "moss-link")');
});
