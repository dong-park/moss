import { afterEach, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { MobileFinderButton } from "@/components/finder/MobileFinderButton";
import { useFinder } from "@/components/finder/finderStore";
import { useWorkspace } from "@/state/workspace";

afterEach(() => {
  useFinder.getState().closeFinder();
});

it("폰 왼쪽 위에 지금 캔버스 이름을 보이고, 누르면 Finder 를 연다", () => {
  useWorkspace.setState({ boards: [{ id: "b1", name: "결혼준비", isSystem: false }], currentBoardId: "b1" } as never);
  render(<I18nProvider locale="ko"><MobileFinderButton /></I18nProvider>);
  const button = screen.getByRole("button", { name: "Finder 열기" });
  expect(button.textContent).toContain("결혼준비");
  fireEvent.click(button);
  expect(useFinder.getState().open).toBe(true);
});
