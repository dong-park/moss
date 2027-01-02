import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { encodeFrameContent } from "@/state/frameContent";
import { useWorkspace, type Card } from "@/state/workspace";

const live = new Set<string>();
vi.mock("@/state/share/attachments", () => ({
  resolveAttachment: async (ref: string) => {
    const url = `blob:original-${ref.slice(5)}`;
    live.add(url);
    return { state: "ready", url, storedRef: `opfs:board__${ref.slice(5)}` };
  },
  onFilesMapChange: () => () => {},
}));
const requestPicture = vi.fn();
const dropBrokenPreview = vi.fn();
vi.mock("@/state/photoPreview", () => ({
  requestPicture: (...a: unknown[]) => requestPicture(...a),
  dropBrokenPreview: (...a: unknown[]) => dropBrokenPreview(...a),
}));

import { FrameCardContent } from "../Content";

// 2배 화면: 100%면 2000px, 300%면 6000px이 든다.
const frame = (ref?: string): Card =>
  ({ id: "f1", kind: "frame", x: 0, y: 0, width: 1000, height: 750, content: encodeFrameContent({ name: "판" }), attachmentRef: ref }) as Card;
const ui = (ref?: string) => <I18nProvider locale="ko"><FrameCardContent card={frame(ref)} /></I18nProvider>;
const flush = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)));
/** 원본 주소, 밑그림, 확대가 멈춘 판정, 선명한 그림이 차례로 온다. act 하나가 한 단계를 반영한다. */
const settle = async () => {
  for (const ms of [0, 0, 200, 0]) await flush(ms);
};
const imgs = () => [...document.querySelectorAll<HTMLImageElement>("[data-frame-bg] img")];
const srcs = () => imgs().map((i) => i.src);
const zoom = async (scale: number) => {
  act(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale } }));
  await flush(200);
};
const sizesAsked = () => requestPicture.mock.calls.map((c) => c[1]);

let pictures: Record<string, Blob | "original" | null>;
beforeEach(() => {
  live.clear();
  let n = 0;
  URL.createObjectURL = vi.fn((b: Blob) => { const u = `blob:${(b as File).name}-${++n}`; live.add(u); return u; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((u: string) => void live.delete(u));
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  pictures = {
    background: new File(["a"], "base", { type: "image/jpeg" }),
    backgroundZoomed: new File(["b"], "sharp", { type: "image/jpeg" }),
  };
  requestPicture.mockReset().mockImplementation(async (_ref: string, size: string) => pictures[size]);
  dropBrokenPreview.mockReset();
  useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } });
});
afterEach(() => useWorkspace.setState({ viewport: { x: 0, y: 0, scale: 1 } }));

