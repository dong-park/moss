import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { getDB, resetDB } from "@/state/db/schema";
import { createToolAtCenter } from "@/components/workspace/dockTools";
import { FinderWindow } from "../FinderWindow";
import { useFinder } from "../finderStore";

// finder-folders N6: 도크 폴더 도구가 여는 Finder 창.

const syncMyBoards = vi.fn(async () => {});
vi.mock("@/state/membership", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/membership")>();
  return { ...actual, syncMyBoards: () => syncMyBoards() };
});

let originalStorage: PropertyDescriptor | undefined;

beforeEach(async () => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    value: {
      persist: vi.fn(async () => true),
      persisted: vi.fn(async () => false),
      estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
      getDirectory: vi.fn(),
    },
    configurable: true,
    writable: true,
  });
  await useStorage.getState().init();
  syncMyBoards.mockClear();
});

afterEach(async () => {
  cleanup();
  useFinder.setState({ open: false, position: null, startFolder: null });
  useWorkspace.getState().clearFolderUndo();
  await resetDB();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], boards: [], folders: [], currentBoardId: SYSTEM_BOARD_ID, pendingFolderUndo: null });
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
});

function renderFinder() {
  return render(
    <I18nProvider locale="ko">
      <FinderWindow />
    </I18nProvider>,
  );
}

/** HTML5 끌어 놓기 한 번. 놓을 곳이 dragover 를 받지 않으면 drop 도 보내지 않는다(브라우저와 같다). */
function dragTo(source: Element, target: Element): boolean {
  fireEvent.dragStart(source);
  const accepted = !fireEvent.dragOver(target); // preventDefault 하면 false 를 돌려준다
  if (accepted) fireEvent.drop(target);
  fireEvent.dragEnd(source);
  return accepted;
}

function create(kind: "새 폴더" | "새 캔버스") {
  fireEvent.click(document.querySelector("[data-finder-create]")!);
  fireEvent.click(screen.getByLabelText(kind));
}

const showMine = () => fireEvent.click(document.querySelector('[data-finder-nav="mine"]')!);

async function newFolderNamed(name: string) {
  create("새 폴더");
  const input = await screen.findByLabelText("name");
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(useWorkspace.getState().folders.some((f) => f.name === name)).toBe(true));
}

const items = () => within(document.querySelector("[data-finder-items]") as HTMLElement);
const locations = () => within(document.querySelector("[data-finder-locations]") as HTMLElement);

