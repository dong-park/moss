import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { penGlyph } from "../markerGlyph";

const WEB = join(__dirname, "../../../..");
const PAPER = join(WEB, "public/icons/dock/paper");

describe("독 아이콘 한 벌", () => {
  it.each(["Dock.tsx", "CanvasContextMenu.tsx"])("%s 가 가리키는 그림이 모두 있다", (file) => {
    const src = readFileSync(join(__dirname, "..", file), "utf8");
    const paths = [...src.matchAll(/"(\/icons\/dock\/[^"]+)"/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(5);
    expect(paths.filter((p) => !p.startsWith("/icons/dock/paper/"))).toEqual([]);
    expect(paths.filter((p) => !existsSync(join(WEB, "public", p)))).toEqual([]);
  });

  it("독의 펜과 메뉴의 펜은 같은 모양이다", () => {
    const shapes = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
    const menu = shapes(readFileSync(join(PAPER, "marker.svg"), "utf8"));
    expect(menu).toHaveLength(4);
    expect(shapes(decodeURIComponent(penGlyph("#d0433a")))).toEqual(menu);
  });

  it("그림 파일에 바깥 주소나 스크립트가 없다", () => {
    for (const f of readdirSync(PAPER)) {
      expect(readFileSync(join(PAPER, f), "utf8")).not.toMatch(/<script|<image|foreignObject|href=/);
    }
  });
});
