import type { ShrunkBackground } from "./shrink";

const TIMEOUT_MS = 30_000;

/**
 * 워커를 하나 띄워 배경을 줄이고 바로 끈다. 워커를 꺼야 큰 그림에 쓴 메모리가 확실히 돌아온다.
 * 줄일 필요가 없거나, 줄이지 못했거나, signal이 끊기면 null이다.
 */
export async function shrinkInWorker(original: Blob, signal: AbortSignal): Promise<ShrunkBackground | null> {
  if (signal.aborted || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const finish = (result: ShrunkBackground | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", giveUp);
      worker.terminate();
      resolve(result);
    };
    const giveUp = () => finish(null);
    const timer = setTimeout(giveUp, TIMEOUT_MS);
    signal.addEventListener("abort", giveUp);
    worker.onerror = giveUp;
    worker.onmessage = (e: MessageEvent<{ result?: ShrunkBackground | null }>) => finish(e.data.result ?? null);
    worker.postMessage(original);
  });
}
