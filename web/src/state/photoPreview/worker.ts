/** 사진 한 장을 줄인다. 큰 사진을 푸는 동안 판이 멈추지 않게 워커에서 돈다. */
import { PREVIEW_SIZES, previewDimensions, previewSource, type PreviewSize } from "./format";

const scope = self as unknown as {
  onmessage: (e: MessageEvent<{ original: Blob; size: PreviewSize }>) => void;
  postMessage(reply: unknown): void;
};

scope.onmessage = (e) => {
  makePreview(e.data.original, e.data.size).then(
    (result) => scope.postMessage({ result }),
    (err) => scope.postMessage({ error: String(err) }),
  );
};

async function makePreview(original: Blob, size: PreviewSize): Promise<Blob | "original"> {
  const source = await previewSource(original);
  if (!source) return "original";
  let bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  try {
    const target = previewDimensions(size, bitmap.width, bitmap.height);
    if (!target) return "original";
    const { width, height } = target;
    if (size !== "photo") {
      // WebKit은 캔버스에서 한 번에 크게 줄이면 얇은 글씨의 획을 빼먹을 때가 있다. 배경은 미리 줄여 1:1로 그린다.
      const resized = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
      bitmap.close();
      bitmap = resized;
    }
    const canvas = new OffscreenCanvas(width, height);
    // 아이폰 사진은 P3라 sRGB로 줄이면 색이 죽는다.
    const ctx = canvas.getContext("2d", { colorSpace: "display-p3" });
    if (!ctx) throw new Error("no 2d context");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    const alpha = source !== "jpeg" && hasAlpha(ctx.getImageData(0, 0, width, height).data);
    return await canvas.convertToBlob(alpha ? { type: "image/png" } : { type: "image/jpeg", quality: PREVIEW_SIZES[size].quality });
  } finally {
    bitmap.close();
  }
}

function hasAlpha(pixels: Uint8ClampedArray): boolean {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return true;
  return false;
}