describe("Finder 창", () => {
  it("N11 · openFinderAt 은 그 폴더를 고른 채로 열고, 아직 없는 폴더면 생길 때 그 폴더로 간다", async () => {
    renderFinder();
    act(() => useFinder.getState().openFinderAt("f-later"));
    await screen.findByRole("dialog", { name: "Finder" });
    expect(document.querySelector("[data-finder-title]")?.textContent).toBe("내 캔버스");
    // 공유받은 폴더를 받아 왔다.
    const now = Date.now();
    await getDB().folders.put({ id: "f-later", name: "가족여행", parentFolderId: null, remote: true, createdAt: now, updatedAt: now });
    await act(async () => {
      useWorkspace.setState({ folders: await getDB().folders.toArray() });
    });
    await waitFor(() => expect(document.querySelector("[data-finder-title]")?.textContent).toBe("가족여행"));
    expect(useFinder.getState().startFolder).toBeNull();
  });

  it("도크 폴더 도구가 Finder 를 열고, 열 때 공유 목록을 다시 받는다", async () => {
    renderFinder();
    const cardsBefore = useWorkspace.getState().cards.length;
    expect(screen.queryByRole("dialog", { name: "Finder" })).toBeNull();
    act(() => createToolAtCenter("board"));
    expect(await screen.findByRole("dialog", { name: "Finder" })).toBeTruthy();
    await waitFor(() => expect(syncMyBoards).toHaveBeenCalledTimes(1));
    // 캔버스에 카드를 만들지 않는다.
    expect(useWorkspace.getState().cards).toHaveLength(cardsBefore);
    fireEvent.click(screen.getByLabelText("닫기"));
    expect(screen.queryByRole("dialog", { name: "Finder" })).toBeNull();
  });

  it("폴더 3단을 만들고 캔버스를 끌어 옮기면 트리와 목록이 바로 바뀐다", async () => {
    await useStorage.getState().saveBoard({ id: "c1", name: "식전영상", isSystem: false });
    useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
    useFinder.getState().openFinder();
    renderFinder();
    showMine();

    await newFolderNamed("웨딩");
    fireEvent.doubleClick(items().getByRole("option", { name: "웨딩" }));
    await newFolderNamed("청첩장");
    fireEvent.doubleClick(items().getByRole("option", { name: "청첩장" }));
    await newFolderNamed("식장");
    expect(document.querySelector("[data-finder-title]")?.textContent).toBe("청첩장");

    const db = getDB();
    const [wed, inv, hall] = await Promise.all(
      ["웨딩", "청첩장", "식장"].map(async (n) => (await db.folders.toArray()).find((f) => f.name === n)!),
    );
    expect(inv.parentFolderId).toBe(wed.id);
    expect(hall.parentFolderId).toBe(inv.id);
    // 사이드바 폴더 트리에 세 단이 펼쳐져 있다.
    expect(locations().getByText("웨딩")).toBeTruthy();
    expect(locations().getByText("청첩장")).toBeTruthy();
    expect(locations().getByText("식장")).toBeTruthy();

    // 검색으로 root 의 캔버스를 찾아 결과의 「식장」 폴더로 끌어 놓는다.
    fireEvent.change(screen.getByLabelText("검색"), { target: { value: "식" } });
    expect(document.querySelector("[data-finder-title]")?.textContent).toBe("검색 결과");
    const found = items().getByRole("option", { name: "식전영상" });
    expect(dragTo(found, items().getByRole("option", { name: "식장" }))).toBe(true);
    await waitFor(() => expect(useWorkspace.getState().boards.find((b) => b.id === "c1")?.folderId).toBe(hall.id));

    // 검색을 지우면 청첩장으로 돌아오고, 식장 폴더 항목 수가 1이다.
    fireEvent.change(screen.getByLabelText("검색"), { target: { value: "" } });
    const hallIcon = items().getByRole("option", { name: "식장" });
    await waitFor(() => expect(within(hallIcon).getByText("1개 항목")).toBeTruthy());

    // 식장 폴더로 들어가면 캔버스가 보인다.
    fireEvent.doubleClick(hallIcon);
    expect(await items().findByRole("option", { name: "식전영상" })).toBeTruthy();
    expect(document.querySelector("[data-finder-title]")?.textContent).toBe("식장");

    // 사이드바 「내 캔버스」로 끌어 놓으면 root 로 돌아온다.
    const icon = items().getByRole("option", { name: "식전영상" });
    expect(dragTo(icon, document.querySelector("[data-finder-tree-root]")!)).toBe(true);
    await waitFor(() => expect(useWorkspace.getState().boards.find((b) => b.id === "c1")?.folderId ?? null).toBeNull());
    await waitFor(() => expect(items().queryByRole("option", { name: "식전영상" })).toBeNull());
  });

  it("공유받은 항목은 root 트리로 끌어 놓지 못한다", async () => {
    const db = getDB();
    const now = Date.now();
    const share = { role: "editor" as const, ownerName: "지수", userId: "me", top: true };
    await db.folders.bulkPut([
      { id: "team", name: "팀 기획", parentFolderId: null, remote: true, share, createdAt: now, updatedAt: now },
      { id: "team-sub", name: "회의", parentFolderId: "team", remote: true, share: { ...share, top: false }, createdAt: now, updatedAt: now },
      { id: "mine", name: "일", parentFolderId: null, createdAt: now, updatedAt: now },
    ]);
    await useStorage.getState().saveBoard({ id: "r1", name: "팀 보드", isSystem: false, folderId: "team", remote: true });
    useWorkspace.setState({
      folders: await useStorage.getState().loadFolders(),
      boards: await useStorage.getState().loadBoards(),
    });
    useFinder.getState().openFinder();
    renderFinder();

    // 공유받은 폴더는 사이드바 「공유받은 폴더」 칸에 공유한 사람 이름과 함께 있고, 내 폴더 트리에는 없다.
    const shared = within(document.querySelector("[data-finder-shared]") as HTMLElement);
    expect(shared.getByText("팀 기획")).toBeTruthy();
    expect(shared.getByText("지수")).toBeTruthy();
    expect(locations().queryByText("팀 기획")).toBeNull();

    const root = document.querySelector("[data-finder-tree-root]")!;
    const mineRow = document.querySelector('[data-finder-tree-folder="mine"]')!;
    const teamRow = document.querySelector('[data-finder-tree-folder="team"]')!;

    // 공유받은 꼭대기 폴더 → root, → 내 폴더: 둘 다 받지 않는다.
    expect(dragTo(teamRow, root)).toBe(false);
    expect(dragTo(teamRow, mineRow)).toBe(false);

    // 공유받은 폴더 안 캔버스·폴더 → root 트리: 받지 않는다.
    fireEvent.click(teamRow);
    const boardIcon = await items().findByRole("option", { name: "팀 보드" });
    const subIcon = items().getByRole("option", { name: "회의" });
    expect(dragTo(boardIcon, root)).toBe(false);
    expect(dragTo(boardIcon, mineRow)).toBe(false);
    expect(dragTo(subIcon, root)).toBe(false);

    // 강제로 drop 을 보내도 옮기지 않는다.
    fireEvent.dragStart(boardIcon);
    fireEvent.drop(root);
    fireEvent.dragEnd(boardIcon);

    await new Promise((r) => setTimeout(r, 20));
    expect((await db.boards.get("r1"))?.folderId).toBe("team");
    expect((await db.folders.get("team"))?.parentFolderId).toBeNull();
    expect((await db.folders.get("team-sub"))?.parentFolderId).toBe("team");

    // 같은 공유 폴더 안에서는 옮길 수 있다.
    expect(dragTo(boardIcon, subIcon)).toBe(true);
    await waitFor(async () => expect((await db.boards.get("r1"))?.folderId).toBe("team-sub"));
  });

  it("폴더 이름 바꾸기와 삭제·되돌리기", async () => {
    const id = await useWorkspace.getState().createFolder("여행");
    useFinder.getState().openFinder();
    renderFinder();
    showMine();
    fireEvent.click(items().getByRole("option", { name: "여행" }));
    fireEvent.click(screen.getByLabelText("이름 바꾸기"));
    const input = await screen.findByLabelText("name");
    fireEvent.change(input, { target: { value: "제주" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(useWorkspace.getState().folders.find((f) => f.id === id)?.name).toBe("제주"));

    fireEvent.click(items().getByRole("option", { name: "제주" }));
    fireEvent.click(screen.getByLabelText("삭제"));
    fireEvent.click(await screen.findByText("지우기"));
    await waitFor(() => expect(useWorkspace.getState().folders.some((f) => f.id === id)).toBe(false));
    expect(useWorkspace.getState().pendingFolderUndo).not.toBeNull();
    await useWorkspace.getState().undoFolderRemove();
    await waitFor(() => expect(items().getByRole("option", { name: "제주" })).toBeTruthy());
  });

  it("새 캔버스는 지금 폴더 안에 만들고 지금 캔버스에 머문다", async () => {
    const id = await useWorkspace.getState().createFolder("일");
    useFinder.getState().openFinder();
    renderFinder();
    showMine();
    fireEvent.doubleClick(items().getByRole("option", { name: "일" }));
    create("새 캔버스");
    await waitFor(() => expect(useWorkspace.getState().boards.some((b) => b.folderId === id)).toBe(true));
    expect(useWorkspace.getState().currentBoardId).toBe(SYSTEM_BOARD_ID);
  });
  it("창이 포커스를 쥐고 Delete 가 아래 캔버스로 새지 않는다", async () => {
    await useWorkspace.getState().createFolder("여행");
    useFinder.getState().openFinder();
    renderFinder();
    const win = screen.getByRole("dialog", { name: "Finder" });
    expect(document.activeElement).toBe(win);
    showMine();
    const spy = vi.fn();
    window.addEventListener("keydown", spy);
    fireEvent.mouseDown(items().getByRole("option", { name: "여행" }));
    fireEvent.click(items().getByRole("option", { name: "여행" }));
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    window.removeEventListener("keydown", spy);
    expect(spy).not.toHaveBeenCalled();
    expect(await screen.findByText("폴더를 지울까요?")).toBeTruthy();
  });

  it("검색으로 다른 폴더의 캔버스를 찾아 이름을 바꿀 수 있다", async () => {
    const id = await useWorkspace.getState().createFolder("일");
    await useStorage.getState().saveBoard({ id: "c9", name: "기획안", isSystem: false, folderId: id });
    useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
    useFinder.getState().openFinder();
    renderFinder();
    fireEvent.change(screen.getByLabelText("검색"), { target: { value: "기획" } });
    fireEvent.click(items().getByRole("option", { name: "기획안" }));
    fireEvent.click(screen.getByLabelText("이름 바꾸기"));
    const input = await screen.findByLabelText("name");
    fireEvent.change(input, { target: { value: "기획안 2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(useWorkspace.getState().boards.find((b) => b.id === "c9")?.name).toBe("기획안 2"));
  });

  it("처음 열면 최근 보기다 — 모든 캔버스를 마지막으로 연 순서로 보여 준다", async () => {
    const id = await useWorkspace.getState().createFolder("일");
    await useStorage.getState().saveBoard({ id: "old", name: "옛 캔버스", isSystem: false });
    await useStorage.getState().saveBoard({ id: "new", name: "새 캔버스 A", isSystem: false, folderId: id });
    await useStorage.getState().saveBoard({ id: "old", lastOpenedAt: 1000 });
    await useStorage.getState().saveBoard({ id: "new", lastOpenedAt: Date.now() });
    useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
    useFinder.getState().openFinder();
    renderFinder();
    expect(document.querySelector("[data-finder-title]")?.textContent).toBe("최근");
    const names = items().getAllByRole("option").map((el) => el.getAttribute("aria-label"));
    // 폴더는 최근 보기에 없고, 폴더 안 캔버스도 함께 나온다.
    expect(names).not.toContain("일");
    expect(names.indexOf("새 캔버스 A")).toBeLessThan(names.indexOf("옛 캔버스"));
    expect(within(items().getByRole("option", { name: "옛 캔버스" })).getByText(/열어 봄$/)).toBeTruthy();
  });

  it("캔버스를 더블클릭하면 Finder 가 닫히고 그 캔버스로 간다", async () => {
    await useStorage.getState().saveBoard({ id: "c5", name: "가계부", isSystem: false });
    useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
    const navigate = vi.spyOn(useWorkspace.getState(), "navigateToBoard").mockResolvedValue(undefined as never);
    useFinder.getState().openFinder();
    renderFinder();
    fireEvent.click(items().getByRole("option", { name: "가계부" }));
    expect(screen.getByRole("dialog", { name: "Finder" })).toBeTruthy();
    fireEvent.doubleClick(items().getByRole("option", { name: "가계부" }));
    expect(navigate).toHaveBeenCalledWith("c5");
    expect(screen.queryByRole("dialog", { name: "Finder" })).toBeNull();
    navigate.mockRestore();
  });

  it("사이드바 폴더는 하위 폴더가 있을 때만 펼침 단추가 있다", async () => {
    const parent = await useWorkspace.getState().createFolder("웨딩");
    const leaf = await useWorkspace.getState().createFolder("여행");
    await useWorkspace.getState().createFolder("청첩장", parent);
    useFinder.getState().openFinder();
    renderFinder();
    const row = (id: string) => document.querySelector(`[data-finder-tree-folder="${id}"]`) as HTMLElement;
    expect(within(row(parent)).queryByRole("button")).toBeTruthy();
    expect(within(row(leaf)).queryByRole("button")).toBeNull();
  });

  it("격자와 목록을 바꿔 본다", async () => {
    useFinder.getState().openFinder();
    renderFinder();
    const area = document.querySelector("[data-finder-items]")!;
    expect(area.getAttribute("data-finder-layout")).toBe("grid");
    fireEvent.click(screen.getByLabelText("목록으로 보기"));
    expect(area.getAttribute("data-finder-layout")).toBe("list");
    expect(screen.getByLabelText("목록으로 보기").getAttribute("aria-pressed")).toBe("true");
  });
});
