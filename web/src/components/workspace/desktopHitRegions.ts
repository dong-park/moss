import { useEffect, useRef } from "react";

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopHitRegionsPayload {
  rects: HitRect[];
  captureAll: boolean;
}

export const DESKTOP_INTERACTIVE_SELECTOR =
  "[data-card-id], [data-testid='canvas-context-menu'], [data-radix-popper-content-wrapper], [role='dialog'], [role='alertdialog'], [role='menu'], [data-canvas-control]";

export const DESKTOP_OVERLAY_CAPTURE_SELECTOR =
  "[data-radix-popper-content-wrapper], [role='dialog'], [role='alertdialog'], [role='menu']";

const DEFAULT_FALLBACK_PAYLOAD: DesktopHitRegionsPayload = {
  rects: [],
  captureAll: true,
};

interface TauriInternalsWindow extends Window {
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
}

/**
 * 데스크톱 오버레이가 가로채야 하는 화면 내 인터랙티브 사각형 목록과 전체 캡처 여부를 수집한다.
 * 빈 바탕화면은 제외되므로 일반 클릭·드래그·Finder 우클릭은 바탕화면으로 자동 통과한다.
 */
export function collectDesktopHitRegions(
  doc: Document,
  forceCaptureAll: boolean,
): DesktopHitRegionsPayload {
  let captureAll = forceCaptureAll;
  if (!captureAll) {
    const overlays = doc.querySelectorAll<HTMLElement>(
      DESKTOP_OVERLAY_CAPTURE_SELECTOR,
    );
    for (const el of overlays) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        captureAll = true;
        break;
      }
    }
  }

  const rects: HitRect[] = [];
  const elements = doc.querySelectorAll<HTMLElement>(DESKTOP_INTERACTIVE_SELECTOR);
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    rects.push({
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    });
  }

  return { rects, captureAll };
}

/** 두 히트 영역 페이로드가 동일한지 비교해 불필요한 IPC 호출을 막는다. */
export function hitRegionsEqual(
  a: DesktopHitRegionsPayload | null,
  b: DesktopHitRegionsPayload,
): boolean {
  if (!a) return false;
  if (a.captureAll !== b.captureAll) return false;
  if (a.rects.length !== b.rects.length) return false;
  for (let i = 0; i < a.rects.length; i += 1) {
    const ra = a.rects[i];
    const rb = b.rects[i];
    if (
      ra.x !== rb.x ||
      ra.y !== rb.y ||
      ra.width !== rb.width ||
      ra.height !== rb.height
    ) {
      return false;
    }
  }
  return true;
}

let warnedHitRegionError = false;

/** Tauri 데스크톱 창에 최신 히트 영역을 전달한다(일반 웹 브라우저에서는 안전하게 no-op). */
export function sendDesktopHitRegions(payload: DesktopHitRegionsPayload): void {
  if (typeof window === "undefined") return;
  const invoke = (window as TauriInternalsWindow).__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== "function") return;
  void invoke("update_desktop_hit_regions", { payload }).catch((err: unknown) => {
    if (!warnedHitRegionError) {
      warnedHitRegionError = true;
      console.warn("[moss-desktop] update_desktop_hit_regions failed:", err);
    }
  });
}

/**
 * 데스크톱 모드에서 캔버스 위 카드·팔레트·팝오버의 화면 좌표를 네이티브 창에 동기화한다.
 * 빈 바탕화면은 통과시키고, 언마운트/비활성화 시에는 `captureAll: true`로 복원한다.
 */
export function useDesktopHitRegionSync({
  enabled,
  forceCaptureAll,
  depsKey,
}: {
  enabled: boolean;
  forceCaptureAll: boolean;
  depsKey: string;
}): void {
  const lastSentRef = useRef<DesktopHitRegionsPayload | null>(null);
  const wasEnabledRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      if (wasEnabledRef.current) {
        wasEnabledRef.current = false;
        lastSentRef.current = DEFAULT_FALLBACK_PAYLOAD;
        sendDesktopHitRegions(DEFAULT_FALLBACK_PAYLOAD);
      }
      return;
    }
    wasEnabledRef.current = true;

    let rafId = 0;
    const syncNow = () => {
      if (typeof document === "undefined") return;
      const next = collectDesktopHitRegions(document, forceCaptureAll);
      if (hitRegionsEqual(lastSentRef.current, next)) return;
      lastSentRef.current = next;
      sendDesktopHitRegions(next);
    };

    const scheduleSync = () => {
      if (typeof window === "undefined") return;
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncNow();
      });
    };

    scheduleSync();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined" && document.body) {
      observer = new MutationObserver(scheduleSync);
      observer.observe(document.body, { childList: true, subtree: false });
    }
    window.addEventListener("resize", scheduleSync);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleSync);
    };
  }, [enabled, forceCaptureAll, depsKey]);

  useEffect(() => {
    return () => {
      if (wasEnabledRef.current) {
        wasEnabledRef.current = false;
        lastSentRef.current = DEFAULT_FALLBACK_PAYLOAD;
        sendDesktopHitRegions(DEFAULT_FALLBACK_PAYLOAD);
      }
    };
  }, []);
}
