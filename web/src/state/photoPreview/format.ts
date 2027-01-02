/** 미리보기로 줄여도 되는 사진인지, 지금 배율에 미리보기로 충분한지 정하는 순수 함수. */

/** 미리보기의 긴 변(px). 기본 폭 240 사진 카드를 2배 화면에서 130%까지 또렷하게 보인다. */
export const PREVIEW_LONG_SIDE = 640;
/** 긴 변이 이 이하인 원본은 줄여도 얻는 것이 적어 그대로 쓴다. */
export const SMALL_ORIGINAL_SIDE = 960;

/**
 * 미리보기를 쓰는 자리마다 만드는 크기. `side`는 긴 변, 긴 변이 `keep` 이하인 원본은 그대로 쓴다.
 * 배경은 판 전체에 크게 깔려 640px로는 흐리다. 확대해도 4096px(펼치면 약 50MB)을 넘기지 않는다.
 */
export const PREVIEW_SIZES = {
  photo: { side: PREVIEW_LONG_SIDE, keep: SMALL_ORIGINAL_SIDE, quality: 0.85 },
  // 2304px이면 판을 아이패드 화면(긴 변 2360px)에 꽉 채워도 흐리지 않아, 전체 보기에서 큰 그림을 만들지 않는다.
  // 배경은 일정표처럼 작은 글씨가 많아 글자 둘레가 덜 뭉개지게 저장한다.
  background: { side: 2304, keep: 2560, quality: 0.95 },
  backgroundZoomed: { side: 4096, keep: 4096, quality: 0.95 },
} as const;
export type PreviewSize = keyof typeof PREVIEW_SIZES;

/** 줄인 그림의 치수. 원본을 그대로 쓰는 것이 나으면 null이다. */
export function previewDimensions(size: PreviewSize, w: number, h: number): { width: number; height: number } | null {
  const { side, keep } = PREVIEW_SIZES[size];
  const longSide = Math.max(w, h);
  if (longSide <= keep) return null;
  const ratio = side / longSide;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

/** 이만큼까지 늘려 그리는 것은 눈에 띄지 않는다. */
const STRETCH_LIMIT = 1.05;

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_END = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

const startsWith = (bytes: Uint8Array, head: readonly number[]) => head.every((b, i) => bytes[i] === b);
const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
const read = async (blob: Blob, from: number, size: number) =>
  new Uint8Array(await blob.slice(from, from + size).arrayBuffer());

/**
 * 줄여도 지금과 같게 보이는 형식만 돌려준다. 움직이는 그림, SVG, 모르는 형식은 null이다.
 * 파일 이름과 MIME은 틀릴 수 있어 내용으로 정한다.
 */
export async function previewSource(blob: Blob): Promise<"jpeg" | "png" | "webp" | null> {
  const head = await read(blob, 0, 32);
  if (startsWith(head, JPEG)) return "jpeg";
  if (startsWith(head, PNG)) return (await isAnimatedPng(blob)) ? null : "png";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") {
    const animated = ascii(head, 12, 16) === "VP8X" && (head[20] & 0x02) !== 0;
    return animated ? null : "webp";
  }
  return null;
}

/** PNG의 폭과 높이. 그림을 풀지 않고 맨 앞 조각(IHDR)에서 읽는다. */
export async function pngSize(blob: Blob): Promise<{ w: number; h: number } | null> {
  const head = await read(blob, 0, 24);
  if (head.length < 24 || !startsWith(head, PNG)) return null;
  const view = new DataView(head.buffer);
  return { w: view.getUint32(16), h: view.getUint32(20) };
}

/** 움직이는 PNG는 그림 데이터(IDAT) 앞에 acTL 조각이 있다. */
async function isAnimatedPng(blob: Blob): Promise<boolean> {
  let at = PNG.length;
  while (at + 8 <= blob.size) {
    const head = await read(blob, at, 8);
    const type = ascii(head, 4, 8);
    if (type === "acTL") return true;
    if (type === "IDAT") return false;
    at += 12 + new DataView(head.buffer).getUint32(0);
  }
  return false;
}

/** 저장된 미리보기가 끝까지 쓰였으면 그 형식을, 비었거나 잘렸으면 null을 돌려준다. */
export function wholePreview(bytes: Uint8Array): "image/jpeg" | "image/png" | null {
  if (startsWith(bytes, JPEG)) return bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9 ? "image/jpeg" : null;
  if (startsWith(bytes, PNG)) return startsWith(bytes.subarray(-PNG_END.length), PNG_END) ? "image/png" : null;
  return null;
}

/** 자리를 꽉 채워(object-cover·object-fill) 그릴 때 미리보기가 늘어나 흐려지는가. width·height는 판 좌표다. */
export function needsOriginal(view: {
  width: number;
  height: number;
  scale: number;
  dpr: number;
  natural: { w: number; h: number };
}): boolean {
  const cover = Math.max(view.width / view.natural.w, view.height / view.natural.h);
  return cover * view.scale * view.dpr > STRETCH_LIMIT;
}
