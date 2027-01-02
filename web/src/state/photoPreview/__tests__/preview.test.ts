import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeOPFS } from "@/state/__tests__/fakeOpfs";
import { clearAttachmentsDir, deleteBlob, getBlob, getPreviewFile, listBlobs, putBlob, putPreviewFile } from "@/state/db/opfs";
import { collectAttachments } from "@/state/export/attachments";
import type { Note } from "@/state/db/schema";
import { configurePreviewMaker, dropBrokenPreview, requestPicture, requestPreview, resetPreviews, type PreviewMaker } from "..";
import type { PreviewSize } from "../format";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 7, 7, 0xff, 0xd9]);
const made = () => new Blob([JPEG], { type: "image/jpeg" });
const bytesOf = async (b: Blob | null) => (b ? [...new Uint8Array(await b.arrayBuffer())] : null);
const tick = () => new Promise((r) => setTimeout(r, 5));
const ask = (ref: string, visible = true, signal = new AbortController().signal) =>
  requestPreview(ref, { signal, isVisible: () => visible });

let maker: ReturnType<typeof vi.fn<PreviewMaker>>;
beforeEach(() => {
  installFakeOPFS();
  resetPreviews();
  maker = vi.fn<PreviewMaker>(async () => made());
  configurePreviewMaker(maker);
});
afterEach(() => {
  configurePreviewMaker(null);
  vi.restoreAllMocks();
});

describe("미리보기 캐시", () => {
  it("처음 볼 때 한 번 만들고, 다음 실행은 저장된 것을 쓴다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    expect(await bytesOf(await ask("opfs:a.jpg"))).toEqual([...JPEG]);
    await tick();
    resetPreviews();
    const again = await ask("opfs:a.jpg");
    expect(again?.type).toBe("image/jpeg");
    expect(maker).toHaveBeenCalledTimes(1);
  });

  it("같은 사진을 여러 카드가 물어도 한 번만 만든다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    const all = await Promise.all([ask("opfs:a.jpg"), ask("opfs:a.jpg"), ask("opfs:a.jpg")]);
    expect(all.every(Boolean)).toBe(true);
    expect(maker).toHaveBeenCalledTimes(1);
  });

  it("줄일 필요가 없다는 판정도 기억한다", async () => {
    await putBlob("small.gif", new Blob(["원본"]));
    maker.mockResolvedValue("original");
    expect(await ask("opfs:small.gif")).toBeNull();
    await tick();
    resetPreviews();
    expect(await ask("opfs:small.gif")).toBeNull();
    expect(maker).toHaveBeenCalledTimes(1);
  });

  it("빈 파일이나 잘린 파일은 다시 만든다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    for (const broken of [new Blob([]), new Blob([JPEG.slice(0, 5)])]) {
      await putPreviewFile("opfs:a.jpg", broken);
      resetPreviews();
      expect(await bytesOf(await ask("opfs:a.jpg"))).toEqual([...JPEG]);
      await tick();
    }
    expect(maker).toHaveBeenCalledTimes(2);
  });

  it("그리지 못한 미리보기는 지우고, 이번에는 원본을 쓴다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    await ask("opfs:a.jpg");
    await tick();
    await dropBrokenPreview("opfs:a.jpg");
    expect(await getPreviewFile("opfs:a.jpg")).toBeNull();
    expect(await ask("opfs:a.jpg")).toBeNull();
    expect(await bytesOf(await getBlob("opfs:a.jpg"))).toEqual([...new TextEncoder().encode("원본")]);
  });

  it("만들기에 실패하면 원본을 쓰고 이번 실행에서는 다시 시도하지 않는다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    maker.mockRejectedValue(new Error("decode"));
    expect(await ask("opfs:a.jpg")).toBeNull();
    expect(await ask("opfs:a.jpg")).toBeNull();
    expect(maker).toHaveBeenCalledTimes(1);
  });

  it("저장 공간이 모자라도 만든 미리보기는 쓰고 오류를 내지 않는다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    const real = navigator.storage.getDirectory.bind(navigator.storage);
    vi.spyOn(navigator.storage, "getDirectory").mockImplementation(async () => {
      const root = await real();
      const open = root.getDirectoryHandle.bind(root);
      root.getDirectoryHandle = async (name, opts) => {
        if (name !== "moss-attachments" && opts?.create) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
        return open(name, opts);
      };
      return root;
    });
    expect(await ask("opfs:a.jpg")).not.toBeNull();
    await tick();
    expect(await getPreviewFile("opfs:a.jpg")).toBeNull();
    expect(await getBlob("opfs:a.jpg")).not.toBeNull();
  });

  it("만들 수 없는 브라우저에서는 원본을 쓴다", async () => {
    configurePreviewMaker(null); // jsdom에는 Worker가 없다
    await putBlob("a.jpg", new Blob(["원본"]));
    expect(await ask("opfs:a.jpg")).toBeNull();
  });
});

