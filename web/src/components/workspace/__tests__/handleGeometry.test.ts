import { describe, expect, it } from "vitest";
import type { ConnectionSide } from "@/state/db/schema";
import type { ResizeDirection } from "../cardSizing";
import { CARD_MIN_HEIGHT, CARD_MIN_WIDTH } from "@/state/workspace";
import { DOT_HIT, DOT_INSET, EDGE_OUTSET, dotHitBox, boxesOverlap, resizeHitStyle, resolveHitStyle } from "../handleGeometry";

const SIDES: ConnectionSide[] = ["top", "right", "bottom", "left"];
const DIRS: ResizeDirection[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

describe("spec 020 · 크기 조절 칸이 떠 있으면 연결점 칸과 겹치지 않는다", () => {
  const sizes: [number, number][] = [
    [CARD_MIN_WIDTH, CARD_MIN_HEIGHT],
    [CARD_MIN_WIDTH, CARD_MIN_WIDTH],
    [240, 180],
    [600, 90],
    [80, 400],
  ];
  for (const [w, h] of sizes) {
    it(`${w}×${h} 카드`, () => {
      for (const side of SIDES) {
        const arrow = dotHitBox(side, w, h);
        for (const dir of DIRS) {
          const resize = resolveHitStyle(resizeHitStyle(dir), w, h);
          expect(boxesOverlap(arrow, resize), `${side} 연결점 × ${dir} 크기 조절`).toBe(false);
        }
      }
    });

    it(`${w}×${h} 카드 · 밖으로 낸 왼쪽 연결점`, () => {
      const dot = dotHitBox("left", w, h, true);
      expect(dot.left + dot.width).toBeLessThanOrEqual(0);
      for (const dir of DIRS) {
        expect(boxesOverlap(dot, resolveHitStyle(resizeHitStyle(dir), w, h)), `${dir} 크기 조절`).toBe(false);
      }
    });
  }

  it("연결점 칸은 변 가운데에서 카드 안쪽에 있다", () => {
    expect(dotHitBox("top", 200, 100)).toEqual({ left: 90, top: DOT_INSET - DOT_HIT / 2, width: DOT_HIT, height: DOT_HIT });
    expect(dotHitBox("right", 200, 100)).toEqual({ left: 200 - DOT_INSET - DOT_HIT / 2, top: 40, width: DOT_HIT, height: DOT_HIT });
    expect(dotHitBox("bottom", 200, 100).top + DOT_HIT).toBe(100 - EDGE_OUTSET);
    expect(dotHitBox("left", 200, 100).left).toBe(EDGE_OUTSET);
  });

  it("변 크기 조절 칸은 변 길이 전체를 덮는다", () => {
    expect(resolveHitStyle(resizeHitStyle("n"), 200, 100)).toEqual({ left: 0, top: -8, width: 200, height: 16 });
    expect(resolveHitStyle(resizeHitStyle("e"), 200, 100)).toEqual({ left: 192, top: 0, width: 16, height: 100 });
    expect(resolveHitStyle(resizeHitStyle("se"), 200, 100)).toEqual({ left: 190, top: 90, width: 20, height: 20 });
  });

  it("겹침 판정: 변만 닿으면 겹침이 아니다", () => {
    expect(boxesOverlap({ left: 0, top: 0, width: 10, height: 10 }, { left: 10, top: 0, width: 5, height: 5 })).toBe(false);
    expect(boxesOverlap({ left: 0, top: 0, width: 10, height: 10 }, { left: 9, top: 9, width: 5, height: 5 })).toBe(true);
  });
});
