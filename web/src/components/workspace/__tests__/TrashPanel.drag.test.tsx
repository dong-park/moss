import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { TrashPanel } from "@/components/workspace/TrashPanel";
import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { useShare } from "@/state/share/store";
import { resetDB } from "@/state/db/schema";

beforeEach(async () => {
  await useStorage.getState().init();
  useWorkspace.setState({
    cards: [],
    currentBoardId: SYSTEM_BOARD_ID,
    viewport: { x: 100, y: 50, scale: 2 },
    trashOpen: true,
    trashCount: 0,
  });
  await useStorage.getState().saveNote({ id: "n1", content: "끌 메모", width: 200 });
  await useStorage.getState().trashNote("n1");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], trashOpen: false, trashCount: 0 });
});

async function setup() {
  render(
    <I18nProvider locale="ko">
      <div data-canvas-root="true" data-testid="canvas">
        <div data-canvas-world="true" data-testid="world" />
        <button type="button" data-testid="dock">dock</button>
        <TrashPanel />
      </div>
    </I18nProvider>,
  );
  return (await screen.findByText("끌 메모")).closest("[data-trash-row]") as HTMLElement;
}

function drag(from: Element, to: Element, x = 500, y = 350) {
  fireEvent.mouseDown(from, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.mouseMove(to, { buttons: 1, clientX: x, clientY: y });
  fireEvent.mouseUp(to, { button: 0, clientX: x, clientY: y });
}

const card = () => useWorkspace.getState().cards.find((c) => c.id === "n1");

describe("휴지통 끌어내 되살리기", () => {
  it("끄는 동안 미리보기가 따라오고, 캔버스에 놓으면 그 자리에 되살아난다", async () => {
    const row = await setup();
    fireEvent.mouseDown(row, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(screen.getByTestId("world"), { buttons: 1, clientX: 500, clientY: 350 });
    expect(screen.getByTestId("trash-drag-preview").textContent).toBe("끌 메모");
    fireEvent.mouseUp(screen.getByTestId("world"), { button: 0, clientX: 500, clientY: 350 });
    expect(screen.queryByTestId("trash-drag-preview")).toBeNull();
    // 월드 좌표 (200, 150) — 카드 가운데 위쪽이 커서에 온다.
    await waitFor(() => expect(card()).toMatchObject({ x: 100, y: 130 }));
    expect(await screen.findByText("휴지통이 비어 있어요")).toBeTruthy();
    expect(useWorkspace.getState().trashOpen).toBe(true);
  });

  it("3px 이하는 끌기가 아니다", async () => {
    const row = await setup();
    drag(row, screen.getByTestId("world"), 12, 12);
    expect(screen.queryByTestId("trash-drag-preview")).toBeNull();
    expect(await useStorage.getState().listTrash()).toHaveLength(1);
  });

  it("창 안·독·버튼에서 시작한 끌기는 아무 일도 없다", async () => {
    const restore = vi.spyOn(useWorkspace.getState(), "restoreFromTrash");
    const row = await setup();
    drag(row, screen.getByRole("dialog"));
    drag(row, screen.getByTestId("dock"));
    drag(screen.getByLabelText("복구: 끌 메모"), screen.getByTestId("world"));
    expect(restore).not.toHaveBeenCalled();
  });

  it("끄는 중 Esc는 끌기만 취소하고 창을 닫지 않는다", async () => {
    const row = await setup();
    fireEvent.mouseDown(row, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(screen.getByTestId("world"), { buttons: 1, clientX: 500, clientY: 350 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseUp(screen.getByTestId("world"), { button: 0, clientX: 500, clientY: 350 });
    expect(screen.queryByTestId("trash-drag-preview")).toBeNull();
    expect(useWorkspace.getState().trashOpen).toBe(true);
    expect(await useStorage.getState().listTrash()).toHaveLength(1);
  });

  it("복구 실패는 기존 문구를 보여준다", async () => {
    vi.spyOn(useWorkspace.getState(), "restoreFromTrash").mockRejectedValueOnce(new Error("disk"));
    const row = await setup();
    drag(row, screen.getByTestId("world"));
    expect((await screen.findByRole("alert")).textContent).toContain("복구");
  });

  it("보기 전용 캔버스에는 놓지 못한다", async () => {
    const row = await setup();
    const before = useShare.getState().byBoard;
    useShare.setState({ byBoard: { [SYSTEM_BOARD_ID]: { status: "revoked" } } as never });
    drag(row, screen.getByTestId("world"));
    await new Promise((r) => setTimeout(r, 20));
    useShare.setState({ byBoard: before });
    expect(await useStorage.getState().listTrash()).toHaveLength(1);
  });

  it("다른 캔버스의 메모도 지금 캔버스의 놓은 자리에 오고, 판 위면 판에 속한다", async () => {
    const storage = useStorage.getState();
    await storage.saveBoard({ id: "b1", name: "B" });
    await storage.saveNote({ id: "o", boardId: "b1", content: "다른 곳", width: 200 });
    await storage.trashNote("o");
    const frame = useWorkspace.getState().addFrameAt(0, 0);
    await useWorkspace.getState().restoreFromTrash("o", { x: 200, y: 100 });
    expect(useWorkspace.getState().cards.find((c) => c.id === "o")).toMatchObject({ x: 100, y: 80, frameId: frame });
    const saved = (await useStorage.getState().loadCards(SYSTEM_BOARD_ID)).find((n) => n.id === "o");
    expect(saved?.frameId).toBe(frame);
  });
});
