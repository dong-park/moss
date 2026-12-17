import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { MobileCardControls } from "../MobileCardControls";
import { useMobileCanvas } from "../mobileCanvas";
import { useShare } from "@/state/share";
import { resetShareStore } from "@/state/share/store";
import { useToasts } from "@/state/notifications";

// finder-folders N10: 모바일 카드 메뉴의 「다른 캔버스로 옮기기」.
vi.mock("../useCompactControls", () => ({ useCompactControls: () => true, useStackedZoomControls: () => true }));

const memo: Card = { id: "m1", kind: "text", x: 0, y: 0, width: 240, content: "식순" };
const original = useWorkspace.getState().moveCardsToCanvas;
const moveCardsToCanvas = vi.fn(async () => true);

beforeEach(() => {
  moveCardsToCanvas.mockClear();
  useMobileCanvas.getState().close();
  useWorkspace.setState({
    cards: [memo],
    selectedIds: ["m1"],
    currentBoardId: "here",
    folders: [{ id: "f1", name: "웨딩", parentFolderId: null, createdAt: 0, updatedAt: 0 } as never],
    boards: [
      { id: "here", name: "지금", isSystem: false, folderId: null } as never,
      { id: "there", name: "식전영상", isSystem: false, folderId: "f1" } as never,
    ],
    moveCardsToCanvas,
  });
});
afterEach(() => {
  cleanup();
  resetShareStore();
  useToasts.getState().clear();
  useWorkspace.setState({ moveCardsToCanvas: original, cards: [], selectedIds: [], folders: [], boards: [] });
});

it("카드 메뉴로 메모를 다른 폴더의 캔버스로 보낸다", async () => {
  render(<I18nProvider locale="ko"><MobileCardControls compact /></I18nProvider>);
  fireEvent.keyDown(screen.getByRole("button", { name: "카드 메뉴" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "다른 캔버스로 옮기기" }));
  const picker = await screen.findByRole("dialog", { name: "다른 캔버스로 옮기기" });
  // 지금 캔버스는 고를 수 없다.
  expect((within(picker).getByRole("button", { name: "지금" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(picker).getByRole("button", { name: /^웨딩/ }));
  fireEvent.click(within(picker).getByRole("button", { name: "식전영상" }));
  await waitFor(() => expect(moveCardsToCanvas).toHaveBeenCalledWith(["m1"], "there"));
  expect(screen.queryByRole("dialog", { name: "다른 캔버스로 옮기기" })).toBeNull();
});

it("고르기를 취소하면 옮기지 않는다", async () => {
  render(<I18nProvider locale="ko"><MobileCardControls compact /></I18nProvider>);
  fireEvent.keyDown(screen.getByRole("button", { name: "카드 메뉴" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "다른 캔버스로 옮기기" }));
  const picker = await screen.findByRole("dialog", { name: "다른 캔버스로 옮기기" });
  fireEvent.click(within(picker).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog", { name: "다른 캔버스로 옮기기" })).toBeNull();
  expect(moveCardsToCanvas).not.toHaveBeenCalled();
});

it("moss/140 · 보기 권한만 있는 캔버스는 고를 수 없다", async () => {
  useShare.setState({ byBoard: { there: { status: "shared", inviteToken: null, role: "viewer" as never } } });
  render(<I18nProvider locale="ko"><MobileCardControls compact /></I18nProvider>);
  fireEvent.keyDown(screen.getByRole("button", { name: "카드 메뉴" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "다른 캔버스로 옮기기" }));
  const picker = await screen.findByRole("dialog", { name: "다른 캔버스로 옮기기" });
  fireEvent.click(within(picker).getByRole("button", { name: /^웨딩/ }));
  const there = within(picker).getByRole("button", { name: "식전영상" }) as HTMLButtonElement;
  expect(there.disabled).toBe(true);
  expect(within(picker).getByText("보기 전용")).toBeTruthy();
  fireEvent.click(there);
  expect(moveCardsToCanvas).not.toHaveBeenCalled();
});

it("moss/140 · 옮기기가 실패하면 알림을 띄운다 — 카드는 출발에 남는다", async () => {
  moveCardsToCanvas.mockImplementationOnce(async () => {
    throw new Error("도착을 못 열었다");
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  render(<I18nProvider locale="ko"><MobileCardControls compact /></I18nProvider>);
  fireEvent.keyDown(screen.getByRole("button", { name: "카드 메뉴" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "다른 캔버스로 옮기기" }));
  const picker = await screen.findByRole("dialog", { name: "다른 캔버스로 옮기기" });
  fireEvent.click(within(picker).getByRole("button", { name: /^웨딩/ }));
  fireEvent.click(within(picker).getByRole("button", { name: "식전영상" }));
  await waitFor(() =>
    expect(useToasts.getState().toasts.map((t) => t.title)).toContain("카드를 옮기지 못했어요. 카드는 그대로 있어요"),
  );
  expect(useWorkspace.getState().cards.map((c) => c.id)).toEqual(["m1"]);
  warn.mockRestore();
});
