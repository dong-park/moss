import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";

const resolveAttachment = vi.fn();
vi.mock("@/state/share/attachments", () => ({
  resolveAttachment: (...a: unknown[]) => resolveAttachment(...a),
  onFilesMapChange: () => () => {},
}));
const requestPreview = vi.fn();
const dropBrokenPreview = vi.fn();
vi.mock("@/state/photoPreview", () => ({
  requestPreview: (...a: unknown[]) => requestPreview(...a),
  dropBrokenPreview: (...a: unknown[]) => dropBrokenPreview(...a),
}));

import { PhotoCardContent } from "../photo/Content";
import { PhotoLightbox } from "../photo/PhotoLightbox";
import { renderCard } from "./setupCard";

const card = { id: "p1", kind: "photo", x: 0, y: 0, width: 240, height: 180, content: "", attachmentRef: "opfs:x.jpg" } as Card;
const show = () =>
  render(<I18nProvider locale="ko"><PhotoCardContent card={card} editing={false} onChange={vi.fn()} onCommitEdit={vi.fn()} /></I18nProvider>);
const flush = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)));
const srcs = () => [...document.querySelectorAll<HTMLImageElement>("[data-photo-image] img")].map((i) => i.src);
const zoom = (scale: number) => act(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale } }));

const live = new Set<string>();
beforeEach(() => {
  let n = 0;
  live.clear();
  URL.createObjectURL = vi.fn(() => { const u = `blob:preview${++n}`; live.add(u); return u; });
  URL.revokeObjectURL = vi.fn((u: string) => void live.delete(u));
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  resolveAttachment.mockReset().mockImplementation(async () => {
    live.add("blob:original");
    return { state: "ready", url: "blob:original", storedRef: "opfs:board__x.jpg" };
  });
  requestPreview.mockReset().mockResolvedValue(new Blob(["p"], { type: "image/jpeg" }));
  dropBrokenPreview.mockReset();
  useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 0.3 } });
});
afterEach(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } }));

describe("판의 사진 카드", () => {
  it("실제로 저장된 파일의 미리보기를 그리고 원본은 그리지 않는다", async () => {
    show();
    await flush();
    expect(srcs()).toEqual(["blob:preview1"]);
    expect(requestPreview.mock.calls[0][0]).toBe("opfs:board__x.jpg");
  });

  it.each([["미리보기", true], ["원본", false]])("%s의 실제 크기를 알면 잘린 카드를 사진 비율로 맞춘다", async (_, hasPreview) => {
    if (!hasPreview) requestPreview.mockResolvedValue(null);
    useWorkspace.setState({ cards: [card] });
    show();
    await flush();
    const img = document.querySelector<HTMLImageElement>("[data-photo-image] img")!;
    Object.defineProperty(img, "naturalWidth", { value: 640 });
    Object.defineProperty(img, "naturalHeight", { value: 80 });
    fireEvent.load(img);
    expect(useWorkspace.getState().cards[0]).toMatchObject({ width: 240, height: 30, y: 75 });
    useWorkspace.setState({ cards: [] });
  });

  it("만드는 동안에는 원본을 그리지 않는다", async () => {
    requestPreview.mockReturnValue(new Promise(() => {}));
    show();
    await flush();
    expect(srcs()).toEqual([]);
  });

  it("미리보기를 쓸 수 없으면 원본을 그린다", async () => {
    requestPreview.mockResolvedValue(null);
    show();
    await flush();
    expect(srcs()).toEqual(["blob:original"]);
  });

  it("미리보기가 깨졌으면 지우고 원본을 그린다", async () => {
    show();
    await flush();
    fireEvent.error(document.querySelector("[data-photo-image] img")!);
    expect(srcs()).toEqual(["blob:original"]);
    expect(dropBrokenPreview).toHaveBeenCalledWith("opfs:board__x.jpg");
  });

  it("확대하면 미리보기 위에 원본을 얹고, 줄이면 걷는다", async () => {
    show();
    await flush();
    const preview = document.querySelector("[data-photo-image] img");
    zoom(2);
    expect(srcs()).toEqual(["blob:preview1"]); // 확대하는 도중에는 바꾸지 않는다
    await flush(200);
    expect(srcs()).toEqual(["blob:preview1", "blob:original"]);
    expect(document.querySelector("[data-photo-image] img")).toBe(preview); // 밑그림이 그대로라 깜빡이지 않는다
    const [a, b] = document.querySelectorAll("[data-photo-image] img");
    expect(a.className).toBe(b.className); // 같은 자리, 같은 크기
    zoom(0.3);
    await flush(200);
    expect(srcs()).toEqual(["blob:preview1"]);
  });

  it("투명한 사진은 원본이 그려진 뒤 밑의 미리보기를 숨긴다", async () => {
    requestPreview.mockResolvedValue(new Blob(["p"], { type: "image/png" }));
    show();
    await flush();
    zoom(2);
    await flush(200);
    const [preview, original] = document.querySelectorAll<HTMLImageElement>("[data-photo-image] img");
    expect(preview.style.visibility).toBe("");
    original.decode = async () => {};
    fireEvent.load(original);
    await flush();
    expect(preview.style.visibility).toBe("hidden");
  });

  it("10번 열고 닫아도 blob URL이 남지 않는다", async () => {
    for (let i = 0; i < 10; i++) {
      const ui = show();
      await flush();
      ui.unmount();
    }
    expect(live.size).toBe(0);
    expect(requestPreview.mock.calls.every(([, o]) => o.signal.aborted)).toBe(true);
  });
});

describe("다른 자리", () => {
  it("크게 보기는 원본을 쓴다", async () => {
    render(<I18nProvider locale="ko"><PhotoLightbox card={card} onClose={vi.fn()} /></I18nProvider>);
    await flush();
    expect([...document.querySelectorAll<HTMLImageElement>("[role=dialog] img")].map((i) => i.src)).toEqual(["blob:original"]);
    expect(requestPreview).not.toHaveBeenCalled();
  });

  it("메모 앞면 썸네일도 미리보기를 쓴다", async () => {
    renderCard("text", { content: "![](opfs://x.jpg)", editing: false });
    await flush();
    const imgs = document.querySelectorAll<HTMLImageElement>("[data-memo-thumb] img");
    expect([...imgs].map((i) => i.src)).toEqual(["blob:preview1"]);
  });
});

it("사진 위에 쓴 글씨는 크게 볼 때도 보인다", async () => {
  const overlay = JSON.stringify({ paths: [{ points: [{ x: 100, y: 100 }, { x: 900, y: 100 }], color: "red", width: "mid" }] });
  render(<I18nProvider locale="ko"><PhotoLightbox card={{ ...card, overlay }} onClose={vi.fn()} /></I18nProvider>);
  await flush();
  const ink = document.querySelector("[data-photo-ink]")!;
  expect(ink.getAttribute("viewBox")).toBe("0 0 1000 750");
  expect(ink.querySelectorAll("path")).toHaveLength(1);
});
