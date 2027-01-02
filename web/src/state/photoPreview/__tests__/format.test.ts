import { describe, expect, it } from "vitest";
import { needsOriginal, pngSize, previewDimensions, previewSource, PREVIEW_LONG_SIDE, PREVIEW_SIZES, wholePreview } from "../format";

const bytes = (...parts: (string | number[])[]) =>
  new Blob(parts.map((p) => (typeof p === "string" ? p : new Uint8Array(p))) as BlobPart[]);
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const chunk = (type: string, size: number) => [0, 0, 0, size, ...[...type].map((c) => c.charCodeAt(0)), ...Array(size + 4).fill(0)];

describe("previewSource — 줄여도 되는 형식만 고른다", () => {
  it("JPEG와 멈춘 PNG·WebP는 줄인다", async () => {
    expect(await previewSource(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(await previewSource(bytes(PNG_SIG, chunk("IHDR", 13), chunk("iCCP", 90), chunk("IDAT", 9)))).toBe("png");
    expect(await previewSource(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [1, 2, 3, 4, 5]))).toBe("webp");
  });
  it("GIF·SVG·모르는 형식은 원본을 쓴다", async () => {
    expect(await previewSource(bytes("GIF89a", [1, 2, 3]))).toBeNull();
    expect(await previewSource(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(await previewSource(bytes([]))).toBeNull();
  });
  it("움직이는 PNG·WebP는 원본을 쓴다", async () => {
    expect(await previewSource(bytes(PNG_SIG, chunk("IHDR", 13), chunk("iCCP", 90), chunk("acTL", 8), chunk("IDAT", 9)))).toBeNull();
    expect(await previewSource(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0x02, 0, 0, 0]))).toBeNull();
    expect(await previewSource(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0x10, 0, 0, 0]))).toBe("webp");
  });
});

describe("pngSize — 그림을 풀지 않고 크기를 읽는다", () => {
  it("IHDR의 폭과 높이를 돌려준다", async () => {
    const ihdr = [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x20, 0, 0, 0, 0x16, 0x18, 8, 6, 0, 0, 0];
    expect(await pngSize(bytes(PNG_SIG, ihdr))).toEqual({ w: 8192, h: 5656 });
  });
  it("PNG가 아니거나 잘렸으면 모른다고 한다", async () => {
    expect(await pngSize(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
    expect(await pngSize(bytes(PNG_SIG, [0, 0, 0, 13]))).toBeNull();
  });
});

describe("wholePreview — 덜 쓰인 파일을 거른다", () => {
  const tail = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
  it("끝까지 있는 JPEG·PNG만 쓴다", () => {
    expect(wholePreview(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 0xff, 0xd9]))).toBe("image/jpeg");
    expect(wholePreview(new Uint8Array([...PNG_SIG, 1, ...tail]))).toBe("image/png");
  });
  it("잘리거나 엉뚱한 바이트는 버린다", () => {
    expect(wholePreview(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]))).toBeNull();
    expect(wholePreview(new Uint8Array([...PNG_SIG, 1, 2, 3]))).toBeNull();
    expect(wholePreview(new Uint8Array())).toBeNull();
  });
});

describe("needsOriginal — 화면 픽셀이 미리보기보다 많아지면 원본", () => {
  const card = { width: 240, height: 180, natural: { w: 640, h: 480 }, dpr: 2 };
  it("전체 보기와 100%에서는 미리보기로 충분하다", () => {
    expect(needsOriginal({ ...card, scale: 0.3 })).toBe(false);
    expect(needsOriginal({ ...card, scale: 1 })).toBe(false);
  });
  it("확대하면 원본이 필요하다", () => {
    expect(needsOriginal({ ...card, scale: 1.5 })).toBe(true);
  });
  it("크게 늘린 카드와 긴 파노라마는 모자란 변을 따른다", () => {
    expect(needsOriginal({ ...card, width: 800, height: 600, scale: 1 })).toBe(true);
    expect(needsOriginal({ ...card, natural: { w: PREVIEW_LONG_SIDE, h: 60 }, scale: 0.3 })).toBe(true);
  });
});

describe("previewDimensions — 크기마다 줄일 치수", () => {
  it("배경은 긴 변 2304, 확대하면 4096까지만 쓴다", () => {
    expect(previewDimensions("background", 8000, 6000)).toEqual({ width: 2304, height: 1728 });
    expect(previewDimensions("backgroundZoomed", 8000, 6000)).toEqual({ width: 4096, height: 3072 });
    expect(previewDimensions("backgroundZoomed", 6000, 8000)).toEqual({ width: 3072, height: 4096 });
    expect(previewDimensions("photo", 4032, 3024)).toEqual({ width: 640, height: 480 });
  });
  it("판을 아이패드 화면에 꽉 채워도 배경 밑그림으로 충분하다", () => {
    const natural = { w: PREVIEW_SIZES.background.side, h: 1591 };
    expect(needsOriginal({ width: 3440, height: 2375, natural, dpr: 2, scale: 1180 / 3440 })).toBe(false);
    expect(needsOriginal({ width: 3440, height: 2375, natural, dpr: 2, scale: 1 })).toBe(true);
  });
  it("줄여서 얻는 것이 적으면 원본을 쓴다", () => {
    expect(previewDimensions("background", 2560, 1440)).toBeNull();
    expect(previewDimensions("background", 2561, 1440)).not.toBeNull();
    expect(previewDimensions("backgroundZoomed", 4096, 3072)).toBeNull();
    expect(previewDimensions("backgroundZoomed", 4097, 3072)).not.toBeNull();
    expect(previewDimensions("photo", 960, 700)).toBeNull();
  });
  it("아주 가는 그림도 한 픽셀은 남긴다", () => {
    expect(previewDimensions("background", 20000, 2)).toEqual({ width: 2304, height: 1 });
  });
});