describe("만드는 순서", () => {
  it("한 번에 한 장만, 화면에 보이는 것 먼저, 그중 사진 먼저 만든다", async () => {
    const order: string[] = [];
    const finish: (() => void)[] = [];
    let running = 0, most = 0;
    maker.mockImplementation(async (blob, size) => {
      order.push(`${await blob.text()}:${size}`);
      most = Math.max(most, ++running);
      await new Promise<void>((r) => finish.push(r));
      running--;
      return made();
    });
    const background = (ref: string, visible: boolean) =>
      requestPicture(ref, "background", { signal: new AbortController().signal, isVisible: () => visible });
    for (const n of ["1", "2", "3", "4", "5"]) await putBlob(`${n}.jpg`, new Blob([n]));
    const asks: Promise<unknown>[] = [ask("opfs:1.jpg")];
    await tick();
    asks.push(background("opfs:2.jpg", false), ask("opfs:3.jpg", false), background("opfs:4.jpg", true), ask("opfs:5.jpg"));
    await tick();
    expect(order).toEqual(["1:photo"]);
    while (finish.length) { finish.shift()!(); await tick(); }
    await Promise.all(asks);
    expect(order).toEqual(["1:photo", "5:photo", "4:background", "3:photo", "2:background"]);
    expect(most).toBe(1);
  });

  it("기다리던 카드가 사라지면 만들지 않는다", async () => {
    let free: () => void = () => {};
    maker.mockImplementation(() => new Promise((r) => { const prev = free; free = () => { prev(); r(made()); }; }));
    for (const n of ["1", "2"]) await putBlob(`${n}.jpg`, new Blob([n]));
    const gone = new AbortController();
    const first = ask("opfs:1.jpg");
    await tick();
    const second = ask("opfs:2.jpg", true, gone.signal);
    await tick();
    gone.abort();
    expect(await second).toBeNull();
    free();
    await first;
    await tick();
    expect(maker).toHaveBeenCalledTimes(1);
  });
});

describe("원본과 사용자 첨부를 건드리지 않는다", () => {
  const withPreview = async (name: string) => {
    await putBlob(name, new Blob(["원본"]));
    await ask(`opfs:${name}`);
    await tick();
    expect(await getPreviewFile(`opfs:${name}`)).not.toBeNull();
  };

  it("원본을 지우면 미리보기도 지운다", async () => {
    await withPreview("a.jpg");
    await deleteBlob("opfs:a.jpg");
    expect(await getPreviewFile("opfs:a.jpg")).toBeNull();
  });

  it("같은 이름에 다른 원본을 쓰면 옛 미리보기를 버린다", async () => {
    await withPreview("a.jpg");
    await putBlob("a.jpg", new Blob(["새 원본"]));
    expect(await getPreviewFile("opfs:a.jpg")).toBeNull();
  });

  it("만드는 사이 원본이 지워지면 미리보기를 남기지 않는다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    maker.mockImplementation(async () => { await deleteBlob("opfs:a.jpg"); return made(); });
    await ask("opfs:a.jpg");
    await tick();
    expect(await getPreviewFile("opfs:a.jpg")).toBeNull();
  });

  it("첨부 비우기는 미리보기도 비운다", async () => {
    const remove = vi.fn(async () => {});
    vi.spyOn(navigator.storage, "getDirectory").mockResolvedValue({ removeEntry: remove } as unknown as FileSystemDirectoryHandle);
    await clearAttachmentsDir();
    expect(remove.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(["moss-attachments", "moss-photo-previews"]);
  });

  it("첨부 목록과 내보내기에는 원본만 있다", async () => {
    await withPreview("a.jpg");
    expect((await listBlobs()).map((f) => f.name)).toEqual(["a.jpg"]);
    const { attachments, missingAttachments } = await collectAttachments([{ attachmentRef: "opfs:a.jpg" } as Note]);
    expect(missingAttachments).toEqual([]);
    expect(await attachments.get("opfs:a.jpg")!.text()).toBe("원본");
  });
});

