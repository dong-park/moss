import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom 은 미디어 질의와 CSS 모듈을 계산하지 않는다 — 원문을 본다.
const css = readFileSync(join(__dirname, "../canvasControls.module.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("상단 캡슐 테두리", () => {
  it("테두리 폭을 revert 하지 않는다(터치에서 UA 기본 3px 검은 테두리가 된다)", () => {
    expect(css).not.toMatch(/border(-[a-z]+)?-width\s*:\s*revert/);
  });
});
