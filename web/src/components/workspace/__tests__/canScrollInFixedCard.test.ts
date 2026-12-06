import { describe, expect, it } from "vitest";
import { canScrollInFixedCard } from "../Canvas";

function scroller(fixed: boolean, scrollTop: number) {
  const card = document.createElement("div");
  if (fixed) card.setAttribute("data-fixed-height", "true");
  const box = document.createElement("div");
  box.style.overflowY = "auto";
  Object.defineProperty(box, "scrollHeight", { value: 300 });
  Object.defineProperty(box, "clientHeight", { value: 100 });
  box.scrollTop = scrollTop;
  const text = document.createElement("p");
  box.appendChild(text);
  card.appendChild(box);
  document.body.appendChild(card);
  return text;
}

describe("canScrollInFixedCard", () => {
  it("높이를 정한 카드 안에서 더 내려갈 글이 있으면 칸이 휠을 받는다", () => {
    expect(canScrollInFixedCard(scroller(true, 0), 40)).toBe(true);
  });
  it("맨 아래·맨 위에서 더 갈 곳이 없으면 판이 휠을 받는다", () => {
    expect(canScrollInFixedCard(scroller(true, 200), 40)).toBe(false);
    expect(canScrollInFixedCard(scroller(true, 0), -40)).toBe(false);
  });
  it("높이를 정하지 않은 카드는 늘 판이 휠을 받는다", () => {
    expect(canScrollInFixedCard(scroller(false, 0), 40)).toBe(false);
  });
});
