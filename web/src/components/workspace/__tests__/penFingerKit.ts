import { act, fireEvent } from "@testing-library/react";

/** 브라우저처럼 포인터 이벤트 하나를 보낸다. 펜은 닿아 있는 동안 buttons가 1이다. */
export function point(
  kind: "pen" | "touch" | "mouse",
  target: Element | Window,
  type: "down" | "move" | "up" | "cancel" | "hover",
  id: number,
  x: number,
  y: number,
): Event {
  const name = `pointer${type === "hover" ? "move" : type}`;
  const pressed = type === "down" || type === "move";
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: pressed ? 1 : 0 });
  Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: kind } });
  fireEvent(target, event);
  return event;
}

export function drag(
  kind: "pen" | "touch" | "mouse",
  target: Element,
  id: number,
  from: [number, number],
  to: [number, number],
): void {
  point(kind, target, "down", id, ...from);
  point(kind, target, "move", id, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  point(kind, target, "move", id, ...to);
  point(kind, target, "up", id, ...to);
}

/** 터치 이벤트 하나. 브라우저가 스크롤·click을 이어 갈지는 defaultPrevented로 본다. */
export function touchEvent(target: Element, type: "start" | "move" | "end", id: number, touchType = "direct"): Event {
  const event = new Event(`touch${type}`, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "changedTouches", { value: [{ identifier: id, touchType }] });
  act(() => { target.dispatchEvent(event); });
  return event;
}
