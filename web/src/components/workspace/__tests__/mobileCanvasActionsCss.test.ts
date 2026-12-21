import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * moss/190: 폰 조작 바(.actions)는 넘치면 가로로 민다.
 * justify-content:center 와 overflow-x:auto 를 함께 쓰면 넘친 왼쪽(첫 단추 「편집」)은
 * 스크롤 시작점 앞으로 나가 밀어도 닿지 않는다. 바는 width:max-content 라 넘치지 않을 때는
 * 왼쪽 정렬이어도 가운데와 같은 모양이다.
 */
const css = readFileSync(join(__dirname, "..", "mobileCanvas.module.css"), "utf8");
const actions = css.match(/\.actions\s*\{([^}]*)\}/)?.[1] ?? "";

describe("폰 조작 바 정렬", () => {
  it("가로로 넘칠 수 있는 바는 가운데 정렬로 왼쪽을 자르지 않는다", () => {
    expect(actions).toMatch(/overflow-x:\s*auto/);
    const justify = actions.match(/justify-content:\s*([^;]+);/)?.[1].trim();
    expect(justify === "flex-start" || justify === "safe center" || justify === "start").toBe(true);
  });
});
