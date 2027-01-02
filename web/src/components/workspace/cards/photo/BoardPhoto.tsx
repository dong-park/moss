"use client";

import { useEffect, useRef, useState } from "react";
import { dropBrokenPreview, requestPreview } from "@/state/photoPreview";
import { needsOriginal, PREVIEW_LONG_SIDE } from "@/state/photoPreview/format";
import { useWorkspace } from "@/state/workspace";

/** 확대·축소가 이만큼 멈춰 있으면 원본으로 바꾸거나 되돌린다. */
const ZOOM_SETTLE_MS = 150;
const LAYER = "absolute inset-0 h-full w-full select-none object-cover";

/**
 * 판에 그리는 사진. 미리보기를 깔고, 흐려 보일 만큼 확대하면 그 위에 원본을 얹는다.
 * 밑그림을 바꾸지 않아 전환할 때 깜빡이지 않는다. 미리보기를 못 쓰면 원본만 그린다.
 * 사진 하나에 하나씩 쓴다 — 주소가 바뀌면 `key`로 새로 만든다.
 */
export function BoardPhoto({
  url,
  storedRef,
  width,
  height,
  alt,
  onNatural,
  onBroken,
}: {
  /** 원본 주소. */
  url: string;
  /** 원본이 저장된 이름. 없으면 원본만 그린다. */
  storedRef: string | undefined;
  /** 그리는 자리의 크기(판 좌표). */
  width: number;
  height: number;
  alt: string;
  /** 그린 그림(미리보기나 원본)의 실제 크기를 알았다. */
  onNatural?: (w: number, h: number) => void;
  /** 원본도 그리지 못했다. */
  onBroken?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /** undefined는 찾거나 만드는 중, null은 미리보기를 쓰지 않는다는 뜻이다. */
  const [preview, setPreview] = useState<{ url: string; alpha: boolean } | null | undefined>(storedRef ? undefined : null);
  const [natural, setNatural] = useState({ w: PREVIEW_LONG_SIDE, h: PREVIEW_LONG_SIDE });
  const [zoomedIn, setZoomedIn] = useState(false);
  const [originalPainted, setOriginalPainted] = useState(false);

  const wanted = useWorkspace((s) =>
    needsOriginal({ width, height, natural, scale: s.viewport.scale, dpr: window.devicePixelRatio || 1 }),
  );

  useEffect(() => {
    if (!storedRef) return;
    const gone = new AbortController();
    let made: string | null = null;
    const isVisible = () => {
      const r = boxRef.current?.getBoundingClientRect();
      return !!r && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
    };
    void requestPreview(storedRef, { signal: gone.signal, isVisible }).then((blob) => {
      if (gone.signal.aborted) return;
      made = blob && URL.createObjectURL(blob);
      setPreview(blob && made ? { url: made, alpha: blob.type === "image/png" } : null);
    });
    return () => {
      gone.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [storedRef]);

  const looking = preview === undefined;
  useEffect(() => {
    if (wanted === zoomedIn) return;
    if (!wanted && looking) return; // 미리보기가 올 때까지 원본을 걷지 않는다.
    const timer = setTimeout(() => {
      setZoomedIn(wanted);
      setOriginalPainted(false);
    }, ZOOM_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [wanted, zoomedIn, looking]);

  const showOriginal = zoomedIn || preview === null;
  return (
    <div ref={boxRef} className="relative h-full w-full">
      {preview && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="preview"
          src={preview.url}
          alt={alt}
          draggable={false}
          className={LAYER}
          // 투명한 사진은 두 장이 겹치면 진해진다. 불투명하면 그대로 깔아 둔다.
          style={{ visibility: preview.alpha && showOriginal && originalPainted ? "hidden" : undefined }}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
            if (!w || !h) return;
            setNatural({ w, h });
            onNatural?.(w, h);
          }}
          onError={() => {
            setPreview(null);
            if (storedRef) void dropBrokenPreview(storedRef);
          }}
        />
      )}
      {showOriginal && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="original"
          src={url}
          alt={preview ? "" : alt}
          draggable={false}
          className={LAYER}
          onLoad={(e) => {
            if (!preview) onNatural?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
            if (!preview?.alpha) return;
            void e.currentTarget.decode().then(() => setOriginalPainted(true), () => {});
          }}
          onError={onBroken}
        />
      )}
    </div>
  );
}
