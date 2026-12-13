import { beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import {
  CANVAS_TABS_KEY,
  closeTab,
  loadTabs,
  openTab,
  useCanvasTabs,
} from "@/state/canvasTabs";

beforeEach(() => {
  localStorage.clear();
  useCanvasTabs.setState(loadTabs());
});

describe("canvasTabs — 탭 줄 상태", () => {
  it("탭을 열면 끝에 붙고 그 탭이 마지막 탭이 된다", () => {
    let s = openTab({ ids: [], active: null }, "a");
    s = openTab(s, "b");
    s = openTab(s, "a");
    expect(s).toEqual({ ids: ["a", "b"], active: "a" });
  });

  it("고른 탭을 닫으면 오른쪽 이웃, 없으면 왼쪽 이웃을 연다", () => {
    const s = { ids: ["a", "b", "c"], active: "b" };
    expect(closeTab(s, "b")).toEqual({ state: { ids: ["a", "c"], active: "c" }, next: "c" });
    const t = { ids: ["a", "b", "c"], active: "c" };
    expect(closeTab(t, "c").next).toBe("b");
  });

  it("고르지 않은 탭을 닫으면 지금 탭에 머문다", () => {
    expect(closeTab({ ids: ["a", "b"], active: "a" }, "b")).toEqual({
      state: { ids: ["a"], active: "a" },
      next: "a",
    });
  });

  it("마지막 탭을 닫으면 기본 캔버스를 연다", () => {
    expect(closeTab({ ids: ["a"], active: "a" }, "a")).toEqual({
      state: { ids: [SYSTEM_BOARD_ID], active: SYSTEM_BOARD_ID },
      next: SYSTEM_BOARD_ID,
    });
  });

  it("이웃은 보이는 탭에서만 고른다 — 지운 캔버스 id로 가지 않는다", () => {
    const shown = (id: string) => id !== "gone";
    const s = { ids: ["a", "b", "gone", "c"], active: "b" };
    expect(closeTab(s, "b", shown)).toEqual({
      state: { ids: ["a", "gone", "c"], active: "c" },
      next: "c",
    });
    const t = { ids: ["a", "b", "gone"], active: "b" };
    expect(closeTab(t, "b", shown).next).toBe("a");
  });

  it("보이는 탭이 안 남으면 기본 캔버스를 연다(안 보이는 id는 저장에 남긴다)", () => {
    const shown = (id: string) => id !== "gone";
    expect(closeTab({ ids: ["gone", "a"], active: "a" }, "a", shown)).toEqual({
      state: { ids: ["gone", SYSTEM_BOARD_ID], active: SYSTEM_BOARD_ID },
      next: SYSTEM_BOARD_ID,
    });
  });

  it("지금 탭이 안 보이는 id면 머물지 않고 보이는 이웃으로 간다", () => {
    const shown = (id: string) => id !== "gone";
    expect(closeTab({ ids: ["a", "b"], active: "gone" }, "b", shown).next).toBe("a");
  });

  it("열린 탭과 순서, 마지막 탭을 이 기기(localStorage)에 기억한다", () => {
    const { open } = useCanvasTabs.getState();
    open("a");
    open("b");
    open("c");
    open("b");
    expect(JSON.parse(localStorage.getItem(CANVAS_TABS_KEY)!)).toEqual({
      ids: ["a", "b", "c"],
      active: "b",
    });
    // 새로고침: 저장된 값에서 다시 읽는다.
    expect(loadTabs()).toEqual({ ids: ["a", "b", "c"], active: "b" });
  });

  it("저장값이 깨졌으면 빈 탭 줄로 시작한다", () => {
    localStorage.setItem(CANVAS_TABS_KEY, "{oops");
    expect(loadTabs()).toEqual({ ids: [], active: null });
    localStorage.setItem(CANVAS_TABS_KEY, JSON.stringify({ ids: [1, "a", "a"], active: 3 }));
    expect(loadTabs()).toEqual({ ids: ["a"], active: null });
  });
});
