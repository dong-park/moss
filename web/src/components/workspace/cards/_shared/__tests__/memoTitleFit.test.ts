import { describe, expect, it } from "vitest";
import { fitTitlePx, maxTitlePx, TITLE_LINE_HEIGHT } from "../memoTitleFit";

// 글자 수 n, 폭 w일 때 글자 폭을 px로 잡은 단순 감싸기 모형.
const wrapped = (n: number, w: number) => (px: number) =>
  Math.ceil((n * px) / w) * TITLE_LINE_HEIGHT * px;

describe("fitTitlePx — 메모 앞면 제목 크기", () => {
  it("정사각 메모의 짧은 제목은 최대 크기 그대로(null)", () => {
    expect(fitTitlePx(wrapped(4, 200), 200, 200, 4)).toBeNull();
  });

  it("가로로 긴 메모는 높이에 맞춰 줄인다", () => {
    // 스크린샷의 메모: 글 칸 534×173, 「경쟁력 있는 개발자가 된다」 13자
    const h = wrapped(13, 534);
    const px = fitTitlePx(h, 534, 173, 4)!;
    expect(px).toBeLessThan(maxTitlePx(534));
    expect(h(px)).toBeLessThanOrEqual(173 + 1);
    expect(h(px + 1)).toBeGreaterThan(173 + 1);
  });

  it("줄 수 제한(썸네일 있음 2줄)을 넘지 않게 줄인다", () => {
    const h = wrapped(30, 200);
    const px = fitTitlePx(h, 200, 1000, 2)!;
    expect(h(px)).toBeLessThanOrEqual(2 * TITLE_LINE_HEIGHT * px + 1);
  });

  it("아무리 줄여도 안 들어가면 최소 12px", () => {
    expect(fitTitlePx(() => 9999, 200, 50, 4)).toBe(12);
  });
});
