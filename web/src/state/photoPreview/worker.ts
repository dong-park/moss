/** 사진 한 장을 줄인다. 큰 사진을 푸는 동안 판이 멈추지 않게 워커에서 돈다. */
import { PREVIEW_SIZES, pngSize, previewDimensions, previewSource, type PreviewSize } from "./format";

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
  const bitmap = size === "photo" ? await createImageBitmap(original, FROM_IMAGE) : await shrinkBackground(original, size);
  if (!bitmap) return "original";
  let canvas: OffscreenCanvas;
  let ctx: OffscreenCanvasRenderingContext2D | null;
  try {
    const target = size === "photo" ? previewDimensions(size, bitmap.width, bitmap.height) : bitmap;
    if (!target) return "original";
    canvas = new OffscreenCanvas(target.width, target.height);
    // 아이폰 사진은 P3라 sRGB로 줄이면 색이 죽는다.
    ctx = canvas.getContext("2d", { colorSpace: "display-p3" });
    if (!ctx) throw new Error("no 2d context");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  const alpha = source !== "jpeg" && hasAlpha(ctx);
  return canvas.convertToBlob(alpha ? { type: "image/png" } : { type: "image/jpeg", quality: PREVIEW_SIZES[size].quality });
}

const FROM_IMAGE: ImageBitmapOptions = { imageOrientation: "from-image" };

/**
 * 배경을 줄여 받는다. 원본을 쓰는 것이 나으면 null이다.
 * 캔버스로 줄이지 않는 까닭: WebKit은 캔버스에서 한 번에 크게 줄이면 얇은 글씨의 획을 빼먹을 때가 있다.
 */
async function shrinkBackground(original: Blob, size: PreviewSize): Promise<ImageBitmap | null> {
  const resize = (from: Blob | ImageBitmap, options: ImageBitmapOptions) =>
    createImageBitmap(from, { ...FROM_IMAGE, resizeQuality: "high", ...options });

  // PNG는 크기를 미리 알 수 있어 바로 줄여 받는다. 큰 원본과 줄인 그림을 함께 들지 않는다.
  const known = await pngSize(original);
  if (known) {
    const target = previewDimensions(size, known.w, known.h);
    if (!target) return null;
    const small = await resize(original, { resizeWidth: target.width });
    if (Math.max(small.width, small.height) <= PREVIEW_SIZES[size].side) return small;
    small.close(); // 회전 정보로 가로와 세로가 바뀐 드문 PNG. 아래에서 푼 크기로 다시 잰다.
  }

  const full = await createImageBitmap(original, FROM_IMAGE);
  try {
    const target = previewDimensions(size, full.width, full.height);
    return target && (await resize(full, { resizeWidth: target.width, resizeHeight: target.height }));
  } finally {
    full.close();
  }
}

/** 한 번에 읽을 픽셀 줄 수. 4096px 그림도 한 조각이 약 1MB다. */
const ALPHA_ROWS = 64;

/** 투명한 곳이 있는가. 그림 전체를 복사하지 않게 조각으로 나눠 본다. */
function hasAlpha(ctx: OffscreenCanvasRenderingContext2D): boolean {
  const { width, height } = ctx.canvas;
  for (let y = 0; y < height; y += ALPHA_ROWS) {
    const { data } = ctx.getImageData(0, y, width, Math.min(ALPHA_ROWS, height - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  }
  return false;
}
