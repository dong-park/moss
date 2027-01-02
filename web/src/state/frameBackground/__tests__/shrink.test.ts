import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shrinkBackground } from "../shrink";
import { fakeImages, gif, jpeg, png, svg, webp, type FakeImages } from "./fakeImages";

let images: FakeImages;
beforeEach(() => void (images = fakeImages()));
afterEach(() => vi.unstubAllGlobals());

describe("shrinkBackground — 줄일 크기", () => {
  it("긴 변이 4096px이면 그대로, 4097px이면 줄인다", async () => {
    for (const make of [png, jpeg, webp]) {
      expect(await shrinkBackground(make(4096, 3000))).toBeNull();
      expect(await shrinkBackground(make(3000, 4096))).toBeNull();
      expect(await shrinkBackground(make(4097, 3000))).not.toBeNull();
      expect(await shrinkBackground(make(3000, 4097))).not.toBeNull();
    }
  });

  it("비율을 지켜 긴 변을 4096px로 맞추고 원본 크기를 함께 준다", async () => {
    expect(await shrinkBackground(png(8192, 5656))).toMatchObject({ naturalW: 8192, naturalH: 5656 });
    expect(images.saved()).toMatchObject({ width: 4096, height: 2828 });
    await shrinkBackground(jpeg(5656, 8192));
    expect(images.saved()).toMatchObject({ width: 2828, height: 4096 });
    await shrinkBackground(png(20000, 2));
    expect(images.saved()).toMatchObject({ width: 4096, height: 1 });
  });

  it("4096px 이하인 PNG는 풀어 보지도 않는다", async () => {
    await shrinkBackground(png(4096, 4096));
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
});

describe("shrinkBackground — 형식", () => {
  it("불투명하면 고품질 JPEG, 투명한 곳이 있으면 PNG로 만든다", async () => {
    expect((await shrinkBackground(png(8000, 4000)))!.blob.type).toBe("image/jpeg");
    expect(images.saved().quality).toBeGreaterThanOrEqual(0.9);
    images.transparentRow = 1999; // 맨 아랫줄만 투명해도 찾는다
    expect((await shrinkBackground(png(8192, 4000)))!.blob.type).toBe("image/png");
    expect((await shrinkBackground(webp(8192, 4000)))!.blob.type).toBe("image/png");
  });

  it("움직이는 GIF·PNG·WebP와 SVG는 원본을 쓴다", async () => {
    for (const file of [gif(), svg(), png(8192, 5656, { animated: true }), webp(8192, 5656, { animated: true })]) {
      expect(await shrinkBackground(file)).toBeNull();
    }
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
});

describe("shrinkBackground — 회전 정보(EXIF)", () => {
  it("돌려서 보이는 사진은 돌린 모양대로 줄인다", async () => {
    for (const make of [jpeg, png, webp]) {
      expect(await shrinkBackground(make(8192, 5656, { rotated: true }))).toMatchObject({ naturalW: 5656, naturalH: 8192 });
      expect(images.saved()).toMatchObject({ width: 2828, height: 4096 });
      expect(await shrinkBackground(make(5656, 8192, { rotated: true }))).toMatchObject({ naturalW: 8192, naturalH: 5656 });
      expect(images.saved()).toMatchObject({ width: 4096, height: 2828 });
    }
  });
});

it("푼 그림은 성공해도 실패해도 모두 닫는다", async () => {
  await shrinkBackground(jpeg(8192, 5656));
  await shrinkBackground(png(5656, 8192, { rotated: true }));
  images.failEncode = true;
  await expect(shrinkBackground(png(8192, 5656))).rejects.toThrow();
  expect(images.open).toBe(0);
});
