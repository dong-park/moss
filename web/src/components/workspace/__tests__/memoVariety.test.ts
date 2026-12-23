import { describe, expect, it } from "vitest";
import {
  MEMO_COLORS,
  MEMO_DEFAULT_TINT,
  MEMO_ROTATION_MAX_DEG,
  cardRotationDeg,
  formatDeg,
  memoBaseTransform,
  memoLiftedTransform,
  memoRotationDeg,
  memoTint,
} from "../memoVariety";

/**
 * FEAT-memo-variety AC-1·3·4·5 — 각도·색이 id 해시로 정해지는 규칙(순수 로직).
 * DOM 배선은 DraggableCard.memoVariety.test.tsx / MemoTint.test.tsx가 덮는다.
 */

/** 결정적 LCG — "무작위 id"를 실행마다 같게 만들어 분포 테스트를 안정시킨다. */
function randomIds(n: number): string[] {
  let s = 123456789;
  const next = () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(`memo-${Math.floor(next() * 1e12)}-${i}`);
  return ids;
}

describe("FEAT-memo-variety · 각도", () => {
  it("AC-1: 모든 각도가 -1.5도 이상 1.5도 이하다", () => {
    for (const id of randomIds(1000)) {
      const deg = memoRotationDeg(id);
      expect(deg).toBeGreaterThanOrEqual(-MEMO_ROTATION_MAX_DEG);
      expect(deg).toBeLessThanOrEqual(MEMO_ROTATION_MAX_DEG);
    }
  });

  it("AC-1: 같은 id는 몇 번을 계산해도 같은 각도다", () => {
    for (const id of ["c1", "abc", "메모-한글", "9f2a"]) {
      expect(memoRotationDeg(id)).toBe(memoRotationDeg(id));
    }
  });

  it("AC-3: 0.8도 메모를 들면 원래 각도에서 1.5도 덜 기운다", () => {
    // pick-84의 해시 각도는 0.799…도 — formatDeg로 0.8이 된다.
    const card = { id: "pick-84", kind: "text" };
    expect(memoBaseTransform(card)).toBe("rotate(0.8deg)");
    expect(memoLiftedTransform(card)).toBe("scale(1.03) rotate(-0.7deg)");
    // 손을 떼면(lift 해제) base transform으로 되돌아간다.
    expect(memoBaseTransform(card)).toBe("rotate(0.8deg)");
  });

  it("wall-marker D7: 마카를 들어도 메모는 기울어진 채다(각도에 손 든 도구가 끼지 않는다)", () => {
    // 이전 펜 모드는 각도를 0으로 세웠다. 이제 transform은 카드만 보고 정해진다.
    const card = { id: "pick-84", kind: "text" };
    expect(memoBaseTransform(card)).toBe("rotate(0.8deg)");
    expect(memoLiftedTransform(card)).toBe("scale(1.03) rotate(-0.7deg)");
    expect(memoBaseTransform.length).toBe(1);
  });

  it("AC-5: 비메모는 들지 않으면 무변화, 들면 기존과 같은 값이다", () => {
    // 파일함(board)은 FEAT-filebox-manila부터 기울어진다 — 기울지 않는 비메모는 image 등.
    const image = { id: "i1", kind: "image" };
    expect(memoBaseTransform(image)).toBeUndefined();
    expect(memoLiftedTransform(image)).toBe("scale(1.03) rotate(-1.5deg)");
  });

  it("FEAT-frame-feel AC-1: 메모판은 들지 않든 들든 transform이 없다(무거운 들기)", () => {
    const frame = { id: "f1", kind: "frame" };
    expect(memoBaseTransform(frame)).toBeUndefined();
    expect(memoLiftedTransform(frame)).toBeUndefined();
  });

  it("finder-folders N9: 옛 파일함(board) 종류는 기울지 않는다", () => {
    expect(cardRotationDeg("b1", "board")).toBe(0);
    expect(memoBaseTransform({ id: "b1", kind: "board" })).toBeUndefined();
  });

  it("formatDeg: 소수 둘째 자리로 반올림하고 꼬리 0을 뗀다", () => {
    expect(formatDeg(0.7999999999999999)).toBe("0.8");
    expect(formatDeg(-0.7000000000000001)).toBe("-0.7");
    expect(formatDeg(1.5)).toBe("1.5");
    expect(formatDeg(-0)).toBe("0");
  });
});

describe("메모 색조", () => {
  it("색을 고르지 않았거나 모르는 값이면 기본 노랑 하나다", () => {
    expect(memoTint()).toBe(MEMO_DEFAULT_TINT);
    expect(memoTint("없는 색")).toBe(MEMO_DEFAULT_TINT);
  });

  it("고른 색은 이름에 맞는 색으로 나온다", () => {
    for (const [name, hex] of Object.entries(MEMO_COLORS)) {
      expect(memoTint(name)).toBe(hex);
    }
  });
});
