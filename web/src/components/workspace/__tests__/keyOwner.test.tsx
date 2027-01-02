import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { I18nProvider } from "@/i18n/Provider";
import { BoardDeleteDialog } from "@/components/workspace/BoardDeleteDialog";
import { BoardPicker } from "@/components/workspace/BoardPicker";
import { Canvas } from "@/components/workspace/Canvas";
import { windowOwnsKeys } from "@/components/workspace/keyOwner";
import { MemoExpandDialog } from "@/components/workspace/cards/MemoExpandDialog";
import { ShortcutsBinder } from "@/components/workspace/ShortcutsBinder";
import { StickerPicker } from "@/components/workspace/StickerPicker";
import { useStickerPicker } from "@/components/workspace/stickerPickerStore";
import { ShareControl } from "@/components/share/ShareControl";
import { useAuth } from "@/state/auth";
import { useShare } from "@/state/share";
import { useExportStore } from "@/state/exportStore";
import { SYSTEM_BOARD_ID, useWorkspace, type Card } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { flushAll } from "@/state/cardPersist";
import { resetCollabStore } from "@/state/collab";

/* 키는 맨 위 창만 받는다 — 실제 Canvas·단축키 훅·창을 함께 띄워 window까지 올라온 키를 본다. */

const card = (id: string, over: Partial<Card> = {}): Card =>
  ({ id, kind: "text", x: 0, y: 0, width: 200, height: 200, content: "", title: id, color: "yellow", ...over }) as Card;

const snap = () => {
  const s = useWorkspace.getState();
  return {
    cards: s.cards.map((c) => [c.id, c.title, c.content]),
    selectedIds: s.selectedIds,
    editingId: s.editingId,
  };
};

async function reset() {
  useWorkspace.setState({
    cards: [], selectedIds: [], editingId: null, expandedCardId: null, heldTool: null, trashOpen: false,
    templatePickerOpen: false, deleteDialogBoardId: null, boards: [], currentBoardId: SYSTEM_BOARD_ID,
    viewportByBoard: {}, viewport: { x: 0, y: 0, scale: 1 }, view: "canvas",
  });
  useStickerPicker.setState({ open: false });
  useExportStore.setState({ exportModalOpen: false });
}

beforeEach(async () => {
  Object.defineProperty(navigator, "storage", {
    value: { persist: vi.fn(async () => true), persisted: vi.fn(async () => false), estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })), getDirectory: vi.fn() },
    configurable: true, writable: true,
  });
  resetCollabStore();
  await useStorage.getState().init();
  await useWorkspace.getState().loadFromStorage();
  await reset();
});

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushAll().catch(() => undefined);
  await resetDB();
  resetCollabStore();
  useStorage.setState({ initialized: false, settings: null, quota: null });
  await reset();
});

async function mount(extra?: React.ReactNode) {
  render(
    <I18nProvider locale="ko">
      <Canvas />
      <ShortcutsBinder />
      <BoardPicker />
      <StickerPicker />
      <MemoExpandDialog />
      <BoardDeleteDialog />
      {extra}
    </I18nProvider>,
  );
  await act(async () => { await Promise.resolve(); });
  act(() => useWorkspace.setState({ cards: [card("a"), card("b")], selectedIds: ["a"] }));
}

/** 진짜 키처럼 포커스가 있는 요소에서 시작해 window까지 올린다. */
const press = (key: string, init: KeyboardEventInit = {}) => {
  const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key;
  return act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key, code, ...init }); });
};

const KEYS: [string, KeyboardEventInit?][] = [
  ["Backspace"], ["Delete"], ["q"], ["i"], ["m"], ["Tab"], [" "],
  ["z", { metaKey: true }], ["b", { metaKey: true }], ["n", { metaKey: true }],
  ["E", { metaKey: true, shiftKey: true }], ["N", { metaKey: true, shiftKey: true }], ["e", { metaKey: true }],
];

