/**
 * 판에 그릴 작은 사진. 이 기기에만 두는 캐시라 언제든 지워도 원본으로 다시 만든다.
 * 못 만들거나 못 읽으면 null을 돌려주고, 부르는 쪽은 원본을 그린다.
 */
import { deletePreviewFile, getBlob, getPreviewFile, putPreviewFile } from "@/state/db/opfs";
import { wholePreview } from "./format";

/** 원본을 그대로 쓰는 것이 나으면 "original"을 돌려준다. */
export type PreviewMaker = (original: Blob) => Promise<Blob | "original">;

interface Waiter {
  isVisible: () => boolean;
  done: (preview: Blob | null) => void;
}

/**
 * 1200만 화소 한 장을 풀면 약 50MB다. 여러 장을 겹쳐 풀면 사진이 많은 판을 처음 열 때
 * 메모리가 크게 솟아, 메모리가 적은 아이패드에 부담이 된다. 늦게 뜨더라도 한 장씩 만든다.
 */
const CONCURRENCY = 1;
const MAKE_TIMEOUT_MS = 15_000;
const WORKER_IDLE_MS = 5_000;
/** "이 사진은 원본을 쓴다"는 표시. 쓰다 만 빈 파일과 가르려고 한 글자를 둔다. */
const USE_ORIGINAL = "-";

const queued = new Map<string, Set<Waiter>>();
const running = new Map<string, Set<Waiter>>();
/** 이번 실행에서 실패한 사진. 볼 때마다 다시 만들지 않게 한다. */
const failed = new Set<string>();

let maker: PreviewMaker | null = null;

/** ref는 실제로 저장된 원본(`opfs:<file>`)이다. signal이 끊기면 기다리지 않고 null을 준다. */
export async function requestPreview(
  ref: string,
  { signal, isVisible }: { signal: AbortSignal; isVisible: () => boolean },
): Promise<Blob | null> {
  if (failed.has(ref)) return null;
  const saved = await readSaved(ref);
  if (saved === USE_ORIGINAL || signal.aborted) return null;
  if (saved) return saved;
  if (!maker && !workersAvailable()) return null;

  return new Promise((resolve) => {
    const waiters = running.get(ref) ?? queued.get(ref) ?? new Set<Waiter>();
    const waiter: Waiter = { isVisible, done: resolve };
    waiters.add(waiter);
    if (!running.has(ref)) queued.set(ref, waiters);
    signal.addEventListener("abort", () => {
      waiters.delete(waiter);
      if (waiters.size === 0 && queued.get(ref) === waiters) queued.delete(ref);
      resolve(null);
    }, { once: true });
    pump();
  });
}

/** 저장된 미리보기를 브라우저가 못 그렸다. 지우고 이번 실행에서는 원본을 쓴다. */
export async function dropBrokenPreview(ref: string): Promise<void> {
  failed.add(ref);
  await deletePreviewFile(ref);
}

async function readSaved(ref: string): Promise<Blob | typeof USE_ORIGINAL | null> {
  try {
    const file = await getPreviewFile(ref);
    if (!file) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 1 && bytes[0] === USE_ORIGINAL.charCodeAt(0)) return USE_ORIGINAL;
    const type = wholePreview(bytes);
    return type ? new Blob([bytes], { type }) : null;
  } catch {
    return null;
  }
}

function pump(): void {
  while (running.size < CONCURRENCY && queued.size > 0) {
    const visible = [...queued].find(([, waiters]) => [...waiters].some((w) => w.isVisible()));
    const [ref, waiters] = visible ?? [...queued][0];
    queued.delete(ref);
    running.set(ref, waiters);
    void make(ref).then((preview) => {
      running.delete(ref);
      for (const w of waiters) w.done(preview);
      pump();
      if (running.size === 0) releaseWorkersSoon();
    });
  }
}

async function make(ref: string): Promise<Blob | null> {
  try {
    const original = await getBlob(ref);
    if (!original) return null;
    const made = await (maker ?? makeInWorker)(original);
    void save(ref, original, made);
    return made === "original" ? null : made;
  } catch {
    failed.add(ref);
    return null;
  }
}

/** 저장에 실패해도 조용히 넘어간다. 다음 실행에서 다시 만든다. */
async function save(ref: string, original: Blob, made: Blob | "original"): Promise<void> {
  try {
    await putPreviewFile(ref, made === "original" ? new Blob([USE_ORIGINAL]) : made);
  } catch {
    await deletePreviewFile(ref);
    return;
  }
  // 만드는 사이 원본이 지워지거나 바뀌었으면 옛 그림을 남기지 않는다.
  const now = await getBlob(ref).catch(() => null);
  if (!now || now.size !== original.size || (now as File).lastModified !== (original as File).lastModified) {
    await deletePreviewFile(ref);
  }
}

/* ── 워커 ─────────────────────────────────────────────────────── */

const idle: Worker[] = [];
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

function workersAvailable(): boolean {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined";
}

async function makeInWorker(original: Blob): Promise<Blob | "original"> {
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
    worker.postMessage(original);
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
