/** 사진 한 장을 줄인다. 큰 사진을 푸는 동안 판이 멈추지 않게 워커에서 돈다. */
import { PREVIEW_LONG_SIDE, previewSource, SMALL_ORIGINAL_SIDE } from "./format";

const scope = self as unknown as { onmessage: (e: MessageEvent<Blob>) => void; postMessage(reply: unknown): void };

scope.onmessage = (e) => {
  makePreview(e.data).then(
    (result) => scope.postMessage({ result }),
    (err) => scope.postMessage({ error: String(err) }),
  );
};

async function makePreview(original: Blob): Promise<Blob | "original"> {
  const source = await previewSource(original);
  if (!source) return "original";
  const bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  try {
    const longSide = Math.max(bitmap.width, bitmap.height);
    if (longSide <= SMALL_ORIGINAL_SIDE) return "original";
    const ratio = PREVIEW_LONG_SIDE / longSide;
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = new OffscreenCanvas(width, height);
    // 아이폰 사진은 P3라 sRGB로 줄이면 색이 죽는다.
    const ctx = canvas.getContext("2d", { colorSpace: "display-p3" });
    if (!ctx) throw new Error("no 2d context");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    const alpha = source !== "jpeg" && hasAlpha(ctx.getImageData(0, 0, width, height).data);
    return await canvas.convertToBlob(alpha ? { type: "image/png" } : { type: "image/jpeg", quality: 0.85 });
  } finally {
    bitmap.close();
  }
}

function hasAlpha(pixels: Uint8ClampedArray): boolean {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return true;
  return false;
}
