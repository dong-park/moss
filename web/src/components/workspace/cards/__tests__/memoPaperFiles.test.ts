// @vitest-environment node
import { resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { memoPaperUrl } from "@/components/workspace/cards/_shared/memoPaper";
import { MEMO_COLORS, memoTint } from "@/components/workspace/memoVariety";

/**
 * FEAT-memo-variety AC-2 — 미리 만든 종이가 "종이 위에 색을 multiply로 얹고 같은 종이로 오린" 모양과 같다.
 * 틀리면 web/에서 `bun scripts/build-memo-paper.mjs`를 돌린다.
 */
const raw = (file: string) =>
  sharp(resolve(process.cwd(), "public", file.replace(/^\//, ""))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

describe("색을 입힌 종이 그림", () => {
  for (const color of [undefined, ...Object.keys(MEMO_COLORS)]) {
    it(`${color ?? "기본 노랑"}: 종이 결·귀퉁이·투명한 바깥이 multiply로 얹은 것과 같다`, async () => {
      const paper = await raw("cards/v2/text.png");
      const baked = await raw(memoPaperUrl(color));
      expect([baked.info.width, baked.info.height]).toEqual([paper.info.width, paper.info.height]);
      const hex = memoTint(color);
      const tint = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      let worst = 0;
      for (let i = 0; i < paper.data.length; i += 4) {
        const a = paper.data[i + 3] / 255;
        const outAlpha = baked.data[i + 3] / 255;
        for (let c = 0; c < 3; c++) {
          const p = paper.data[i + c];
          const group = a * (1 - a) * p + a * (1 - a) * tint[c] + (a * a * p * tint[c]) / 255;
          for (const wall of [0, 255]) {
            const want = group + (1 - a) * (1 - a) * wall;
            const got = baked.data[i + c] * outAlpha + (1 - outAlpha) * wall;
            worst = Math.max(worst, Math.abs(want - got));
          }
        }
      }
      expect(worst).toBeLessThanOrEqual(1.01);
    });
  }
});
