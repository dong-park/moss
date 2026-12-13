import { describe, expect, it } from "vitest";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { canDropOn, childrenOf, folderPath, itemCount, receivedTops, type FinderData } from "../finderModel";

// finder-folders N6: Finder 트리와 끌어 놓기 판정.

const share = (top: boolean, role: "owner" | "editor" = "editor") => ({
  role,
  ownerName: "지수",
  userId: "me",
  top,
});

function data(): FinderData {
  return {
    folders: [
      { id: "wed", name: "웨딩", parentFolderId: null },
      { id: "wed-a", name: "청첩장", parentFolderId: "wed" },
      { id: "wed-b", name: "식장", parentFolderId: "wed-a" },
      { id: "mine-shared", name: "가족", parentFolderId: null, share: share(true, "owner") },
      // 남이 나에게 공유한 폴더 줄
      { id: "team", name: "팀 기획", parentFolderId: null, remote: true, share: share(true) },
      { id: "team-sub", name: "회의", parentFolderId: "team", remote: true, share: share(false) },
    ],
    boards: [
      { id: SYSTEM_BOARD_ID, name: "", isSystem: true, folderId: null },
      { id: "c1", name: "식전영상", isSystem: false, folderId: null },
      { id: "c2", name: "청첩장 시안", isSystem: false, folderId: "wed-a" },
      { id: "r1", name: "팀 보드", isSystem: false, folderId: "team", remote: true },
      { id: "r2", name: "따로 받은 캔버스", isSystem: false, folderId: null, remote: true },
      { id: "own-remote", name: "다른 기기 캔버스", isSystem: false, folderId: null, remote: true },
    ],
    isOwnBoard: (id) => id === "own-remote",
  };
}

describe("Finder 트리", () => {
  it("root 에는 내 폴더와 캔버스만 있고 공유받은 항목은 없다", () => {
    const c = childrenOf(data(), null);
    expect(c.folders.map((f) => f.id)).toEqual(["mine-shared", "wed"]);
    expect(c.boards.map((b) => b.id)).toEqual([SYSTEM_BOARD_ID, "own-remote", "c1"]);
  });

  it("공유받은 폴더 칸에는 공유받은 꼭대기와 따로 받은 캔버스가 있다", () => {
    const r = receivedTops(data());
    expect(r.folders.map((f) => f.id)).toEqual(["team"]);
    expect(r.boards.map((b) => b.id)).toEqual(["r2"]);
  });

  it("폴더 3단의 경로와 항목 수", () => {
    expect(folderPath(data(), "wed-b").map((f) => f.name)).toEqual(["웨딩", "청첩장", "식장"]);
    expect(itemCount(data(), "wed-a")).toBe(2);
    expect(itemCount(data(), "team")).toBe(2);
  });
});

describe("끌어 놓기", () => {
  it("내 캔버스·폴더는 내 폴더와 root 로 놓을 수 있다", () => {
    const d = data();
    expect(canDropOn(d, { kind: "board", id: "c1" }, "wed-b")).toBe(true);
    expect(canDropOn(d, { kind: "board", id: "c2" }, null)).toBe(true);
    expect(canDropOn(d, { kind: "folder", id: "wed-b" }, null)).toBe(true);
  });

  it("공유받은 항목은 root 트리로 끌어 놓지 못한다", () => {
    const d = data();
    // root 자체
    expect(canDropOn(d, { kind: "board", id: "r1" }, null)).toBe(false);
    expect(canDropOn(d, { kind: "folder", id: "team" }, null)).toBe(false);
    expect(canDropOn(d, { kind: "folder", id: "team-sub" }, null)).toBe(false);
    expect(canDropOn(d, { kind: "board", id: "r2" }, null)).toBe(false);
    // root 트리 안의 내 폴더
    expect(canDropOn(d, { kind: "board", id: "r1" }, "wed")).toBe(false);
    expect(canDropOn(d, { kind: "folder", id: "team-sub" }, "wed-b")).toBe(false);
    expect(canDropOn(d, { kind: "board", id: "r2" }, "wed")).toBe(false);
    // 내가 공유한 폴더도 root 트리다
    expect(canDropOn(d, { kind: "board", id: "r1" }, "mine-shared")).toBe(false);
  });

  it("공유받은 항목은 같은 공유 폴더 안에서는 옮길 수 있다", () => {
    expect(canDropOn(data(), { kind: "board", id: "r1" }, "team-sub")).toBe(true);
  });

  it("폴더를 자기 아래로, 기본 캔버스를 어디로도, 제자리로는 놓지 못한다", () => {
    const d = data();
    expect(canDropOn(d, { kind: "folder", id: "wed" }, "wed-b")).toBe(false);
    expect(canDropOn(d, { kind: "folder", id: "wed" }, "wed")).toBe(false);
    expect(canDropOn(d, { kind: "board", id: SYSTEM_BOARD_ID }, "wed")).toBe(false);
    expect(canDropOn(d, { kind: "board", id: "c2" }, "wed-a")).toBe(false);
  });
});
