import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STICKER_MAX_SIZE,
  STICKER_MIN_SIZE,
  STICKER_RECENT_MAX,
  loadRecentStickers,
  newStickerTilt,
  normalizeStickerAngle,
  pushRecentSticker,
  rememberSticker,
  stickerResizeFromCorner,
  stickerSize,
  stickerSrc,
  STICKER_GROUPS,
  type StickerCorner,
} from "@/state/sticker";
import { resizeFromHandle } from "@/components/workspace/cardSizing";
import type { Card } from "@/state/workspace";

/* spec 210 — 스티커 크기·기울기·최근 목록. */

const ratioErr = (w: number, h: number, ratio: number) => Math.abs(w / h - ratio) / ratio;

describe("모서리 리사이즈", () => {
  const starts = [
    { x: 0, y: 0, width: 96, height: 96 },
    { x: 10, y: 20, width: 120, height: 80 },
    { x: -40, y: 5, width: 60, height: 150 },
  ];
  const corners: StickerCorner[] = ["nw", "ne", "se", "sw"];
  const drags = [[0, 0], [30, 5], [-17, 44], [400, 400], [-400, -400], [1000, -3], [3, 3], [-90, 12]];

  it("어느 모서리를 어떻게 끌어도 비율이 0.5% 안이고 두 변이 32~480 안이다", () => {
    for (const s of starts) {
      const ratio = s.width / s.height;
      for (const c of corners) {
        for (const [dx, dy] of drags) {
          const r = stickerResizeFromCorner(s, c, dx, dy)!;
          expect(ratioErr(r.width, r.height, ratio)).toBeLessThan(0.005);
          for (const v of [r.width, r.height]) {
            expect(v).toBeGreaterThanOrEqual(STICKER_MIN_SIZE - 1e-9);
            expect(v).toBeLessThanOrEqual(STICKER_MAX_SIZE + 1e-9);
          }
        }
      }
    }
  });

  it("크게 끌면 480에서, 작게 끌면 32에서 멈춘다", () => {
    const s = { x: 0, y: 0, width: 96, height: 96 };
    expect(stickerResizeFromCorner(s, "se", 5000, 5000)!.width).toBe(480);
    expect(stickerResizeFromCorner(s, "se", -5000, -5000)!.width).toBe(32);
    expect(stickerResizeFromCorner(s, "nw", 5000, 5000)!.width).toBe(32);
    expect(stickerResizeFromCorner(s, "nw", -5000, -5000)!.width).toBe(480);
  });

  it("마주 보는 모서리가 제자리에 있다", () => {
    const s = { x: 100, y: 100, width: 96, height: 96 };
    const nw = stickerResizeFromCorner(s, "nw", -20, -20)!;
    expect(nw.x + nw.width).toBeCloseTo(196);
    expect(nw.y + nw.height).toBeCloseTo(196);
    const se = stickerResizeFromCorner(s, "se", 20, 20)!;
    expect(se.x).toBe(100);
    expect(se.y).toBe(100);
    expect(se.width).toBeCloseTo(116);
  });

  it("카드 손잡이 길(resizeFromHandle)도 같은 규칙을 쓴다", () => {
    const card = { id: "s", kind: "sticker", x: 0, y: 0, width: 96, height: 96, content: "😀" } as Card;
    const r = resizeFromHandle(card, 96, "se", 1000, 900);
    expect(r.width).toBe(480);
    expect(r.height).toBe(480);
    const small = resizeFromHandle(card, 96, "ne", -500, 500);
    expect(small.width).toBe(32);
  });

  it("stickerSize는 비율 때문에 범위를 못 맞추면 undefined다", () => {
    expect(stickerSize(100, 100)).toBeUndefined();
    expect(stickerSize(NaN, 1)).toBeUndefined();
  });
});

describe("기울기", () => {
  it("새 스티커는 −8°~8° 사이다", () => {
    expect(newStickerTilt(() => 0)).toBe(-8);
    expect(newStickerTilt(() => 0.999999)).toBeCloseTo(8, 1);
    for (let i = 0; i < 200; i++) {
      const d = newStickerTilt();
      expect(Math.abs(d)).toBeLessThanOrEqual(8);
    }
  });

  it("아무 각도나 (−180, 180]로 접는다", () => {
    expect(normalizeStickerAngle(190)).toBe(-170);
    expect(normalizeStickerAngle(-190)).toBe(170);
    expect(normalizeStickerAngle(540)).toBe(180);
    expect(normalizeStickerAngle(45.123)).toBe(45.12);
  });
});

describe("최근 스티커", () => {
  it("쓴 스티커가 맨 앞에 오고, 같은 것은 한 번만 남는다", () => {
    expect(pushRecentSticker(["😀", "⭐"], "👍")).toEqual(["👍", "😀", "⭐"]);
    expect(pushRecentSticker(["😀", "⭐", "👍"], "👍")).toEqual(["👍", "😀", "⭐"]);
  });

  it("17번째를 쓰면 가장 오래된 것이 빠진다", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const used = Array.from({ length: 17 }, (_, i) => String.fromCodePoint(0x1f600 + i));
    let list: string[] = [];
    for (const e of used) list = rememberSticker(e, storage);
    expect(list).toHaveLength(STICKER_RECENT_MAX);
    expect(list[0]).toBe(used[16]);
    expect(list).not.toContain(used[0]);
    expect(list.at(-1)).toBe(used[1]);
    expect(loadRecentStickers(storage)).toEqual(list);
  });

  it("깨진 저장값은 빈 목록이다", () => {
    expect(loadRecentStickers({ getItem: () => "{nope" })).toEqual([]);
    expect(loadRecentStickers({ getItem: () => JSON.stringify([1, "😀"]) })).toEqual(["😀"]);
  });
});

describe("그림", () => {
  it("팩 이모지는 Fluent SVG, 그 밖은 null(글자로 그린다)", () => {
    expect(stickerSrc("😀")).toBe("/stickers/fluent/1f600.svg");
    expect(stickerSrc("❤️")).toBe("/stickers/fluent/2764.svg");
    expect(stickerSrc("🦖")).toBeNull();
    expect(stickerSrc("moss:leaf")).toBeNull();
  });

  it("팩의 모든 이모지 그림 파일과 MIT 라이선스가 public에 있다", () => {
    const dir = path.join(process.cwd(), "public/stickers/fluent");
    for (const [g, entries] of Object.entries(STICKER_GROUPS)) {
      if (g === "moss") continue; // moss 팩은 sticker.moss.test.ts
      for (const [ch] of entries) expect(fs.existsSync(path.join(process.cwd(), "public", stickerSrc(ch)!))).toBe(true);
    }
    expect(fs.readFileSync(path.join(dir, "LICENSE"), "utf8")).toContain("MIT License");
  });
});
