#!/usr/bin/env bun
/**
 * 메모 색마다 색을 미리 입힌 종이 그림을 만든다 — public/cards/v2/text-<색>.webp
 *
 * 메모 색(memoVariety.ts)이나 text.png를 바꾼 뒤 web/에서 돌린다: bun scripts/build-memo-paper.mjs
 * 브라우저가 "종이 위에 같은 종이로 오린 색을 multiply"로 그리던 결과와 같은 값을 쓴다.
 * 안 쓰게 된 색의 파일은 지운다.
 */
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { MEMO_COLORS, MEMO_DEFAULT_TINT } from "../src/components/workspace/memoVariety.ts";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../public/cards/v2");

/** W3C 합성 식: 배경(종이, 불투명도 a) 위에 불투명도 a인 색을 multiply로 얹는다. */
function tintPaper(paper, hex) {
  const tint = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const out = Buffer.alloc(paper.length);
  for (let i = 0; i < paper.length; i += 4) {
    const a = paper[i + 3] / 255;
    if (a === 0) continue;
    const alpha = a * (2 - a);
    for (let c = 0; c < 3; c++) {
      const p = paper[i + c];
      const mixed = a * ((1 - a) * tint[c] + (a * p * tint[c]) / 255) + (1 - a) * a * p;
      out[i + c] = Math.round(mixed / alpha);
    }
    out[i + 3] = Math.round(alpha * 255);
  }
  return out;
}

const { data, info } = await sharp(path.join(DIR, "text.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const made = new Set();
for (const hex of [MEMO_DEFAULT_TINT, ...Object.values(MEMO_COLORS)]) {
  const name = `text-${hex.slice(1)}.webp`;
  const { size } = await sharp(tintPaper(data, hex), { raw: info })
    .webp({ lossless: true, effort: 6, exact: true })
    .toFile(path.join(DIR, name));
  made.add(name);
  console.log(name, size);
}
for (const f of readdirSync(DIR)) if (/^text-[0-9a-f]{6}\.webp$/.test(f) && !made.has(f)) rmSync(path.join(DIR, f));