describe("크기별 캐시 (판 배경)", () => {
  const SIZES: PreviewSize[] = ["photo", "background", "backgroundZoomed"];
  const jpeg = (mark: number) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, mark, 0xff, 0xd9])], { type: "image/jpeg" });
  const mark = async (b: Blob | "original" | null) => (b instanceof Blob ? new Uint8Array(await b.arrayBuffer())[3] : b);
  const pick = (ref: string, size: PreviewSize, signal = new AbortController().signal) =>
    requestPicture(ref, size, { signal, isVisible: () => true });
  const makeAll = async (name: string) => {
    await putBlob(name, new Blob(["원본"]));
    for (const size of SIZES) await pick(`opfs:${name}`, size);
    await tick();
  };
  beforeEach(() => void maker.mockImplementation(async (_, size) => jpeg(SIZES.indexOf(size))));

  it("같은 파일도 크기마다 따로 만들고 저장하며 섞지 않는다", async () => {
    await makeAll("a.jpg");
    resetPreviews();
    for (const [i, size] of SIZES.entries()) expect(await mark(await pick("opfs:a.jpg", size))).toBe(i);
    expect(maker.mock.calls.map(([, size]) => size)).toEqual(SIZES);
  });

  it("전에 저장한 사진용 미리보기를 그대로 읽고 배경에는 쓰지 않는다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    await putPreviewFile("opfs:a.jpg", jpeg(9)); // 크기를 안 적던 때의 자리
    expect(await mark(await ask("opfs:a.jpg"))).toBe(9);
    expect(await mark(await pick("opfs:a.jpg", "background"))).toBe(1);
  });

  it("원본을 지우거나 바꾸면 모든 크기를 지운다", async () => {
    for (const change of [() => deleteBlob("opfs:a.jpg"), () => putBlob("a.jpg", new Blob(["새 원본"]))]) {
      resetPreviews();
      await makeAll("a.jpg");
      for (const size of SIZES) expect(await getPreviewFile("opfs:a.jpg", size)).not.toBeNull();
      await change();
      for (const size of SIZES) expect(await getPreviewFile("opfs:a.jpg", size)).toBeNull();
    }
  });

  it("한 크기가 깨지거나 실패해도 다른 크기는 그대로 쓴다", async () => {
    await makeAll("a.jpg");
    await dropBrokenPreview("opfs:a.jpg", "backgroundZoomed");
    expect(await pick("opfs:a.jpg", "backgroundZoomed")).toBeNull();
    expect(await mark(await pick("opfs:a.jpg", "background"))).toBe(1);
    expect(await mark(await ask("opfs:a.jpg"))).toBe(0);
  });

  it("잘린 배경 캐시는 다시 만든다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    await putPreviewFile("opfs:a.jpg", new Blob([JPEG.slice(0, 5)]), "background");
    expect(await mark(await pick("opfs:a.jpg", "background"))).toBe(1);
  });

  it("원본이 나은 것과 실패한 것을 가려 알린다", async () => {
    await putBlob("gif", new Blob(["원본"]));
    maker.mockResolvedValue("original");
    expect(await pick("opfs:gif", "backgroundZoomed")).toBe("original");
    await tick();
    resetPreviews();
    expect(await pick("opfs:gif", "backgroundZoomed")).toBe("original");
    expect(maker).toHaveBeenCalledTimes(1);
    maker.mockRejectedValue(new Error("decode"));
    expect(await pick("opfs:gif", "background")).toBeNull();
  });

  it("저장하지 못해도 만든 배경을 쓰고 다른 크기의 캐시는 남긴다", async () => {
    await putBlob("a.jpg", new Blob(["원본"]));
    await ask("opfs:a.jpg");
    await tick();
    const real = navigator.storage.getDirectory.bind(navigator.storage);
    vi.spyOn(navigator.storage, "getDirectory").mockImplementation(async () => {
      const root = await real();
      const open = root.getDirectoryHandle.bind(root);
      root.getDirectoryHandle = async (name, opts) => {
        if (name !== "moss-attachments" && opts?.create) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
        return open(name, opts);
      };
      return root;
    });
    expect(await mark(await pick("opfs:a.jpg", "background"))).toBe(1);
    await tick();
    expect(await getPreviewFile("opfs:a.jpg", "background")).toBeNull();
    expect(await getPreviewFile("opfs:a.jpg")).not.toBeNull();
  });

  it("내보내기와 첨부 목록에는 어느 크기도 들어가지 않는다", async () => {
    await makeAll("a.jpg");
    expect((await listBlobs()).map((f) => f.name)).toEqual(["a.jpg"]);
    const { attachments } = await collectAttachments([{ attachmentRef: "opfs:a.jpg" } as Note]);
    expect([...attachments.keys()]).toEqual(["opfs:a.jpg"]);
    expect(await attachments.get("opfs:a.jpg")!.text()).toBe("원본");
  });
});

describe("워커", () => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    alive = true;
    jobs: string[] = [];
    onmessage: ((e: unknown) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { workers.push(this); }
    postMessage(job: { original: Blob; size: string }) {
      this.jobs.push(job.size);
      setTimeout(() => this.onmessage?.({ data: { result: made() } }), 0);
    }
    terminate() { this.alive = false; }
  }
  beforeEach(() => {
    workers.length = 0;
    configurePreviewMaker(null);
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("OffscreenCanvas", class {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("배경은 새 워커에서 만들고 끝나면 바로 꺼, 큰 그림의 메모리를 돌려준다", async () => {
    const pick = (size: PreviewSize) =>
      requestPicture("opfs:w.jpg", size, { signal: new AbortController().signal, isVisible: () => true });
    await putBlob("w.jpg", new Blob(["원본"]));
    expect(await pick("photo")).toBeInstanceOf(Blob);
    expect(workers.map((w) => w.alive)).toEqual([true]); // 사진은 이어서 쓰려고 잠시 둔다
    expect(await pick("background")).toBeInstanceOf(Blob);
    expect(await pick("backgroundZoomed")).toBeInstanceOf(Blob);
    expect(workers.map((w) => w.jobs)).toEqual([["photo"], ["background"], ["backgroundZoomed"]]);
    expect(workers.some((w) => w.alive)).toBe(false);
  });
});
