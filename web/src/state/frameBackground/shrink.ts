/** 판 배경으로 넣을 큰 그림을 줄인다. 워커에서 부른다. */
import { previewSource } from "@/state/photoPreview/format";

export const BACKGROUND_LONG_SIDE = 4096;
/** 배경은 일정표처럼 작은 글씨가 많아 글자 둘레가 덜 뭉개지게 저장한다. */
const JPEG_QUALITY = 0.95;

export interface ShrunkBackground {
  blob: Blob;
  /** 줄이기 전에 화면에 보이던 크기(회전 정보 반영). */
  naturalW: number;
  naturalH: number;
}

/** 원본을 그대로 써야 하면 null이다. */
export async function shrinkBackground(original: Blob): Promise<ShrunkBackground | null> {
  const source = await previewSource(original);
  if (!source) return null;
  const resized = await resize(original);
  if (!resized) return null;
  const { bitmap, naturalW, naturalH } = resized;
  let ctx: OffscreenCanvasRenderingContext2D | null;
  try {
    // 아이폰 사진은 P3라 sRGB로 그리면 색이 죽는다.
    ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { colorSpace: "display-p3" });
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  const transparent = source !== "jpeg" && hasAlpha(ctx);
  const blob = await ctx.canvas.convertToBlob(
    transparent ? { type: "image/png" } : { type: "image/jpeg", quality: JPEG_QUALITY },
  );
  return { blob, naturalW, naturalH };
}

interface Resized {
  bitmap: ImageBitmap;
  naturalW: number;
  naturalH: number;
}

/**
 * 캔버스로 줄이지 않는다. WebKit은 캔버스에서 한 번에 크게 줄이면 얇은 글씨의 획을 빼먹을 때가 있다.
 * PNG는 크기를 미리 알 수 있어 바로 줄여 받는다. 큰 원본을 한 장 더 들지 않는다.
 */
async function resize(original: Blob): Promise<Resized | null> {
  const known = await pngSize(original);
  if (known) {
    const target = targetSize(known.w, known.h);
    if (!target) return null;
    // 폭만 준다. 높이까지 주면 회전 정보가 있는 PNG가 찌그러지고도 티가 안 난다.
    const bitmap = await createImageBitmap(original, {
      imageOrientation: "from-image",
      resizeQuality: "high",
      resizeWidth: target.width,
    });
    if (Math.abs(bitmap.height - target.height) <= 1) return { bitmap, naturalW: known.w, naturalH: known.h };
    bitmap.close();
  }

  const full = await createImageBitmap(original, { imageOrientation: "from-image" });
  try {
    const target = targetSize(full.width, full.height);
    if (!target) return null;
    const bitmap = await createImageBitmap(full, {
      resizeQuality: "high",
      resizeWidth: target.width,
      resizeHeight: target.height,
    });
    return { bitmap, naturalW: full.width, naturalH: full.height };
  } finally {
    full.close();
  }
}

/** 줄일 크기. 줄이지 않아도 되면 null이다. */
function targetSize(w: number, h: number): { width: number; height: number } | null {
  const longSide = Math.max(w, h);
  if (longSide <= BACKGROUND_LONG_SIDE) return null;
  const ratio = BACKGROUND_LONG_SIDE / longSide;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

/** PNG에 적힌 폭과 높이(회전 정보 반영 전). 그림을 풀지 않고 맨 앞 조각(IHDR)에서 읽는다. */
async function pngSize(blob: Blob): Promise<{ w: number; h: number } | null> {
  const head = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (head.byteLength < 24 || head.getUint32(0) !== 0x89504e47) return null;
  return { w: head.getUint32(16), h: head.getUint32(20) };
}

/** 한 번에 읽을 픽셀 줄 수. 그림 전체(약 50MB)를 복사하지 않는다. */
const ALPHA_ROWS = 64;

function hasAlpha(ctx: OffscreenCanvasRenderingContext2D): boolean {
  const { width, height } = ctx.canvas;
  for (let y = 0; y < height; y += ALPHA_ROWS) {
    const { data } = ctx.getImageData(0, y, width, Math.min(ALPHA_ROWS, height - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  }
  return false;
}
