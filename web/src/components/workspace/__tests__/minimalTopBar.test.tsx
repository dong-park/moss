import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace } from "@/state/workspace";
import { ViewToggle } from "@/components/workspace/table/ViewToggle";
import { ShareControl } from "@/components/share/ShareControl";

/** 오른쪽 위 공유·보드/표는 바탕 없이 글자만 둔다. 지금 보는 쪽만 굵고 진하다. */
const restClasses = (el: Element) => el.className.split(" ").filter((c) => !c.startsWith("hover:"));

describe("상단 글자 단추", () => {
  it.each(["canvas", "table"] as const)("%s: 회색 바탕이 없고 고른 쪽만 굵다", (view) => {
    useWorkspace.setState({ view });
    render(<I18nProvider locale="ko"><ViewToggle /></I18nProvider>);
    for (const tab of screen.getAllByRole("tab")) {
      expect(restClasses(tab).some((c) => c.startsWith("bg-"))).toBe(false);
      expect(tab.className).toContain("text-[13px]");
      const active = tab.getAttribute("aria-selected") === "true";
      expect(tab.className.includes("font-bold")).toBe(active);
      expect(tab.className.includes("text-[#111111]") && !tab.className.includes("hover:text-[#111111]")).toBe(active);
    }
    useWorkspace.setState({ view: "canvas" });
  });

  it("공유도 바탕 없이 13px 이고 마우스 올림 표시는 남는다", () => {
    render(<I18nProvider locale="ko"><ShareControl boardId="b1" boardName="벽" /></I18nProvider>);
    const share = document.querySelector("[data-share-trigger]")!;
    expect(restClasses(share).some((c) => c.startsWith("bg-"))).toBe(false);
    expect(share.className).toContain("text-[13px]");
    expect(share.className).toContain("hover:bg-black/[0.06]");
  });

  it("태블릿 카드 도구는 배율 숫자 자리를 남긴다", () => {
    const css = readFileSync(join(__dirname, "../mobileCanvas.module.css"), "utf-8");
    expect(css).toMatch(/@media \(pointer: coarse\)\s*{\s*\.actions\[data-compact="false"\]\s*{\s*max-width: calc\(100vw - 184px\)/);
  });
});
