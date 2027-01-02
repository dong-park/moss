import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderCard } from "./setupCard";
import { MEMO_COLORS, memoTint } from "@/components/workspace/memoVariety";
import { cacheMemoPapers, MEMO_PAPER_URLS } from "@/components/workspace/cards/_shared/memoPaper";

/**
 * FEAT-memo-variety AC-2 — 앞면 종이.
 * 색은 종이 그림에 미리 입혀 둔다. 카드마다 mask와 multiply를 걸면 WebKit이 판을 열 때 멈춘다.
 * 입힌 결과가 multiply·mask와 같은지는 memoPaperFiles.test.ts가 픽셀로 본다.
 */
vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({ value }: { value: string }) => (
    <div data-testid="md">{value}</div>
  ),
  ExpandedMarkdownEditor: () => null,
}));

const paperOf = (color?: string) => `cards/v2/text-${memoTint(color).slice(1)}.webp`;
const COLORS = [undefined, ...Object.keys(MEMO_COLORS)];

const paperIn = (container: HTMLElement) => container.querySelector("[data-memo-paper]") as HTMLImageElement;

describe("FEAT-memo-variety · 색을 입힌 종이", () => {
  it.each(COLORS)("AC-2: %s 메모는 그 색 종이 그림 한 장을 카드 상자에 맞춰 늘려 쓴다", (color) => {
    const { container } = renderCard("text", { content: "안녕", editing: false, card: { color } });
    const paper = paperIn(container);
    expect(paper.getAttribute("src")).toBe(`/${paperOf(color)}`);
    for (const cls of ["absolute", "inset-0", "h-full", "w-full"]) expect(paper.className).toContain(cls);
    expect(existsSync(resolve(process.cwd(), "public", paperOf(color)))).toBe(true);
  });

  it("모르는 색은 기본 노랑 종이다", () => {
    const { container } = renderCard("text", { content: "안녕", editing: false, card: { color: "#ff0000" } });
    expect(paperIn(container).getAttribute("src")).toContain(paperOf());
  });

  it("카드마다 mask나 색 섞기를 걸지 않는다", () => {
    const { container } = renderCard("text", { content: "안녕", editing: false, card: { color: "blue" } });
    for (const el of container.querySelectorAll<HTMLElement>("*")) {
      const css = el.getAttribute("style") ?? "";
      expect(css).not.toMatch(/mask|blend/);
    }
  });

  it("AC-2: 종이는 클릭을 가로채지 않고 글자보다 아래에 있다", () => {
    const { container } = renderCard("text", { content: "본문", editing: false });
    const paper = paperIn(container);
    expect(paper.className).toContain("pointer-events-none");
    expect(paper.style.zIndex).toBe("-1");
    expect((container.firstChild as HTMLElement).style.isolation).toBe("isolate");
  });

  // 같은 img의 주소만 바꾸면 브라우저가 새 그림을 받을 때까지 옛 그림을 보여 준다.
  it("색을 바꿔도 종이 요소를 새로 만들지 않고, 그림을 늦게 풀지 않는다", () => {
    const { container, rerenderWith } = renderCard("text", { content: "안녕", editing: false });
    const paper = paperIn(container);
    rerenderWith({ card: { color: "lime" } });
    expect(paperIn(container)).toBe(paper);
    expect(paper.getAttribute("src")).toContain(paperOf("lime"));
    expect(paper.getAttribute("decoding")).toBe("sync");
  });
});

describe("cacheMemoPapers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  const stub = (ok: boolean) => {
    const loaded: string[] = [];
    Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve() }, configurable: true });
    vi.stubGlobal("caches", { match: async (url: string) => (url === MEMO_PAPER_URLS[0] ? new Response() : undefined) });
    vi.stubGlobal(
      "Image",
      class {
        onload?: () => void;
        onerror?: () => void;
        set src(url: string) {
          loaded.push(url);
          queueMicrotask(() => (ok ? this.onload : this.onerror)?.());
        }
      },
    );
    return loaded;
  };

  it("저장되지 않은 종이만 받는다", async () => {
    const loaded = stub(true);
    await cacheMemoPapers();
    expect(loaded).toEqual(MEMO_PAPER_URLS.slice(1));
    expect(MEMO_PAPER_URLS).toHaveLength(6);
  });

  it("오프라인이면 첫 실패에서 조용히 멈춘다", async () => {
    const loaded = stub(false);
    await cacheMemoPapers();
    expect(loaded).toEqual(MEMO_PAPER_URLS.slice(1, 2));
  });
});