describe("모달 창이 열려 있으면 뒤의 캔버스가 키를 받지 않는다", () => {
  const windows: [string, () => void][] = [
    ["보드 삭제 확인", () => {
      useWorkspace.setState({ boards: [{ id: "bx", name: "지울 보드" } as never], deleteDialogBoardId: "bx" });
    }],
    ["사진 크게 보기", () => {
      useWorkspace.setState({ cards: [card("a", { kind: "photo", title: undefined }), card("b")], expandedCardId: "a" });
    }],
  ];
  for (const [name, open] of windows) {
    it(`${name} — 카드 수·글·선택이 그대로다`, async () => {
      await mount();
      act(open);
      await screen.findByRole("dialog");
      const before = snap();
      const board = useWorkspace.getState().currentBoardId;
      for (const [key, init] of KEYS) {
        await press(key, init);
        expect(snap(), `${name}: ${key}`).toEqual(before);
      }
      expect(useWorkspace.getState().currentBoardId).toBe(board);
      expect(useWorkspace.getState().templatePickerOpen).toBe(false);
      expect(useExportStore.getState().exportModalOpen).toBe(false);
      // 포커스가 창 밖(body)에 있어도 같다.
      await act(async () => { fireEvent.keyDown(document.body, { key: "Backspace" }); });
      expect(snap()).toEqual(before);
    });
  }

  it("aria-modal로 표시한 직접 그린 창도 막고, 닫으면 단축키가 돌아온다", async () => {
    await mount();
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    const before = snap();
    await press("Backspace");
    await press("q");
    expect(snap()).toEqual(before);
    modal.remove();
    await press("Backspace");
    expect(useWorkspace.getState().cards.map((c) => c.id)).toEqual(["b"]);
  });

  it("마커를 든 채 모달에서 Esc·⌘Z를 눌러도 마커가 그대로다", async () => {
    await mount();
    const undo = vi.fn(() => true);
    const original = useWorkspace.getState().markerUndo;
    act(() => useWorkspace.getState().recordMarkerEdit({ kind: "sticky", noteId: "a", added: [], removed: [] }));
    act(() => useWorkspace.setState({ heldTool: "marker" as never, markerUndo: undo, deleteDialogBoardId: "bx", boards: [{ id: "bx", name: "x" } as never] }));
    await screen.findByRole("dialog");
    await press("z", { metaKey: true });
    expect(undo).not.toHaveBeenCalled();
    await press("Escape");
    expect(useWorkspace.getState().deleteDialogBoardId).toBeNull();
    expect(useWorkspace.getState().heldTool).toBe("marker");
    // 모달이 닫히면 같은 키가 되돌린다 — 위의 "안 불림"이 헛것이 아니다.
    await press("z", { metaKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    useWorkspace.setState({ markerUndo: original, markerUndoStack: [] });
  });

  it("붙여넣기·복사가 뒤로 새지 않는다", async () => {
    await mount();
    act(() => useWorkspace.setState({ deleteDialogBoardId: "bx", boards: [{ id: "bx", name: "x" } as never] }));
    await screen.findByRole("dialog");
    const before = snap();
    const clip = (type: string) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: { items: [], files: [], getData: () => "https://a.com", setData: vi.fn() } });
      act(() => { document.activeElement!.dispatchEvent(e); });
      return e;
    };
    expect(clip("copy").defaultPrevented).toBe(false);
    expect(clip("paste").defaultPrevented).toBe(false);
    expect(snap()).toEqual(before);
  });
});

describe("⌘K 검색", () => {
  const k = () => press("k", { metaKey: true });
  it("펼친 메모 창에서는 열린다", async () => {
    await mount();
    act(() => useWorkspace.setState({ expandedCardId: "a" }));
    await screen.findByRole("dialog");
    await k();
    expect(document.querySelector('input[role="combobox"]')).not.toBeNull();
  });
  it("확인 창 뒤에서는 열리지 않는다", async () => {
    await mount();
    act(() => useWorkspace.setState({ deleteDialogBoardId: "bx", boards: [{ id: "bx", name: "x" } as never] }));
    await screen.findByRole("dialog");
    await k();
    expect(document.querySelector('input[role="combobox"]')).toBeNull();
  });
});

