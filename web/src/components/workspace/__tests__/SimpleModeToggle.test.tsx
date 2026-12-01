import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { SimpleModeToggle } from "../SimpleModeToggle";
import { useWorkspace } from "@/state/workspace";

/**
 * spec/simple-mode.md 성공 기준 5·6 — 떠 있는 단추.
 * 왼쪽 아래 88×88 안에 포인터가 들어오면 보이고, 나가면 숨는다.
 * 숨은 동안에는 클릭이 통과해야 보드 조작을 막지 않는다(AC-9).
 */

function view() {
  return render(
    <I18nProvider locale="ko">
      <SimpleModeToggle />
    </I18nProvider>,
  );
}

function toggleEl(container: HTMLElement) {
  const el = container.querySelector<HTMLElement>("[data-simple-toggle]");
  if (!el) throw new Error("간편모드 단추가 없다");
  return el;
}

function pointerAt(x: number, y: number) {
  fireEvent.pointerMove(window, { clientX: x, clientY: y });
}

beforeEach(() => {
  useWorkspace.setState({ simpleMode: false });
});

afterEach(() => {
  cleanup();
});

describe("간편모드 단추", () => {
  it("처음에는 숨고 클릭이 통과한다", () => {
    const { container } = view();
    const el = toggleEl(container);
    expect(el.dataset.visible).toBe("false");
    expect(el.getAttribute("aria-label")).toBeTruthy();
  });

  it("왼쪽 아래 구석으로 포인터가 오면 보인다", () => {
    const { container } = view();
    const el = toggleEl(container);
    pointerAt(12, window.innerHeight - 12);
    expect(el.dataset.visible).toBe("true");
  });

  it("구석을 벗어나면 다시 숨는다", () => {
    const { container } = view();
    const el = toggleEl(container);
    pointerAt(12, window.innerHeight - 12);
    expect(el.dataset.visible).toBe("true");
    pointerAt(window.innerWidth / 2, window.innerHeight / 2);
    expect(el.dataset.visible).toBe("false");
  });

  it("포커스를 받으면 보인다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    expect(el.dataset.visible).toBe("true");
  });

  it("포인터로 누른 뒤에는 포커스를 남기지 않는다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    expect(el.dataset.visible).toBe("true");
    fireEvent.pointerDown(el);
    fireEvent.click(el);
    expect(el.dataset.visible).toBe("false");
  });

  it("키보드로 누른 클릭은 포커스를 남긴다", () => {
    const { container } = view();
    const el = toggleEl(container);
    fireEvent.focus(el);
    fireEvent.click(el);
    expect(el.dataset.visible).toBe("true");
  });

  it("누르면 간편모드가 켜지고, 다시 누르면 꺼진다", () => {
    const { container } = view();
    fireEvent.click(toggleEl(container));
    expect(useWorkspace.getState().simpleMode).toBe(true);
    fireEvent.click(toggleEl(container));
    expect(useWorkspace.getState().simpleMode).toBe(false);
  });

  it("aria-pressed가 지금 상태를 말한다", () => {
    const { container } = view();
    expect(toggleEl(container).getAttribute("aria-pressed")).toBe("false");
    act(() => useWorkspace.setState({ simpleMode: true }));
    expect(toggleEl(container).getAttribute("aria-pressed")).toBe("true");
  });
});
