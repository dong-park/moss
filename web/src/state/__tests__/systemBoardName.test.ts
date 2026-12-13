import { afterEach, describe, expect, it } from "vitest";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { systemBoardName } from "@/state/systemBoardName";
import { useAuth } from "@/state/auth/store";

const row = (id: string, name: string) => ({ id, name });

afterEach(() => {
  useAuth.setState({ user: null });
});

describe("systemBoardName — 기본 캔버스의 표시 이름", () => {
  it("로그인하지 않았고 저장된 이름이 없으면 '기본 캔버스'", () => {
    expect(systemBoardName([])).toBe("기본 캔버스");
    expect(systemBoardName([row(SYSTEM_BOARD_ID, "")])).toBe("기본 캔버스");
    expect(systemBoardName([row(SYSTEM_BOARD_ID, "   ")])).toBe("기본 캔버스");
  });

  it("'내 벽' 문구는 쓰지 않는다", () => {
    expect(systemBoardName([])).not.toContain("내 벽");
  });

  it("로그인했으면 계정 이름", () => {
    useAuth.setState({ user: { id: "u1", name: "동환", avatar: null } });
    expect(systemBoardName([])).toBe("동환");
  });

  it("계정 이름을 직접 넘길 수 있다", () => {
    expect(systemBoardName([], undefined, " 수진 ")).toBe("수진");
    expect(systemBoardName([], undefined, "  ")).toBe("기본 캔버스");
  });

  it("사용자가 바꾼 이름이 계정 이름보다 먼저다", () => {
    useAuth.setState({ user: { id: "u1", name: "동환", avatar: null } });
    expect(systemBoardName([row(SYSTEM_BOARD_ID, " 이직 고민 ")])).toBe("이직 고민");
  });

  it("다른 보드의 이름은 쓰지 않는다", () => {
    expect(systemBoardName([row("other", "팀 보드")])).toBe("기본 캔버스");
  });

  it("Map도 받는다", () => {
    const map = new Map([[SYSTEM_BOARD_ID, row(SYSTEM_BOARD_ID, "일상")]]);
    expect(systemBoardName(map)).toBe("일상");
    expect(systemBoardName(new Map())).toBe("기본 캔버스");
  });

  it("넘겨 준 번역기를 쓴다", () => {
    const t = (key: string) => `[${key}]`;
    expect(systemBoardName([], t)).toBe("[workspace.boardPicker.system]");
  });
});