describe("판 배경은 줄인 그림으로 그린다", () => {
  it("평소에는 저장된 파일의 배경용 미리보기만 그린다", async () => {
    render(ui("opfs:x.jpg"));
    await flush();
    expect(srcs()).toEqual(["blob:base-1"]);
    expect(requestPicture.mock.calls.map((c) => c.slice(0, 2))).toEqual([["opfs:board__x.jpg", "background"]]);
    expect(imgs()[0].className).toContain("object-fill");
    expect(imgs()[0].className).toContain("pointer-events-none");
  });

  it("확대하면 더 선명한 그림을 얹고, 원본은 그리지 않고, 줄이면 놓아준다", async () => {
    render(ui("opfs:x.jpg"));
    await flush();
    const base = imgs()[0];
    await zoom(3);
    expect(srcs()).toEqual(["blob:base-1", "blob:sharp-2"]);
    expect(imgs()[0]).toBe(base); // 밑그림이 그대로라 깜빡이지 않는다
    expect(imgs()[1].className).toBe(base.className); // 같은 자리, 같은 크기
    await zoom(0.5);
    expect(srcs()).toEqual(["blob:base-1"]);
    expect(live.has("blob:sharp-2")).toBe(false);
    await zoom(3);
    expect(srcs()).toEqual(["blob:base-1", "blob:sharp-3"]);
  });

  it("확대한 채로 열어도 만드는 동안 원본을 그리지 않는다", async () => {
    requestPicture.mockReturnValue(new Promise(() => {}));
    await zoom(3);
    render(ui("opfs:x.jpg"));
    await settle();
    expect(srcs()).toEqual([]);
    expect(sizesAsked()).toEqual(["background"]); // 큰 그림은 밑그림 다음에 만든다
  });

  it("밑그림을 만드는 동안 확대했다가 줄이면 큰 그림을 만들지 않는다", async () => {
    let give: (b: Blob) => void = () => {};
    requestPicture.mockImplementation((_r: string, size: string) =>
      size === "background" ? new Promise((r) => { give = r; }) : Promise.resolve(pictures.backgroundZoomed));
    await zoom(3);
    render(ui("opfs:x.jpg"));
    await settle();
    await zoom(0.5);
    give(pictures.background as Blob);
    await settle();
    expect(srcs()).toEqual(["blob:base-1"]);
    expect(sizesAsked()).toEqual(["background"]);
  });

  it("선명한 그림을 만드는 동안 다시 줄이면 기다리지 않는다", async () => {
    let give: (b: Blob) => void = () => {};
    requestPicture.mockImplementation((_r: string, size: string) =>
      size === "background" ? Promise.resolve(pictures.background) : new Promise((r) => { give = r; }));
    render(ui("opfs:x.jpg"));
    await flush();
    await zoom(3);
    expect(srcs()).toEqual(["blob:base-1"]);
    await zoom(0.5);
    expect(requestPicture.mock.calls[1][2].signal.aborted).toBe(true);
    give(pictures.backgroundZoomed as Blob);
    await flush();
    expect(srcs()).toEqual(["blob:base-1"]);
    expect(live.has("blob:sharp-2")).toBe(false);
  });

  it("원본이 4096px 이하면 확대할 때 원본을 얹는다", async () => {
    pictures.backgroundZoomed = "original";
    render(ui("opfs:x.jpg"));
    await flush();
    await zoom(3);
    expect(srcs()).toEqual(["blob:base-1", "blob:original-x.jpg"]);
  });

  it("줄일 수 없는 형식이나 실패는 지금처럼 원본만 그린다", async () => {
    for (const result of ["original", null] as const) {
      pictures.background = result;
      const view = render(ui("opfs:x.gif"));
      await flush();
      expect(srcs()).toEqual(["blob:original-x.gif"]);
      await zoom(3);
      expect(srcs()).toEqual(["blob:original-x.gif"]);
      expect(sizesAsked()).not.toContain("backgroundZoomed");
      view.unmount();
      await zoom(1);
    }
  });

  it("선명한 그림을 못 만들면 큰 원본을 펼치지 않고 밑그림을 둔다", async () => {
    pictures.backgroundZoomed = null;
    render(ui("opfs:x.jpg"));
    await flush();
    await zoom(3);
    expect(srcs()).toEqual(["blob:base-1"]);
  });

  it("깨진 그림은 그 크기만 지운다", async () => {
    render(ui("opfs:x.jpg"));
    await flush();
    await zoom(3);
    fireEvent.error(imgs()[1]);
    expect(srcs()).toEqual(["blob:base-1"]);
    expect(dropBrokenPreview).toHaveBeenLastCalledWith("opfs:board__x.jpg", "backgroundZoomed");
    fireEvent.error(imgs()[0]);
    expect(srcs()).toEqual(["blob:original-x.jpg"]);
    expect(dropBrokenPreview).toHaveBeenLastCalledWith("opfs:board__x.jpg", "background");
  });

  it("투명한 배경은 두 장이 겹쳐 진해지지 않는다", async () => {
    pictures.background = new File(["a"], "base", { type: "image/png" });
    pictures.backgroundZoomed = new File(["b"], "sharp", { type: "image/png" });
    render(ui("opfs:x.png"));
    await flush();
    await zoom(3);
    const [base, sharp] = imgs();
    sharp.decode = async () => {};
    fireEvent.load(sharp);
    await flush();
    expect(base.style.visibility).toBe("hidden");
    await zoom(0.5);
    expect(imgs()[0].style.visibility).toBe("");
  });

  it("배경을 바꾸면 새 그림을 그리고 지우면 아무것도 남지 않는다", async () => {
    const view = render(ui("opfs:x.jpg"));
    await flush();
    await zoom(3);
    view.rerender(ui("opfs:y.jpg"));
    await settle();
    expect(requestPicture.mock.calls.at(-1)![0]).toBe("opfs:board__y.jpg");
    expect(srcs()).toHaveLength(2);
    expect([...live].sort()).toEqual([...srcs(), "blob:original-y.jpg"].sort());
    view.rerender(ui(undefined));
    await flush();
    expect(document.querySelector("[data-frame-bg]")).toBeNull();
    expect(live.size).toBe(0);
  });

  it("확대한 판을 10번 열고 닫아도 blob URL이 남지 않는다", async () => {
    await zoom(3);
    for (let i = 0; i < 10; i++) {
      const view = render(ui("opfs:x.jpg"));
      await settle();
      expect(srcs()).toHaveLength(2);
      view.unmount();
      await flush();
      expect(live.size).toBe(0);
    }
  });
});
