/**
 * 판에 그릴 작은 사진과 판 배경. 이 기기에만 두는 캐시라 언제든 지워도 원본으로 다시 만든다.
 * 못 만들거나 못 읽으면 null을 돌려주고, 부르는 쪽은 원본을 그린다.
 */
import { deletePreviewFile, getBlob, getPreviewFile, putPreviewFile } from "@/state/db/opfs";
import { wholePreview, type PreviewSize } from "./format";

/** 원본을 그대로 쓰는 것이 나으면 "original"을 돌려준다. */
export type PreviewMaker = (original: Blob, size: PreviewSize) => Promise<Blob | "original">;

/** 줄인 그림, "original"(원본을 그대로 쓰는 것이 낫다), null(못 만들었거나 기다리기를 그만뒀다). */
export type Picture = Blob | "original" | null;

interface RequestOptions {
  signal: AbortSignal;
  isVisible: () => boolean;
}

interface Waiter {
  isVisible: () => boolean;
  done: (picture: Picture) => void;
}

interface Job {
  ref: string;
  size: PreviewSize;
  waiters: Set<Waiter>;
}

/** 1200만 화소 한 장을 풀면 약 50MB다. 한꺼번에 풀지 않는다. */
const CONCURRENCY = 3;
/** 배경은 4800만 화소(약 190MB)까지도 온다. 그 안에서도 한 장씩만 한다. */
const BACKGROUND_CONCURRENCY = 1;
const MAKE_TIMEOUT_MS = 15_000;
const WORKER_IDLE_MS = 5_000;
/** "이 사진은 원본을 쓴다"는 표시. 쓰다 만 빈 파일과 가르려고 한 글자를 둔다. */
const USE_ORIGINAL = "-";

/** 같은 파일도 크기마다 따로 만든다. */
const keyOf = (ref: string, size: PreviewSize) => `${size}:${ref}`;
const queued = new Map<string, Job>();
const running = new Map<string, Job>();
/** 이번 실행에서 실패한 그림. 볼 때마다 다시 만들지 않게 한다. */
const failed = new Set<string>();

let maker: PreviewMaker | null = null;

/** 사진 카드와 메모 썸네일에 쓸 미리보기. 원본을 그려야 하면 null이다. */
export async function requestPreview(ref: string, options: RequestOptions): Promise<Blob | null> {
  const picture = await requestPicture(ref, "photo", options);
  return picture === "original" ? null : picture;
}

/** ref는 실제로 저장된 원본(`opfs:<file>`)이다. signal이 끊기면 기다리지 않고 null을 준다. */
export async function requestPicture(
  ref: string,
  size: PreviewSize,
  { signal, isVisible }: RequestOptions,
): Promise<Picture> {
  const key = keyOf(ref, size);
  if (failed.has(key)) return null;
  const saved = await readSaved(ref, size);
  if (signal.aborted) return null;
  if (saved) return saved;
  if (!maker && !workersAvailable()) return null;

  return new Promise((resolve) => {
    const job = running.get(key) ?? queued.get(key) ?? { ref, size, waiters: new Set<Waiter>() };
    const waiter: Waiter = { isVisible, done: resolve };
    job.waiters.add(waiter);
    if (!running.has(key)) queued.set(key, job);
    signal.addEventListener("abort", () => {
      job.waiters.delete(waiter);
      if (job.waiters.size === 0 && queued.get(key) === job) queued.delete(key);
      resolve(null);
    }, { once: true });
    pump();
  });
}

/** 저장된 미리보기를 브라우저가 못 그렸다. 그 크기를 지우고 이번 실행에서는 쓰지 않는다. */
export async function dropBrokenPreview(ref: string, size: PreviewSize = "photo"): Promise<void> {
  failed.add(keyOf(ref, size));
  await deletePreviewFile(ref, size);
}

async function readSaved(ref: string, size: PreviewSize): Promise<Picture> {
  try {
    const file = await getPreviewFile(ref, size);
    if (!file) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 1 && bytes[0] === USE_ORIGINAL.charCodeAt(0)) return "original";
    const type = wholePreview(bytes);
    return type ? new Blob([bytes], { type }) : null;
  } catch {
    return null;
  }
}

/** 다음에 만들 그림. 화면에 보이는 것이 먼저다. */
function nextJob(): Job | undefined {
  if (running.size >= CONCURRENCY) return undefined;
  const backgrounds = [...running.values()].filter((job) => job.size !== "photo").length;
  const ready = [...queued.values()].filter((job) => job.size === "photo" || backgrounds < BACKGROUND_CONCURRENCY);
  return ready.find((job) => [...job.waiters].some((w) => w.isVisible())) ?? ready[0];
}

function pump(): void {
  for (let job = nextJob(); job; job = nextJob()) {
    const { ref, size, waiters } = job;
    const key = keyOf(ref, size);
    queued.delete(key);
    running.set(key, job);
    void make(ref, size).then((picture) => {
      running.delete(key);
      for (const w of waiters) w.done(picture);
      pump();
      if (running.size === 0) releaseWorkersSoon();
    });
  }
}

async function make(ref: string, size: PreviewSize): Promise<Picture> {
  try {
    const original = await getBlob(ref);
    if (!original) return null;
    const made = await (maker ?? makeInWorker)(original, size);
    void save(ref, size, original, made);
    return made;
  } catch {
    failed.add(keyOf(ref, size));
    return null;
  }
}

/** 저장에 실패해도 조용히 넘어간다. 다음 실행에서 다시 만든다. */
async function save(ref: string, size: PreviewSize, original: Blob, made: Blob | "original"): Promise<void> {
  try {
    await putPreviewFile(ref, made === "original" ? new Blob([USE_ORIGINAL]) : made, size);
  } catch {
    await deletePreviewFile(ref, size);
    return;
  }
  // 만드는 사이 원본이 지워지거나 바뀌었으면 옛 그림을 남기지 않는다.
  const now = await getBlob(ref).catch(() => null);
  if (!now || now.size !== original.size || (now as File).lastModified !== (original as File).lastModified) {
    await deletePreviewFile(ref, size);
  }
}

/* ── 워커 ─────────────────────────────────────────────────────── */

const idle: Worker[] = [];
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

function workersAvailable(): boolean {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined";
}

async function makeInWorker(original: Blob, size: PreviewSize): Promise<Blob | "original"> {
  clearTimeout(releaseTimer);
  const worker = idle.pop() ?? new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    const giveUp = (reason: string) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => giveUp("timeout"), MAKE_TIMEOUT_MS);
    worker.onerror = () => giveUp("worker error");
    worker.onmessage = (e: MessageEvent<{ result?: Blob | "original"; error?: string }>) => {
      clearTimeout(timer);
      idle.push(worker);
      if (e.data.result) resolve(e.data.result);
      else reject(new Error(e.data.error));
    };
    worker.postMessage({ original, size });
  });
}

/** 다 만들었으면 워커를 꺼 메모리를 돌려준다. */
function releaseWorkersSoon(): void {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    for (const worker of idle.splice(0)) worker.terminate();
  }, WORKER_IDLE_MS);
}

/* ── 테스트 ───────────────────────────────────────────────────── */

export function configurePreviewMaker(next: PreviewMaker | null): void {
  maker = next;
}

/** 새로 실행한 것처럼 메모리에 든 것을 비운다. 저장된 파일은 남는다. */
export function resetPreviews(): void {
  queued.clear();
  running.clear();
  failed.clear();
}
