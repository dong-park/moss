import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeOPFS } from "@/state/__tests__/fakeOpfs";
import { fakeImages, gif, jpeg, png, svg, webp, type FakeImages } from "@/state/frameBackground/__tests__/fakeImages";
import { shrinkBackground } from "@/state/frameBackground/shrink";
import { flushAll } from "@/state/cardPersist";
import { getBlob, listBlobs } from "@/state/db/opfs";
import { resetDB } from "@/state/db/schema";
import { readFrameContent } from "@/state/frameContent";
import { useToasts } from "@/state/notifications";
import { configureAttachments, resetAttachments } from "@/state/share/attachments";
import { useShare } from "@/state/share/store";
import { useStorage } from "@/state/storage";
import { __resetBoardDocsForTest, __trashIdleForTest, SYSTEM_BOARD_ID, useWorkspace } from "@/state/workspace";
import { getBoardUndoManager } from "@/state/ydoc/undo";
import { putFrameBackground } from "../frameBackground";

const ws = () => useWorkspace.getState();
const frame = (id: string) => ws().cards.find((c) => c.id === id)!;
const titles = () => useToasts.getState().toasts.map((t) => t.title);
const fileNames = async () => (await listBlobs()).map((f) => `opfs:${f.name}`);
const SHRUNK = "이미지가 커서 줄여서 넣었어요";

/** 실제 줄이는 코드를 같은 스레드에서 돌린다. hold면 finish()를 부를 때까지 답하지 않는다. */
const workers: FakeWorker[] = [];
let hold = false;
class FakeWorker {
  alive = true;
  finish: () => void = () => {};
  onmessage: ((e: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { workers.push(this); }
  postMessage(original: Blob) {
    const gate = hold ? new Promise<void>((r) => (this.finish = r)) : Promise.resolve();
    void gate.then(() => shrinkBackground(original)).then(
      (result) => this.alive && this.onmessage?.({ data: { result } }),
      (error) => this.alive && this.onmessage?.({ data: { error: String(error) } }),
    );
  }
  terminate() { this.alive = false; }
}

let images: FakeImages;
let id: string;
beforeEach(async () => {
  installFakeOPFS();
  images = fakeImages();
  workers.length = 0;
  hold = false;
  vi.stubGlobal("Worker", FakeWorker);
  useToasts.getState().clear();
  await useStorage.getState().init();
  await ws().loadFromStorage();
  id = ws().addFrameAt(0, 0);
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 20));
  await flushAll();
  await __trashIdleForTest();
  await __resetBoardDocsForTest();
  await resetDB();
  resetAttachments();
  useShare.setState({ byBoard: {} });
  useStorage.setState({ initialized: false, settings: null, quota: null });
  useWorkspace.setState({ cards: [], selectedIds: [], boards: [], currentBoardId: SYSTEM_BOARD_ID });
  vi.unstubAllGlobals();
});

const workerStarted = (n: number) => vi.waitFor(() => expect(workers).toHaveLength(n));

