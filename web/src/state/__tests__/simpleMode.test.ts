import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspace } from "@/state/workspace";

/**
 * spec/simple-mode.md 성공 기준 7·9 — 간편모드 상태.
 * 캔버스 화면에서만 쓰는 in-memory 상태다. 표 보기로 바꾸면 풀린다.
 */
beforeEach(() => {
  useWorkspace.setState({ simpleMode: false, view: "canvas" });
});

describe("간편모드 상태", () => {
  it("기본은 꺼짐이다", () => {
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });

  it("setSimpleMode로 켜고 끈다", () => {
    useWorkspace.getState().setSimpleMode(true);
    expect(useWorkspace.getState().simpleMode).toBe(true);
    useWorkspace.getState().setSimpleMode(false);
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });

  it("toggleSimpleMode가 두 번이면 제자리다", () => {
    const { toggleSimpleMode } = useWorkspace.getState();
    toggleSimpleMode();
    expect(useWorkspace.getState().simpleMode).toBe(true);
    toggleSimpleMode();
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });

  it("표 보기로 바꾸면 간편모드가 풀린다", () => {
    useWorkspace.setState({ simpleMode: true });
    useWorkspace.getState().setView("table");
    const s = useWorkspace.getState();
    expect(s.view).toBe("table");
    expect(s.simpleMode).toBe(false);
  });

  it("캔버스로 돌아와도 저절로 켜지지 않는다", () => {
    useWorkspace.getState().setView("table");
    useWorkspace.getState().setView("canvas");
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });
});
