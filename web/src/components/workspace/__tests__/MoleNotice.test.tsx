import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { BoardAccessCard, type BlockedBoardAccess } from "../BoardAccessCard";
import { MoleNotice } from "../MoleNotice";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

afterEach(() => {
  cleanup();
  replace.mockClear();
});

const show = (access: BlockedBoardAccess, onRetry?: () => void) =>
  render(
    <I18nProvider locale="ko">
      <BoardAccessCard access={access} onRetry={onRetry} />
    </I18nProvider>,
  );

describe("MoleNotice", () => {
  it("그림은 낭독기가 건너뛰고 대사와 안내만 남는다", () => {
    const { container } = render(<MoleNotice pose="empty" line="일단 여기 둬." body="안내" />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.textContent).toBe("일단 여기 둬.안내");
  });
});

describe("못 여는 보드의 두더지", () => {
  it.each([
    ["not-found", "잘못 팠다.", "wrong", "지워졌거나 주소가 잘못된 보드예요."],
    ["no-access", "여긴 막혀 있네.", "blocked", "멤버가 아니거나 공유가 끝난 보드예요."],
  ] as const)("%s: 대사·그림·안내와 마지막 보드로 가는 단추", (kind, line, pose, body) => {
    const { container } = show({ kind });
    const dialog = screen.getByRole("dialog", { name: line });
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe(body);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(`/mole/${pose}.png`);
    fireEvent.click(screen.getByRole("button", { name: "마지막 보드로" }));
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("offline: 다시 시도만 둔다", () => {
    const onRetry = vi.fn();
    show({ kind: "offline" }, onRetry);
    expect(screen.getByRole("dialog", { name: "길이 끊겼어." })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "마지막 보드로" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
