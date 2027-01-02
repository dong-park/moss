/* ─────────────────────────────────────────────────────────────
 * 펜은 쓰기, 손가락은 이동 — 펜 기기 기억과 손바닥 거르기.
 *
 * 1. 펜이 한 번이라도 닿은 기기를 이 기기의 localStorage에만 적는다(동기화하지 않는다).
 *    그 기기에서는 도구를 들고 있어도 손가락이 그리지 않는다.
 * 2. 펜이 닿아 있는 동안의 터치는 손바닥이다. window 캡처 단계에서 삼켜 어떤 화면도 못 보게 한다.
 *    펜보다 먼저 닿아 있던 터치는 pointercancel을 대신 보내 하던 일을 거두게 한 뒤 삼킨다.
 *    한 번 거른 터치는 펜을 뗀 뒤에도 그 손을 뗄 때까지 거른다.
 * 3. 펜을 뗀 직후에 닿은 터치는 획 사이에 내려앉은 손바닥일 수 있다. 화면 이동만 하고 고르지 않는다.
 * 4. 획이나 3의 터치 뒤에 브라우저가 이어 보내는 마우스 이벤트는 삼킨다 — 방금 쓴 획을 고르지 않게 한다.
 * 5. 펜이 쓰는 동안의 touchmove는 막는다. 막지 않으면 iPadOS 손글씨 입력(Scribble)이 이어 쓰는
 *    획을 가로채 페이지에 보내지 않는다(WebKit 217430). 글 입력칸에 닿은 펜은 그대로 둔다.
 * ───────────────────────────────────────────────────────────── */

import { useEffect, useSyncExternalStore } from "react";

export const PEN_DEVICE_KEY = "moss:pen-device";

let penDevice: boolean | null = null;
const penDeviceListeners = new Set<() => void>();

/** 이 기기에 펜이 닿은 적이 있나. */
export function isPenDevice(): boolean {
  if (penDevice === null) {
    try {
      penDevice = typeof window !== "undefined" && window.localStorage.getItem(PEN_DEVICE_KEY) === "1";
    } catch {
      penDevice = false;
    }
  }
  return penDevice;
}

function rememberPenDevice(): void {
  if (isPenDevice()) return;
  penDevice = true;
  try {
    window.localStorage.setItem(PEN_DEVICE_KEY, "1");
  } catch {
    // 저장소가 막혀도 이 창에서는 기억한다.
  }
  for (const listener of penDeviceListeners) listener();
}

function subscribePenDevice(listener: () => void): () => void {
  penDeviceListeners.add(listener);
  return () => { penDeviceListeners.delete(listener); };
}

export function usePenDevice(): boolean {
  return useSyncExternalStore(subscribePenDevice, isPenDevice, () => false);
}

/** 이 포인터가 그려도 되나 — 펜을 쓰는 기기에서 손가락은 이동만 한다. */
export function canPointerDraw(pointerType: string): boolean {
  return pointerType !== "touch" || !isPenDevice();
}

const pens = new Set<number>();
/** 지금 닿아 있는 터치와 처음 닿은 요소. */
const touches = new Map<number, EventTarget | null>();
/** 손바닥으로 보고 거르는 터치(pointerId). */
const palms = new Set<number>();
// TouchEvent의 identifier는 pointerId와 다른 번호라 따로 센다.
const touchIds = new Set<number>();
const palmTouchIds = new Set<number>();
/** 펜을 뗀 직후에 닿은 터치(pointerId). */
const afterPenTouches = new Set<number>();
let lastPenUpAt = -Infinity;
/** 마지막 누름에 이어 오는 마우스 이벤트를 삼킬까. 다음 누름에서 풀린다. */
let muteMouse = false;
/** 지금 닿아 있는 펜이 획을 쓰는 중인가. */
let penWriting = false;
let lastDownType = "";
let cancelling = false;

/**
 * 손바닥으로 거른 터치인가. 대신 보낸 pointercancel을 받는 쪽이 "손을 뗐다"(지금까지 한 일을
 * 남긴다)와 "없던 일"(되돌린다)을 가르는 데 쓴다.
 */
export function isPalmTouch(pointerId: number): boolean {
  return palms.has(pointerId);
}

/** 펜을 뗀 뒤 이 시간 안에 닿은 터치는 고르기로 읽지 않는다. */
export const AFTER_PEN_MS = 800;

export function isAfterPenTouch(pointerId: number): boolean {
  return afterPenTouches.has(pointerId);
}

/** 이번 누름은 쓰기나 이동이다 — 이어 오는 mousedown·click을 아무도 못 보게 한다. */
export function muteFollowingMouse(): void {
  muteMouse = true;
}

/** 펜이 획을 쓰기 시작했다. */
export function startPenWriting(): void {
  penWriting = true;
  muteFollowingMouse();
}

function onMouse(e: MouseEvent): void {
  // 키보드로 누른 버튼의 click은 detail이 0이고 포인터와 무관하다.
  if (muteMouse && e.detail !== 0) swallow(e);
}

function swallow(e: Event): void {
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
}

function cancelTouch(id: number, target: EventTarget | null): void {
  const init = { bubbles: true, cancelable: false };
  const event = typeof PointerEvent === "function"
    ? new PointerEvent("pointercancel", { ...init, pointerId: id, pointerType: "touch" })
    : Object.defineProperties(new Event("pointercancel", init), {
        pointerId: { value: id },
        pointerType: { value: "touch" },
      });
  (target instanceof Node && target.isConnected ? target : window).dispatchEvent(event);
}

