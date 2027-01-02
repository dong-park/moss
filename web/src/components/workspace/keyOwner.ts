import { useEffect, useRef, type RefObject } from "react";
import { isComposingKey } from "./ime";
import { isTypingTarget } from "./undoKeys";

/* ─────────────────────────────────────────────────────────────
 * 키 주인 판정 — 키는 맨 위 창만 받는다.
 *
 * 캔버스 단축키는 window에 걸려 있어 창이 열려도 키가 온다. 창마다 막으면 새 창에서 다시
 * 빠지므로, 캔버스 쪽이 DOM을 보고 양보한다.
 * - 모달 창: 포커스가 어디 있든 캔버스는 키를 받지 않는다. Radix Dialog는 data-state="open",
 *   직접 그린 창은 aria-modal="true"로 알아본다.
 * - 공유 창: 포커스가 연 버튼이나 바탕에 남아도 열린 동안 막는다.
 * - 그 밖의 모달이 아닌 창(휴지통·스티커·Finder)과 메뉴: 포커스가 그 안에 있을 때만 막는다.
 * ───────────────────────────────────────────────────────────── */

const MODAL = '[role="dialog"][aria-modal="true"], [role="dialog"][data-state="open"]';
const KEY_OWNER = '[role="dialog"], [role="menu"]';
/** 모달은 아니지만 바깥을 누르면 닫혀서, 열린 동안 캔버스에서 일할 수 없는 창(공유)이 단다. */
const HOLDS_KEYS = "[data-holds-keys]";

/** 모달 창이 열려 있는가. `except`에 맞는 창은 세지 않는다. */
export function isModalOpen(except?: string): boolean {
  return [...document.querySelectorAll(MODAL)].some((el) => !except || !el.matches(except));
}

const targetOf = (e: Event) => (e.target instanceof Element ? e.target : document.activeElement);

/**
 * 캔버스 단축키(키·복사·붙여넣기)가 이 이벤트를 넘겨야 하는가 — 창의 것이거나 이미 처리됐다.
 *
 * 입력칸이 기본 동작을 막은 키는 처리된 것으로 보지 않는다. 카드 편집 칸의 Esc(편집을 끝내고
 * 캔버스가 선택까지 푼다)와 할 일 칸의 ⌘Enter(다음 카드)는 기본 동작만 막고 캔버스로 넘긴다.
 */
export function windowOwnsKeys(e: Event): boolean {
  const target = targetOf(e);
  if (isModalOpen() || document.querySelector(HOLDS_KEYS) || target?.closest(KEY_OWNER)) return true;
  return e.defaultPrevented && !isTypingTarget(target);
}

const escapeLayers: symbol[] = [];

/**
 * 모달이 아닌 창의 Esc 닫기. 가장 나중에 연 창 하나만 닫고 이벤트에 처리 표시를 남긴다.
 * capture로 받아 캔버스의 Esc(선택 해제)보다 먼저 표시한다. 위에 모달이 있거나, 포커스가
 * 다른 창·입력칸에 있거나, 한글 조합 중이면 그쪽 몫이다.
 */
export function useEscapeLayer(
  open: boolean,
  rootRef: RefObject<HTMLElement | null>,
  onEscape: () => void,
): void {
  const latest = useRef(onEscape);
  useEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!open) return;
    const layer = Symbol();
    escapeLayers.push(layer);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isComposingKey(e)) return;
      if (escapeLayers.at(-1) !== layer || isModalOpen()) return;
      const target = targetOf(e);
      if (!rootRef.current?.contains(target) && (isTypingTarget(target) || target?.closest(KEY_OWNER))) return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      escapeLayers.splice(escapeLayers.indexOf(layer), 1);
    };
  }, [open, rootRef]);
}
