import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { FinderWindow } from "../FinderWindow";
import { useFinder } from "../finderStore";

// finder-folders N10: 좁은 화면의 Finder 는 화면 전체를 덮는 목록이다(iOS 파일 앱).
vi.mock("@/components/workspace/useCompactControls", () => ({
  useCompactControls: () => true,
  useStackedZoomControls: () => true,
}));
vi.mock("@/state/membership", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/membership")>();
  return { ...actual, syncMyBoards: async () => {} };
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
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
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

const sheet = () => screen.getByRole("dialog", { name: "Finder" });
const row = (name: string) => within(sheet()).getByRole("button", { name: new RegExp(`^${name} (?!메뉴$)`) });
const title = () => document.querySelector("[data-finder-title]")?.textContent;

async function seed() {
  await useStorage.getState().saveBoard({ id: "c1", name: "식전영상", isSystem: false });
  useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
  const ws = useWorkspace.getState();
  const wed = await ws.createFolder("웨딩", null);
  const inv = await ws.createFolder("청첩장", wed);
  const hall = await ws.createFolder("식장", inv);
  return { wed, inv, hall };
}

/** 손가락으로 길게 누른다 — pointerdown 뒤 500ms 넘게 떼지 않는다. */
function longPress(el: Element) {
  vi.useFakeTimers();
  fireEvent.pointerDown(el, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
  act(() => {
    vi.advanceTimersByTime(600);
  });
  fireEvent.pointerUp(el, { pointerType: "touch", clientX: 10, clientY: 10, button: 0 });
  vi.useRealTimers();
}

describe("모바일 Finder", () => {
  it("N11 · openFinderAt 으로 열면 그 폴더에서 시작한다", async () => {
    const { inv } = await seed();
    useFinder.getState().openFinderAt(inv);
    renderFinder();
    await waitFor(() => expect(title()).toBe("청첩장"));
    expect(useFinder.getState().startFolder).toBeNull();
  });

  it("화면 전체를 덮는 목록에서 폴더 3단을 한 단계씩 들어갔다가 ‹ 로 나온다", async () => {
    await seed();
    useFinder.getState().openFinder();
    renderFinder();

    expect(sheet().getAttribute("data-finder-mobile")).toBe("true");
    expect(title()).toBe("root");
    // 데스크톱 사이드바 트리는 없다.
    expect(document.querySelector("[data-finder-locations]")).toBeNull();

    fireEvent.click(row("웨딩"));
    expect(title()).toBe("웨딩");
    fireEvent.click(row("청첩장"));
    expect(title()).toBe("청첩장");
    fireEvent.click(row("식장"));
    expect(title()).toBe("식장");
    expect(within(sheet()).getByText("비어 있어요")).toBeTruthy();

    // ‹ 는 부모 폴더 이름을 단다.
    fireEvent.click(within(sheet()).getByRole("button", { name: "뒤로 청첩장" }));
    expect(title()).toBe("청첩장");
    fireEvent.click(within(sheet()).getByRole("button", { name: "뒤로 웨딩" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "뒤로 root" }));
    expect(title()).toBe("root");
    expect(within(sheet()).queryByRole("button", { name: /^뒤로/ })).toBeNull();
  });

  it("길게 눌러 「옮기기…」로 캔버스를 3단 아래 폴더로 옮긴다", async () => {
    const { hall } = await seed();
    useFinder.getState().openFinder();
    renderFinder();

    longPress(row("식전영상"));
    const menu = await screen.findByRole("menu", { name: "식전영상" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "옮기기…" }));

    const picker = await screen.findByRole("dialog", { name: "옮길 곳 고르기" });
    // 고르는 곳은 폴더만 보인다.
    expect(within(picker).queryByRole("button", { name: /^식전영상/ })).toBeNull();
    // 지금 자리(root)로는 옮기지 못한다.
    expect((within(picker).getByRole("button", { name: "여기로 옮기기" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(picker).getByRole("button", { name: /^웨딩/ }));
    fireEvent.click(within(picker).getByRole("button", { name: /^청첩장/ }));
    fireEvent.click(within(picker).getByRole("button", { name: /^식장/ }));
    fireEvent.click(within(picker).getByRole("button", { name: "여기로 옮기기" }));

    await waitFor(() => expect(useWorkspace.getState().boards.find((b) => b.id === "c1")?.folderId).toBe(hall));
    expect(screen.queryByRole("dialog", { name: "옮길 곳 고르기" })).toBeNull();
    // 목록에서 빠진다.
    await waitFor(() => expect(within(sheet()).queryByRole("button", { name: /^식전영상 캔버스/ })).toBeNull());
  });

  it("길게 눌러 연 메뉴는 손가락을 뗄 때의 click 으로 닫히거나 눌리지 않는다", async () => {
    await seed();
    useFinder.getState().openFinder();
    renderFinder();
    longPress(row("식전영상"));
    const menu = await screen.findByRole("menu", { name: "식전영상" });
    // 뗄 때의 click 이 덮인 바탕이나 메뉴 항목에 떨어진다.
    fireEvent.click(menu.parentElement!, { detail: 1 });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "삭제" }), { detail: 1 });
    expect(screen.getByRole("menu", { name: "식전영상" })).toBeTruthy();
    expect(useWorkspace.getState().deleteDialogBoardId).toBeNull();
    // 새로 누르면 바탕을 눌러 닫힌다.
    fireEvent.pointerDown(menu.parentElement!);
    fireEvent.click(menu.parentElement!, { detail: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("폴더는 자기 안으로 옮기지 못한다", async () => {
    await seed();
    useFinder.getState().openFinder();
    renderFinder();

    longPress(row("웨딩"));
    fireEvent.click(within(await screen.findByRole("menu", { name: "웨딩" })).getByRole("menuitem", { name: "옮기기…" }));
    const picker = await screen.findByRole("dialog", { name: "옮길 곳 고르기" });
    expect((within(picker).getByRole("button", { name: /^웨딩/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("캔버스를 누르면 그 캔버스를 열고 Finder 를 닫는다", async () => {
    await seed();
    const navigate = vi.fn(async () => {});
    const original = useWorkspace.getState().navigateToBoard;
    useWorkspace.setState({ navigateToBoard: navigate } as never);
    onTestFinished(() => useWorkspace.setState({ navigateToBoard: original }));
    useFinder.getState().openFinder();
    renderFinder();
    fireEvent.click(row("식전영상"));
    expect(navigate).toHaveBeenCalledWith("c1");
    expect(useFinder.getState().open).toBe(false);
  });
});
