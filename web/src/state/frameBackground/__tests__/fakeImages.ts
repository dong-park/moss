/* 시험 도구 — jsdom에는 그림을 풀고 그리는 기능이 없다. 파일 앞부분은 진짜 형식대로, 크기는 꼬리에 적어 둔다. */
import { vi } from "vitest";

interface Extra { animated?: boolean; rotated?: boolean }
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function file(type: string, head: number[], w = 0, h = 0, { rotated = false }: Extra = {}): File {
  const tail = new TextEncoder().encode(`#${JSON.stringify({ w, h, rotated })}`);
  return new File([new Uint8Array(head), tail], "bg", { type });
}

export function png(w: number, h: number, extra: Extra = {}): File {
  const ihdr = [...u32(13), ...text("IHDR"), ...u32(w), ...u32(h), 8, 6, 0, 0, 0, ...u32(0)];
  const actl = extra.animated ? [...u32(8), ...text("acTL"), ...u32(2), ...u32(0), ...u32(0)] : [];
  return file("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, ...actl, ...u32(0), ...text("IDAT"), ...u32(0)], w, h, extra);
}
export const jpeg = (w: number, h: number, extra?: Extra) => file("image/jpeg", [0xff, 0xd8, 0xff, 0xe0], w, h, extra);
export const webp = (w: number, h: number, extra: Extra = {}) =>
  file("image/webp", [...text("RIFF"), ...u32(0), ...text("WEBPVP8X"), ...u32(0), extra.animated ? 2 : 0, ...new Array<number>(12).fill(0)], w, h, extra);
export const gif = () => file("image/gif", text("GIF89a"));
export const svg = () => file("image/svg+xml", text("<svg/>"));

export interface FakeImages {
  /** 이 줄(줄인 그림 기준)에 투명한 점이 있다. */
  transparentRow: number | null;
  failDecode: boolean;
  failEncode: boolean;
  /** 저장한 그림의 바이트 수. */
  savedBytes: number;
  /** 닫지 않은 그림 수. */
  open: number;
  saved(): { width: number; height: number; quality?: number };
}

export function fakeImages(): FakeImages {
  let last: { width: number; height: number; quality?: number } = { width: 0, height: 0 };
  const images: FakeImages = { transparentRow: null, failDecode: false, failEncode: false, savedBytes: 10, open: 0, saved: () => last };

  const bitmap = (width: number, height: number) => {
    images.open++;
    return { width, height, close: () => void images.open-- };
  };
  vi.stubGlobal("createImageBitmap", vi.fn(async (from: Blob | { width: number; height: number }, o: ImageBitmapOptions = {}) => {
    if (images.failDecode) throw new Error("decode");
    let w, h;
    if (from instanceof Blob) {
      const info = JSON.parse((await from.text()).split("#").pop()!) as { w: number; h: number; rotated: boolean };
      [w, h] = info.rotated ? [info.h, info.w] : [info.w, info.h];
    } else ({ width: w, height: h } = from);
    const width = o.resizeWidth ?? (o.resizeHeight ? Math.ceil((w * o.resizeHeight) / h) : w);
    return bitmap(width, o.resizeHeight ?? Math.ceil((h * width) / w));
  }));
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        canvas: this,
        drawImage() {},
        getImageData: (_x: number, y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4).fill(255);
          const row = images.transparentRow;
          if (row !== null && row >= y && row < y + h) data[(row - y) * w * 4 + 3] = 0;
          return { data };
        },
      };
    }
    async convertToBlob({ type, quality }: { type: string; quality?: number }) {
      if (images.failEncode) throw new Error("encode");
      last = { width: this.width, height: this.height, quality };
      return new Blob([new Uint8Array(images.savedBytes)], { type });
    }
  });
  return images;
}
