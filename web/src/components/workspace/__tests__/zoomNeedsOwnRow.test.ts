import { describe, expect, it } from "vitest";
import { zoomNeedsOwnRow } from "../useCompactControls";

// moss/180: 손가락 화면의 44px 줌 단추는 1024px 에서 도크와 겹친다 — 줌 막대를 도크 위 줄로 올린다.
describe("zoomNeedsOwnRow", () => {
  it("마우스 화면은 1024px 부터 도크 옆에 둔다", () => {
    expect(zoomNeedsOwnRow(1023, false)).toBe(true);
    expect(zoomNeedsOwnRow(1024, false)).toBe(false);
  });
  it("손가락 화면은 1440px 아래면 위 줄로 올린다", () => {
    expect(zoomNeedsOwnRow(1024, true)).toBe(true);
    expect(zoomNeedsOwnRow(1366, true)).toBe(true);
    expect(zoomNeedsOwnRow(1440, true)).toBe(false);
  });
});