describe("판 배경 넣기 — 큰 그림", () => {
  it("줄인 파일 하나만 저장하고 알린 뒤 워커를 끈다", async () => {
    await putFrameBackground(id, png(8192, 5656));
    expect(images.saved()).toMatchObject({ width: 4096, height: 2828 });
    expect(frame(id)).toMatchObject({ mediaType: "image/jpeg", attachmentRef: expect.stringMatching(/\.jpg$/) });
    expect(await fileNames()).toEqual([frame(id).attachmentRef]);
    expect((await getBlob(frame(id).attachmentRef!))!.size).toBe(images.savedBytes);
    expect(titles()).toEqual([SHRUNK]);
    expect(workers.map((w) => w.alive)).toEqual([false]);
  });

  it("판의 크기와 비율은 원본을 넣을 때와 같다", async () => {
    const other = ws().addFrameAt(2000, 0);
    await putFrameBackground(id, png(8192, 5650));
    vi.stubGlobal("Worker", undefined); // 줄이지 못하는 브라우저
    await putFrameBackground(other, png(8192, 5650));
    expect(frame(other).mediaType).toBe("image/png");
    expect([frame(id).width, frame(id).height]).toEqual([frame(other).width, frame(other).height]);
    expect(readFrameContent(frame(id).content).bg).toEqual({ w: 8192, h: 5650 });
  });

  it("줄인 파일이 10MB를 넘으면 크기 안내를 띄우고 넣지 않는다", async () => {
    images.savedBytes = 10 * 1024 * 1024 + 1;
    await putFrameBackground(id, png(8192, 5656));
    expect(titles()).toEqual(["이미지가 너무 커요 (최대 10MB)."]);
    expect(frame(id).attachmentRef).toBeUndefined();
    expect(await fileNames()).toEqual([]);
  });

  it("10MB를 넘는 원본은 줄이지 않고 거절한다", async () => {
    await putFrameBackground(id, new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.png", { type: "image/png" }));
    expect(titles()).toEqual(["이미지가 너무 커요 (최대 10MB)."]);
    expect(workers).toHaveLength(0);
  });
});

describe("판 배경 넣기 — 원본 유지", () => {
  const same = async (file: File) => {
    await putFrameBackground(id, file);
    const saved = await getBlob(frame(id).attachmentRef!);
    expect(await saved!.text()).toBe(await file.text());
    expect(frame(id).mediaType).toBe(file.type);
    expect(titles()).toEqual([]);
    expect(workers.some((w) => w.alive)).toBe(false);
  };
  it.each([
    ["4096px 이하", () => png(4096, 2000)],
    ["GIF", gif],
    ["SVG", svg],
    ["움직이는 PNG", () => png(8192, 4000, { animated: true })],
    ["움직이는 WebP", () => webp(8192, 4000, { animated: true })],
  ])("%s", async (_, make) => same(make()));

  it("줄이다 실패하면 원본을 넣는다", async () => {
    images.failEncode = true;
    await same(jpeg(8192, 5656));
    expect(readFrameContent(frame(id).content).bg).toEqual({ w: 8192, h: 5656 });
  });

  it("워커를 못 띄우거나 워커가 죽어도 원본을 넣는다", async () => {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
    await same(png(8192, 5656));
    vi.stubGlobal("Worker", class extends FakeWorker { postMessage() { queueMicrotask(() => this.onerror?.()); } });
    await same(jpeg(8192, 5656));
  });

  it("워커가 답하지 않으면 기다리기를 그만두고 원본을 넣는다", async () => {
    hold = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const done = putFrameBackground(id, png(8192, 5656));
      await vi.waitUntil(() => workers.length === 1);
      await vi.advanceTimersByTimeAsync(30_000);
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(frame(id).mediaType).toBe("image/png");
    expect(workers[0].alive).toBe(false);
  });
});

describe("판 배경 넣기 — 줄이는 사이 바뀐 것", () => {
  beforeEach(() => void (hold = true));

  it("다른 배경을 또 고르면 먼저 고른 것은 버린다", async () => {
    const first = putFrameBackground(id, png(8192, 5656));
    await workerStarted(1);
    const second = putFrameBackground(id, png(8000, 2000));
    await workerStarted(2);
    expect(workers[0].alive).toBe(false);
    workers[1].finish();
    await second;
    workers[0].finish();
    await first;
    expect(readFrameContent(frame(id).content).bg).toEqual({ w: 8000, h: 2000 });
    expect(await fileNames()).toEqual([frame(id).attachmentRef]);
    expect(titles()).toEqual([SHRUNK]);
  });

  it("이어서 고른 파일이 거절되면 먼저 고른 것을 넣는다", async () => {
    const first = putFrameBackground(id, png(8192, 5656));
    await workerStarted(1);
    await putFrameBackground(id, new File(["x"], "a.bmp", { type: "image/bmp" }));
    workers[0].finish();
    await first;
    expect(frame(id).mediaType).toBe("image/jpeg");
  });

  it("다른 판에 넣는 것은 서로 막지 않는다", async () => {
    const other = ws().addFrameAt(2000, 0);
    const jobs = [putFrameBackground(id, png(8192, 5656)), putFrameBackground(other, png(8192, 5656))];
    await workerStarted(2);
    for (const w of workers) w.finish();
    await Promise.all(jobs);
    expect(frame(id).attachmentRef && frame(other).attachmentRef).toBeTruthy();
  });

  it("판이 지워지면 워커를 끄고 파일을 남기지 않는다", async () => {
    const job = putFrameBackground(id, png(8192, 5656));
    await workerStarted(1);
    ws().deleteFrame(id);
    expect(workers[0].alive).toBe(false);
    await job;
    expect(await fileNames()).toEqual([]);
    expect(titles()).toEqual([]);
  });

  it("배경을 지우면 늦게 끝난 것이 다시 나타나지 않는다", async () => {
    hold = false;
    await putFrameBackground(id, png(800, 400));
    hold = true;
    const job = putFrameBackground(id, png(8192, 5656));
    await workerStarted(2);
    ws().clearFrameBackground(id);
    await job;
    expect(frame(id).attachmentRef).toBeUndefined();
    expect(await fileNames()).toHaveLength(1); // 되돌리기가 쥔 옛 배경
  });

  it("파일을 쓰는 사이 판이 지워지면 쓴 파일을 지우고 서버에 올리지 않는다", async () => {
    hold = false;
    const upload = vi.fn();
    configureAttachments({ files: { upload, download: vi.fn() } as never });
    useShare.setState({ byBoard: { [ws().currentBoardId!]: { status: "shared" } } } as never);
    const root = await navigator.storage.getDirectory();
    const real = navigator.storage.getDirectory;
    let writing = false;
    navigator.storage.getDirectory = async () => {
      if (images.saved().width && !writing) { writing = true; ws().deleteFrame(id); }
      return root;
    };
    await putFrameBackground(id, png(8192, 5656));
    navigator.storage.getDirectory = real;
    expect(writing).toBe(true);
    expect(await fileNames()).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });
});

it("되돌리기 한 번으로 이전 배경과 판 크기가 돌아온다", async () => {
  await putFrameBackground(id, png(800, 400));
  await flushAll();
  const before = frame(id);
  await putFrameBackground(id, png(8192, 5656));
  await flushAll();
  expect(frame(id).attachmentRef).not.toBe(before.attachmentRef);
  getBoardUndoManager()!.undo();
  await vi.waitFor(() => expect(frame(id).attachmentRef).toBe(before.attachmentRef));
  expect(frame(id)).toMatchObject({ height: before.height, mediaType: "image/png", content: before.content });
  expect(await getBlob(before.attachmentRef!)).not.toBeNull();
});
