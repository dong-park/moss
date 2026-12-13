import { describe, expect, it } from "vitest";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { agoOf, recentBoards, searchItems, sortBoardsBy, type FinderBoard, type FinderData } from "../finderModel";
import { thumbBounds } from "../BoardThumb";

// 2026-12-13 피그마식 Finder: 최근·검색·정렬·지난 시간·미리보기 영역.

const board = (id: string, name: string, lastOpenedAt: number, extra: Partial<FinderBoard> = {}): FinderBoard => ({
  id,
  name,
  isSystem: false,
  folderId: null,
  lastOpenedAt,
  ...extra,
});

const data: FinderData = {
  folders: [{ id: "f1", name: "웨딩 준비", parentFolderId: null }],
  boards: [
    board(SYSTEM_BOARD_ID, "", 10, { isSystem: true }),
    board("a", "식전영상", 30, { folderId: "f1" }),
    board("b", "가계부", 20),
  ],
};

describe("피그마식 Finder 모델", () => {
  it("최근은 폴더와 상관없이 마지막으로 연 순서다", () => {
    expect(recentBoards(data).map((b) => b.id)).toEqual(["a", "b", SYSTEM_BOARD_ID]);
  });

  it("이름 순 정렬은 기본 캔버스를 맨 앞에 두고, 최근 순은 연 순서다", () => {
    expect(sortBoardsBy(data.boards, "name").map((b) => b.id)).toEqual([SYSTEM_BOARD_ID, "b", "a"]);
    expect(sortBoardsBy(data.boards, "recent").map((b) => b.id)).toEqual(["a", "b", SYSTEM_BOARD_ID]);
  });

  it("검색은 폴더와 캔버스 이름을 대소문자 없이 찾고, 빈 검색은 비어 있다", () => {
    const label = (b: FinderBoard) => (b.isSystem ? "동박" : b.name);
    expect(searchItems(data, "웨딩", label)).toEqual({ folders: [data.folders[0]], boards: [] });
    expect(searchItems(data, "동박", label).boards.map((b) => b.id)).toEqual([SYSTEM_BOARD_ID]);
    expect(searchItems(data, "  ", label)).toEqual({ folders: [], boards: [] });
  });

  it("지난 시간: 방금 · 분 · 시간 · 일, 7일이 넘으면 날짜", () => {
    const now = new Date(2026, 11, 13, 18, 0).getTime();
    expect(agoOf(now - 20_000, now)).toEqual({ key: "justNow" });
    expect(agoOf(now - 5 * 60_000, now)).toEqual({ key: "minutes", count: 5 });
    expect(agoOf(now - 3 * 3_600_000, now)).toEqual({ key: "hours", count: 3 });
    expect(agoOf(now - 2 * 86_400_000, now)).toEqual({ key: "days", count: 2 });
    expect(agoOf(new Date(2026, 10, 1).getTime(), now)).toEqual({ key: "date", month: 11, day: 1 });
  });

  it("미리보기 영역은 카드를 모두 감싸고 여백을 둔다. 카드가 없으면 null", () => {
    expect(thumbBounds([])).toBeNull();
    const b = thumbBounds([
      { id: "1", kind: "text", x: 0, y: 0, width: 100, height: 50 },
      { id: "2", kind: "frame", x: 200, y: 100, width: 100 },
    ])!;
    expect(b.x).toBeLessThan(0);
    expect(b.y).toBeLessThan(0);
    expect(b.x + b.w).toBeGreaterThan(300);
    expect(b.y + b.h).toBeGreaterThan(200);
  });
});
