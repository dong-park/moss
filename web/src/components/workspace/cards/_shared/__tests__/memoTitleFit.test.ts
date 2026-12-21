import { describe, expect, it } from "vitest";
import { fitTitlePx, maxTitlePx, stepTitlePx, TITLE_LINE_HEIGHT, TITLE_SIZE_SCALE } from "../memoTitleFit";

// 글자 수 n, 폭 w일 때 글자 폭을 px로 잡은 단순 감싸기 모형.
const wrapped = (n: number, w: number) => (px: number) =>
  Math.ceil((n * px) / w) * TITLE_LINE_HEIGHT * px;

describe("stepTitlePx — moss/250 크기 단계", () => {
  const px = (title: number, w: number, h: number, size: keyof typeof TITLE_SIZE_SCALE) => {
    const s = TITLE_SIZE_SCALE[size];
    const heightAt = wrapped(title, w);
    const fitM = fitTitlePx(heightAt, w, h, 4);
    const v = stepTitlePx(fitM, fitTitlePx(heightAt, w, h, 4, s), s);
    return v ?? maxTitlePx(w, s);
  };

  it("짧은 제목은 S < M < L < XL, M 은 지금 크기", () => {
    const sizes = (["s", "m", "l", "xl"] as const).map((k) => px(2, 196, 196, k));
    expect(sizes[0]).toBeLessThan(sizes[1]);
    expect(sizes[1]).toBeLessThan(sizes[2]);
    expect(sizes[2]).toBeLessThan(sizes[3]);
    expect(sizes[1]).toBe(maxTitlePx(196));
  });

  it("M 에서 이미 줄어든 긴 제목도 S < M < L < XL 이다", () => {
    const sizes = (["s", "m", "l", "xl"] as const).map((k) => px(26, 196, 196, k));
    expect(sizes[1]).toBeLessThan(maxTitlePx(196));
    expect(sizes[0]).toBeLessThan(sizes[1]);
    expect(sizes[1]).toBeLessThan(sizes[2]);
    expect(sizes[2]).toBeLessThan(sizes[3]);
  });
});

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