describe("모달이 아닌 창과 메뉴", () => {
  it("공유 창은 포커스가 바탕에 있어도 열린 동안 막고, Esc는 창만 닫는다", async () => {
    await mount(<ShareControl boardId="bs" boardName="벽" role="owner" />);
    act(() => {
      useShare.setState({ byBoard: { bs: { status: "shared", inviteToken: null } as never } });
      useAuth.setState({ user: { id: "u", name: "나" } as never });
    });
    fireEvent.click(document.querySelector("[data-share-trigger]")!);
    expect(document.querySelector("[data-share-popover]")).not.toBeNull();
    const before = snap();
    await press("Backspace");
    await press("q");
    expect(snap()).toEqual(before);
    await press("Escape");
    expect(document.querySelector("[data-share-popover]")).toBeNull();
    expect(snap()).toEqual(before);
    await press("Backspace");
    expect(useWorkspace.getState().cards).toHaveLength(1);
    act(() => { useShare.setState({ byBoard: {} }); useAuth.setState({ user: null }); });
  });

  it("휴지통: Esc는 창만 닫고 선택은 남는다. 한 번 더 누르면 선택이 풀린다", async () => {
    await mount();
    act(() => useWorkspace.setState({ trashOpen: true }));
    await press("Escape");
    expect(useWorkspace.getState().trashOpen).toBe(false);
    expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
    await press("Escape");
    expect(useWorkspace.getState().selectedIds).toEqual([]);
  });

  it("휴지통: 포커스가 캔버스면 단축키가 되고, 창 안이면 안 된다", async () => {
    await mount();
    act(() => useWorkspace.setState({ trashOpen: true }));
    act(() => screen.getByRole("dialog").focus());
    await press("Backspace");
    expect(useWorkspace.getState().cards).toHaveLength(2);
    act(() => (document.activeElement as HTMLElement).blur());
    await press("Backspace");
    expect(useWorkspace.getState().cards).toHaveLength(1);
    expect(useWorkspace.getState().trashOpen).toBe(true);
  });

  it("스티커: Esc는 창만 닫는다. 창 안에 포커스가 있어도 S로 닫힌다", async () => {
    await mount();
    act(() => useStickerPicker.setState({ open: true }));
    await press("Escape");
    expect(useStickerPicker.getState().open).toBe(false);
    expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
    act(() => useStickerPicker.setState({ open: true }));
    act(() => screen.getAllByRole("tab").find((t) => t.closest("[data-sticker-picker]"))!.focus());
    const before = snap();
    await press("s");
    expect(useStickerPicker.getState().open).toBe(false);
    expect(snap()).toEqual(before);
  });

  it("휴지통과 스티커가 함께 열려 있으면 나중에 연 것부터 하나씩 닫힌다", async () => {
    await mount();
    act(() => useWorkspace.setState({ trashOpen: true }));
    act(() => useStickerPicker.setState({ open: true }));
    await press("Escape");
    expect([useStickerPicker.getState().open, useWorkspace.getState().trashOpen]).toEqual([false, true]);
    await press("Escape");
    expect(useWorkspace.getState().trashOpen).toBe(false);
    expect(useWorkspace.getState().selectedIds).toEqual(["a"]);
  });

  it("휴지통 위에 모달이 열리면 Esc는 모달만 닫는다", async () => {
    await mount();
    act(() => useWorkspace.setState({ trashOpen: true }));
    act(() => useWorkspace.setState({ deleteDialogBoardId: "bx", boards: [{ id: "bx", name: "x" } as never] }));
    await press("Escape");
    expect(useWorkspace.getState().deleteDialogBoardId).toBeNull();
    expect(useWorkspace.getState().trashOpen).toBe(true);
  });

  it("한글 조합 중 Esc는 창을 닫지 않는다", async () => {
    await mount();
    act(() => useWorkspace.setState({ trashOpen: true }));
    await press("Escape", { isComposing: true });
    expect(useWorkspace.getState().trashOpen).toBe(true);
  });

  it("+ 메뉴: Esc는 메뉴만 닫고, 메뉴 안의 글자·Backspace는 카드에 가지 않는다", async () => {
    await mount();
    await act(async () => { fireEvent.keyDown(document.querySelector("[data-board-picker-trigger]")!, { key: "Enter" }); });
    await screen.findByRole("menu");
    const before = snap();
    await press("q");
    await press("Backspace");
    expect(snap()).toEqual(before);
    await press("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(snap()).toEqual(before);
  });
});

describe("입력칸이 기본 동작만 막고 넘기는 키는 지금처럼 캔버스가 받는다", () => {
  // 실제 제목 칸의 Esc(편집 끝 + 선택 해제)는 React가 Esc 도중 다시 그려야 해서 브라우저로 확인한다.
  it("입력칸의 처리 표시는 넘기고, 그 밖의 처리 표시는 막는다", () => {
    const owns = (tag: string) => {
      const el = document.createElement(tag);
      document.body.append(el);
      const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      e.preventDefault();
      const result = windowOwnsKeys(e);
      el.remove();
      return result;
    };
    expect(owns("textarea")).toBe(false);
    expect(owns("button")).toBe(true);
  });

  it("할 일 칸의 ⌘Enter는 다음 카드를 만든다", async () => {
    await mount();
    act(() => useWorkspace.setState({ cards: [card("a", { content: "- [ ] 하나" })] }));
    act(() => useWorkspace.getState().enterEditOnSelected());
    act(() => document.querySelector<HTMLElement>("[data-todo-input]")!.focus());
    await press("Enter", { metaKey: true });
    expect(useWorkspace.getState().cards).toHaveLength(2);
  });
});

/* 새 창을 만들 때 표시를 빠뜨리면 여기서 걸린다. */
it("직접 그린 role=dialog는 aria-modal을 달거나 모달이 아닌 창 목록에 있다", () => {
  const NON_MODAL = new Set([
    "workspace/TrashPanel.tsx", "workspace/StickerPicker.tsx", "share/SharePopover.tsx", "finder/FinderWindow.tsx",
    // 캔버스가 없는 화면이다.
    "auth/InviteRoute.tsx", "auth/LoginOnboarding.tsx",
  ]);
  const root = resolve(__dirname, "../..");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? (f === "__tests__" ? [] : walk(p)) : p.endsWith(".tsx") ? [p] : [];
    });
  const missing = walk(root).flatMap((p) => {
    const unmarked = [...readFileSync(p, "utf8").matchAll(/role="dialog"\n(?!\s+aria-modal)/g)];
    const name = relative(root, p);
    return unmarked.length && !NON_MODAL.has(name) ? [name] : [];
  });
  expect(missing).toEqual([]);
});
