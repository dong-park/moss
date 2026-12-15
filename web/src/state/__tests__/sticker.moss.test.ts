import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MOSS_STICKERS, STICKER_GROUP_IDS, STICKER_GROUPS, stickerSrc } from "@/state/sticker";

/* spec 230 — moss 전용 스티커 12개(표시 도장 4 · 작은 그림 8). */

const DIR = path.join(process.cwd(), "public/stickers/moss");

describe("moss 스티커 팩", () => {
  it("첫 묶음이 moss이고 도장 4개·그림 8개, 이름은 moss:<영문>이다", () => {
    expect(STICKER_GROUP_IDS[0]).toBe("moss");
    const names = STICKER_GROUPS.moss.map(([c]) => c);
    expect(names).toEqual([
      "moss:star-stamp", "moss:question-stamp", "moss:exclaim-stamp", "moss:check-stamp",
      "moss:heart", "moss:sparkle", "moss:thumbs-up", "moss:cloud",
      "moss:sprout", "moss:coffee", "moss:bulb", "moss:speech",
    ]);
    expect(MOSS_STICKERS).toHaveLength(12);
    for (const n of names) expect(n).toMatch(/^moss:[a-z]+(-[a-z]+)*$/);
  });

  it("moss 스티커 그림은 public/stickers/moss/<이름>.svg, 모르는 이름은 null", () => {
    expect(stickerSrc("moss:star-stamp")).toBe("/stickers/moss/star-stamp.svg");
    expect(stickerSrc("moss:leaf")).toBeNull();
    for (const [c] of STICKER_GROUPS.moss) {
      expect(fs.existsSync(path.join(process.cwd(), "public", stickerSrc(c)!))).toBe(true);
    }
  });

  it("SVG 12개가 모두 8KB 이하이고 외부 주소를 부르지 않는다", () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".svg"));
    expect(files).toHaveLength(12);
    for (const f of files) {
      const svg = fs.readFileSync(path.join(DIR, f), "utf8");
      expect(Buffer.byteLength(svg), f).toBeLessThanOrEqual(8 * 1024);
      // xmlns 이름공간 말고는 주소가 없다. url()은 문서 안(#id)만, href·@import·<image>·<script> 없다.
      const body = svg.replace('xmlns="http://www.w3.org/2000/svg"', "");
      expect(body, f).not.toMatch(/https?:|\/\/|data:/i);
      expect(body, f).not.toMatch(/href|@import|<image|<script|<foreignObject/i);
      for (const m of body.matchAll(/url\(([^)]*)\)/g)) expect(m[1], f).toMatch(/^#/);
    }
  });
});