function onPenDown(id: number): void {
  rememberPenDevice();
  pens.add(id);
  for (const t of touchIds) palmTouchIds.add(t);
  const resting = [...touches].filter(([touch]) => !palms.has(touch));
  for (const [touch] of resting) palms.add(touch);
  cancelling = true;
  try {
    for (const [touch, target] of resting) cancelTouch(touch, target);
  } finally {
    cancelling = false;
  }
}

function onDown(e: PointerEvent): void {
  lastDownType = e.pointerType;
  // 쓰는 중에 닿은 손바닥은 새 누름이 아니다.
  if (e.pointerType !== "touch" || pens.size === 0) muteMouse = false;
  if (e.pointerType === "pen") {
    penWriting = false;
    onPenDown(e.pointerId);
    return;
  }
  if (e.pointerType !== "touch") return;
  palms.delete(e.pointerId); // 놓친 pointerup 뒤 같은 번호로 새로 닿았다.
  touches.set(e.pointerId, e.target);
  if (Date.now() - lastPenUpAt < AFTER_PEN_MS) afterPenTouches.add(e.pointerId);
  else afterPenTouches.delete(e.pointerId);
  if (pens.size === 0) return;
  palms.add(e.pointerId);
  swallow(e);
}

function onMove(e: PointerEvent): void {
  // 떠 있는 펜이 왔다면 펜을 뗀 것을 놓친 것이다 — 손가락이 영영 막히지 않게 푼다.
  if (e.pointerType === "pen" && e.buttons === 0) pens.delete(e.pointerId);
  if (palms.has(e.pointerId)) swallow(e);
}

function onEnd(e: PointerEvent): void {
  if (cancelling) return;
  if (palms.has(e.pointerId)) swallow(e);
  // 포인터 캡처가 풀리거나 다른 요소로 옮겨 간 것은 뗀 것이 아니다.
  if (e.type === "lostpointercapture") return;
  if (pens.delete(e.pointerId)) {
    lastPenUpAt = Date.now();
    penWriting = false;
  }
  touches.delete(e.pointerId);
  palms.delete(e.pointerId);
}

/** 사파리는 touchType으로 펜을 알려 준다. 없으면 바로 앞 pointerdown의 종류로 본다. */
function isStylus(touch: Touch): boolean {
  const type = (touch as Touch & { touchType?: string }).touchType;
  return type ? type === "stylus" : lastDownType === "pen";
}

// 포인터 이벤트를 삼켜도 브라우저 스크롤과 손을 뗄 때의 click은 남는다. 그 둘은 터치 이벤트에서 막는다.
function onTouch(e: TouchEvent): void {
  let blocked = false;
  for (const t of Array.from(e.changedTouches)) {
    if (e.type === "touchstart" && !isStylus(t)) {
      palmTouchIds.delete(t.identifier);
      touchIds.add(t.identifier);
      if (pens.size > 0) palmTouchIds.add(t.identifier);
    }
    if (palmTouchIds.has(t.identifier)) blocked = true;
    if (e.type === "touchmove" && penWriting && isStylus(t)) blocked = true;
    if (e.type === "touchend" || e.type === "touchcancel") {
      touchIds.delete(t.identifier);
      palmTouchIds.delete(t.identifier);
    }
  }
  if (blocked && e.cancelable) e.preventDefault();
}

/** 손바닥이 오래 얹혀 뜨는 메뉴를 막는다. */
function onContextMenu(e: Event): void {
  if (palms.size > 0) swallow(e);
}

function reset(): void {
  pens.clear();
  touches.clear();
  palms.clear();
  touchIds.clear();
  palmTouchIds.clear();
  afterPenTouches.clear();
  lastPenUpAt = -Infinity;
  penWriting = false;
  muteMouse = false;
}

function onHidden(): void {
  if (document.visibilityState === "hidden") reset();
}

const ENDS = ["pointerup", "pointercancel", "lostpointercapture"] as const;
const MICE = ["mousedown", "mouseup", "click", "dblclick"] as const;
const TOUCHES = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;
let installs = 0;

function install(): () => void {
  if (installs++ === 0) {
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, { capture: true, passive: false });
    for (const type of ENDS) window.addEventListener(type, onEnd, true);
    for (const type of TOUCHES) window.addEventListener(type, onTouch, { capture: true, passive: false });
    for (const type of MICE) window.addEventListener(type, onMouse, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", onHidden);
  }
  return () => {
    if (--installs > 0) return;
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointermove", onMove, true);
    for (const type of ENDS) window.removeEventListener(type, onEnd, true);
    for (const type of TOUCHES) window.removeEventListener(type, onTouch, true);
    for (const type of MICE) window.removeEventListener(type, onMouse, true);
    window.removeEventListener("contextmenu", onContextMenu, true);
    window.removeEventListener("blur", reset);
    document.removeEventListener("visibilitychange", onHidden);
    reset();
  };
}

/** 다른 입력 리스너보다 먼저 들어야 한다 — 입력 훅들보다 앞에서 부른다. */
export function usePalmGuard(): void {
  useEffect(install, []);
}

/** 테스트 전용 — 기기 기억까지 비운다. */
export function __resetPenInputForTest(): void {
  reset();
  penDevice = null;
  try { window.localStorage.removeItem(PEN_DEVICE_KEY); } catch { /* 저장소 없음 */ }
}
