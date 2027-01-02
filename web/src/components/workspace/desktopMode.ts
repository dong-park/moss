import { canCreateCards, useWorkspace } from "@/state/workspace";

export interface CreateNoteOptions {
  clientX?: number;
  clientY?: number;
}

export interface MossDesktopBridge {
  createNote: (opts?: CreateNoteOptions) => string | null;
  openPalette?: (opts?: CreateNoteOptions) => void;
  setDesktopMode: (enabled: boolean) => void;
  isDesktopMode: () => boolean;
}

export const MOSS_CREATE_NOTE_EVENT = "moss:create-note";
export const MOSS_OPEN_PALETTE_EVENT = "moss:open-palette";

declare global {
  interface Window {
    __mossDesktop?: MossDesktopBridge;
    __MOSS_DESKTOP_MODE__?: boolean;
  }
}

/**
 * 첫 페인트 전 동기 실행 스크립트(layout.tsx `<head>`).
 * `?desktop=1`로 열린 경우 React 하이드레이션 전에 `html[data-desktop="1"]`을 붙여
 * macOS 투명 WKWebView의 초기 배경 플래시를 막는다.
 */
export const DESKTOP_BOOTSTRAP_SCRIPT =
  '(function(){try{var p=new URLSearchParams(window.location.search);if(p.get("desktop")==="1"||window.__MOSS_DESKTOP_MODE__){document.documentElement.dataset.desktop="1";}}catch(_e){}})();';

/** URL query string에 `desktop=1`이 있는지 판정한다. */
export function isDesktopSearch(search: string): boolean {
  return new URLSearchParams(search).get("desktop") === "1";
}

/** 초기 마운트 시 데스크톱 모드 여부를 판정한다(URL 쿼리·사전 주입 플래그·DOM 속성). */
export function detectInitialDesktopMode(): boolean {
  if (typeof window === "undefined") return false;
  if (isDesktopSearch(window.location.search)) return true;
  if (window.__MOSS_DESKTOP_MODE__) return true;
  if (typeof document !== "undefined" && document.documentElement.dataset.desktop === "1") {
    return true;
  }
  return false;
}

/**
 * 보드 경로(`/b/<id>`)를 만든다.
 * 데스크톱 오버레이 세션에서는 새로고침(`Cmd+R`) 후에도 모드가 유지되도록
 * `simple=1&desktop=1` 쿼리를 보존한다. 일반 웹 모드에서는 기존과 같이 경로만 반환한다.
 */
export function buildBoardUrl(
  boardId: string,
  currentSearch: string,
  desktopMode: boolean,
): string {
  const basePath = `/b/${boardId}`;
  if (!desktopMode && !isDesktopSearch(currentSearch)) {
    return basePath;
  }
  const params = new URLSearchParams(currentSearch);
  params.set("simple", "1");
  params.set("desktop", "1");
  return `${basePath}?${params.toString()}`;
}

/** `html[data-desktop="1"]` 속성을 동기화한다. */
export function applyDesktopDocumentFlag(enabled: boolean): void {
  if (typeof document === "undefined") return;
  if (enabled) {
    document.documentElement.dataset.desktop = "1";
  } else {
    delete document.documentElement.dataset.desktop;
  }
}

/**
 * `window.__mossDesktop.setDesktopMode(enabled)` 호출 시 URL의 `desktop` 쿼리를
 * 현재 상태와 맞춰 새로고침 시에도 일관되게 유지한다.
 */
export function syncDesktopUrlParam(enabled: boolean): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (enabled) {
    params.set("simple", "1");
    params.set("desktop", "1");
  } else {
    params.delete("desktop");
  }
  const query = params.toString();
  const next = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) {
    window.history.replaceState(window.history.state, "", next);
  }
}

/**
 * 빈 캔버스 영역인지 판정한다.
 * 카드(`[data-card-id]`), 에디터, UI 패널 위는 false를 반환해 기존 동작을 보존한다.
 */
export function isEmptyCanvasTarget(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  if (!target || !currentTarget) return false;
  if (target === currentTarget) return true;
  if (target instanceof Element && target.getAttribute("data-canvas-world") === "true") {
    return true;
  }
  return false;
}

/** 브라우저 client 좌표를 zoom·pan이 반영된 캔버스 월드 좌표로 변환한다. */
export function clientToWorld(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRectReadOnly, "left" | "top">,
  viewport: { x: number; y: number; scale: number },
): { x: number; y: number } {
  const scale = viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: (clientX - rect.left - viewport.x) / scale,
    y: (clientY - rect.top - viewport.y) / scale,
  };
}

/**
 * 네이티브 트레이/메뉴 또는 CustomEvent에서 새 메모를 생성한다.
 * - `clientX`, `clientY`가 모두 유한 숫자이면 해당 화면 좌표의 월드 위치에 생성.
 * - 생략 시 현재 캔버스 뷰포트 중앙(겹침 회피 포함)에 생성.
 */
export function createNoteFromDesktop(
  opts?: CreateNoteOptions,
  canvasEl?: HTMLElement | null,
): string | null {
  if (!canCreateCards()) return null;
  const ws = useWorkspace.getState();
  if (ws.view !== "canvas") {
    useWorkspace.setState({ view: "canvas" });
  }
  const el =
    canvasEl ??
    (typeof document !== "undefined"
      ? document.querySelector<HTMLElement>('[data-canvas-root="true"]')
      : null);

  if (
    typeof opts?.clientX === "number" &&
    Number.isFinite(opts.clientX) &&
    typeof opts?.clientY === "number" &&
    Number.isFinite(opts.clientY)
  ) {
    const rect = el?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const { x, y } = clientToWorld(
      opts.clientX,
      opts.clientY,
      rect,
      useWorkspace.getState().viewport,
    );
    return useWorkspace.getState().addCardAt("text", x, y);
  }

  const rect = el?.getBoundingClientRect();
  const size =
    rect && rect.width > 0 && rect.height > 0
      ? { width: rect.width, height: rect.height }
      : undefined;
  return useWorkspace.getState().addCardAtViewportCenter("text", size);
}
