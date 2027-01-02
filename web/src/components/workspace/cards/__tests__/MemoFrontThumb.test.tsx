import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { useWorkspace } from "@/state/workspace";
import { imageRefs } from "@/state/blocks";

/* ─────────────────────────────────────────────────────────────
 * moss/090 — 메모 앞면에 붙인 이미지가 썸네일로 보인다.
 * 첫 이미지 블록 하나를 작은 썸네일로, 나머지 이미지는 「+N」으로 보인다.
 * 못 읽으면 깨진 그림 대신 자리 표시다. resolveAttachment만 모킹한다.
 * ───────────────────────────────────────────────────────────── */

const resolveAttachment = vi.fn();

vi.mock("@/state/share/attachments", () => ({
  resolveAttachment: (...args: unknown[]) => resolveAttachment(...args),
  onFilesMapChange: () => () => {},
}));

// 앞면은 MarkdownEditor를 쓰지 않지만, 혹시 끌려 들어와도 jsdom에서 돌지 않게 막는다.
vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: () => null,
  ExpandedMarkdownEditor: () => null,
}));

import { renderCard } from "./setupCard";

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

const ONE = ["회의 정리", "", "![](opfs://img1.png)"].join("\n");
const THREE = ["![](opfs://img1.png)", "", "![](opfs://img2.png)", "", "글", "", "![](opfs://img3.png)"].join("\n");

beforeEach(() => {
  resolveAttachment.mockReset();
  (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = vi.fn();
});
afterEach(() => {
  useWorkspace.setState({ expandedCardId: null });
});

describe("imageRefs", () => {
  it("문단 단독 이미지 블록의 저장 참조를 순서대로 돌려준다", () => {
    expect(imageRefs(THREE)).toEqual(["opfs:img1.png", "opfs:img2.png", "opfs:img3.png"]);
    expect(imageRefs("글뿐")).toEqual([]);
  });
});

describe("moss/090 · 메모 앞면 썸네일", () => {
  it("이미지 블록이 1개면 첫 이미지를 썸네일로 그리고 +N은 없다", async () => {
    resolveAttachment.mockResolvedValue({ state: "ready", url: "blob:img1" });
    renderCard("text", { content: ONE, editing: false, card: { title: "오늘 회의 정리" } });
    await flush();
    const thumb = document.querySelector("[data-memo-thumb]");
    expect(thumb).toBeTruthy();
    const img = thumb!.querySelector("img");
    expect(img?.getAttribute("src")).toBe("blob:img1");
    expect(resolveAttachment).toHaveBeenCalledWith("opfs:img1.png");
    expect(document.querySelector("[data-memo-thumb-more]")).toBeNull();
    // 제목도 그대로 보인다.
    expect(screen.getByText("오늘 회의 정리")).toBeTruthy();
  });

  it("이미지가 3개면 첫 이미지 옆에 +2가 보인다", async () => {
    resolveAttachment.mockResolvedValue({ state: "ready", url: "blob:img1" });
    renderCard("text", { content: THREE, editing: false });
    await flush();
    expect(resolveAttachment).toHaveBeenCalledWith("opfs:img1.png");
    expect(resolveAttachment).not.toHaveBeenCalledWith("opfs:img2.png");
    expect(document.querySelector("[data-memo-thumb-more]")?.textContent).toBe("+2");
  });

  it("이미지가 없는 메모 앞면에는 썸네일이 없다", async () => {
    renderCard("text", { content: "그냥 본문", editing: false, card: { title: "제목" } });
    await flush();
    expect(document.querySelector("[data-memo-thumb]")).toBeNull();
    expect(document.querySelector("img:not([data-memo-paper])")).toBeNull();
    expect(resolveAttachment).not.toHaveBeenCalled();
  });

  it("첨부를 찾지 못하면 깨진 그림 대신 자리 표시가 보인다", async () => {
    resolveAttachment.mockResolvedValue({ state: "missing", url: null });
    renderCard("text", { content: ONE, editing: false, card: { title: "오늘 회의 정리" } });
    await flush();
    const thumb = document.querySelector("[data-memo-thumb]");
    expect(thumb?.querySelector("img")).toBeNull();
    expect(thumb?.querySelector("[data-memo-thumb-fallback]")).toBeTruthy();
    expect(screen.getByText("오늘 회의 정리")).toBeTruthy();
  });

  it("주소는 받았는데 그림을 못 읽으면(onError) 자리 표시로 바뀐다", async () => {
    resolveAttachment.mockResolvedValue({ state: "ready", url: "blob:broken" });
    renderCard("text", { content: THREE, editing: false });
    await flush();
    const img = document.querySelector("[data-memo-thumb] img")!;
    fireEvent.error(img);
    expect(document.querySelector("[data-memo-thumb] img")).toBeNull();
    expect(document.querySelector("[data-memo-thumb-fallback]")).toBeTruthy();
    expect(document.querySelector("[data-memo-thumb-more]")?.textContent).toBe("+2");
  });

  it("썸네일을 누르면 메모 창이 열린다", async () => {
    resolveAttachment.mockResolvedValue({ state: "ready", url: "blob:img1" });
    renderCard("text", { content: ONE, editing: false, card: { id: "c1" } });
    await flush();
    fireEvent.click(document.querySelector("[data-memo-thumb]")!);
    expect(useWorkspace.getState().expandedCardId).toBe("c1");
  });
});
