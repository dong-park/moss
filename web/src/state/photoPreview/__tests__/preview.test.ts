import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeOPFS } from "@/state/__tests__/fakeOpfs";
import { clearAttachmentsDir, deleteBlob, getBlob, getPreviewFile, listBlobs, putBlob, putPreviewFile } from "@/state/db/opfs";
import { collectAttachments } from "@/state/export/attachments";
import type { Note } from "@/state/db/schema";
import { configurePreviewMaker, dropBrokenPreview, requestPreview, resetPreviews, type PreviewMaker } from "..";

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
  it("동시에 셋까지만, 화면에 보이는 것부터 만든다", async () => {
    const order: string[] = [];
    const finish: (() => void)[] = [];
    let running = 0, most = 0;
    maker.mockImplementation(async (blob) => {
      order.push(await blob.text());
      most = Math.max(most, ++running);
      await new Promise<void>((r) => finish.push(r));
      running--;
      return made();
    });
    for (const n of ["1", "2", "3", "4", "5", "6"]) await putBlob(`${n}.jpg`, new Blob([n]));
    const asks = [ask("opfs:1.jpg"), ask("opfs:2.jpg"), ask("opfs:3.jpg"), ask("opfs:4.jpg", false), ask("opfs:5.jpg", false), ask("opfs:6.jpg")];
    await tick();
    expect(order.sort()).toEqual(["1", "2", "3"]);
    finish.shift()!();
    await tick();
    expect(order[3]).toBe("6");
    while (finish.length) { finish.shift()!(); await tick(); }
    await Promise.all(asks);
    expect(most).toBe(3);
  });

  it("기다리던 카드가 사라지면 만들지 않는다", async () => {
    let free: () => void = () => {};
    maker.mockImplementation(() => new Promise((r) => { const prev = free; free = () => { prev(); r(made()); }; }));
    for (const n of ["1", "2", "3", "4"]) await putBlob(`${n}.jpg`, new Blob([n]));
    const gone = new AbortController();
    const asks = [ask("opfs:1.jpg"), ask("opfs:2.jpg"), ask("opfs:3.jpg")];
    await tick();
    const fourth = ask("opfs:4.jpg", true, gone.signal);
    await tick();
    gone.abort();
    expect(await fourth).toBeNull();
    free();
    await Promise.all(asks);
    await tick();
    expect(maker).toHaveBeenCalledTimes(3);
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
