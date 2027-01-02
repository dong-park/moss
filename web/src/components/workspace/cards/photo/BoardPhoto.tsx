"use client";

import { useEffect, useRef, useState } from "react";
import { dropBrokenPreview, requestPicture, requestPreview } from "@/state/photoPreview";
import { needsOriginal, PREVIEW_SIZES } from "@/state/photoPreview/format";
import { useWorkspace } from "@/state/workspace";

/** 확대·축소가 이만큼 멈춰 있으면 선명한 그림으로 바꾸거나 되돌린다. */
const ZOOM_SETTLE_MS = 150;

/** 사진은 자리에 맞춰 자르고 확대하면 원본을 얹는다. 배경은 늘려 채우고 원본 대신 4096px 그림을 얹는다. */
const LAYER = {
  photo: "absolute inset-0 h-full w-full select-none object-cover",
  background: "pointer-events-none absolute inset-0 h-full w-full select-none object-fill",
};

/**
 * 판에 그리는 사진과 판 배경. 미리보기를 깔고, 흐려 보일 만큼 확대하면 그 위에 선명한 그림을 얹는다.
 * 밑그림을 바꾸지 않아 전환할 때 깜빡이지 않는다. 미리보기를 못 쓰면 원본만 그린다.
 * 사진 하나에 하나씩 쓴다 — 주소가 바뀌면 `key`로 새로 만든다.
 */
export function BoardPhoto({
  use = "photo",
  url,
  storedRef,
  width,
  height,
  alt,
  onBroken,
}: {
  use?: "photo" | "background";
  /** 원본 주소. */
  url: string;
  /** 원본이 저장된 이름. 없으면 원본만 그린다. */
  storedRef: string | undefined;
  /** 그리는 자리의 크기(판 좌표). */
  width: number;
  height: number;
  alt: string;
  /** 원본도 그리지 못했다. */
  onBroken?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /** undefined는 찾거나 만드는 중, null은 미리보기를 쓰지 않는다는 뜻이다. */
  const [preview, setPreview] = useState<{ url: string; alpha: boolean } | null | undefined>(storedRef ? undefined : null);
  const [natural, setNatural] = useState<{ w: number; h: number }>({ w: PREVIEW_SIZES[use].side, h: PREVIEW_SIZES[use].side });
  const [zoomedIn, setZoomedIn] = useState(false);
  /** 배경 위에 얹을 그림의 주소. 사진은 늘 원본을 얹어 쓰지 않는다. */
  const [zoomedUrl, setZoomedUrl] = useState<string | null>(null);
  const [sharpPainted, setSharpPainted] = useState(false);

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
    const options = { signal: gone.signal, isVisible };
    const request = use === "photo" ? requestPreview(storedRef, options) : requestPicture(storedRef, use, options);
    void request.then((picture) => {
      if (gone.signal.aborted) return;
      const blob = picture === "original" ? null : picture;
      made = blob && URL.createObjectURL(blob);
      setPreview(blob && made ? { url: made, alpha: blob.type === "image/png" } : null);
    });
    return () => {
      gone.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [storedRef, use]);

  const looking = preview === undefined;
  useEffect(() => {
    if (wanted === zoomedIn) return;
    // 사진은 미리보기가 올 때까지 원본을 걷지 않는다. 배경은 그동안 얹은 그림이 없고, 되돌려야 4096px을 헛되이 만들지 않는다.
    if (!wanted && looking && use === "photo") return;
    const timer = setTimeout(() => {
      setZoomedIn(wanted);
      setSharpPainted(false);
    }, ZOOM_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [wanted, zoomedIn, looking, use]);

  // 밑그림이 온 다음에 구한다 — 큰 원본을 두 번 겹쳐 풀지 않고, 밑그림이 없으면 원본만 그린다.
  const wantsZoomedPicture = use === "background" && zoomedIn && !!preview;
  useEffect(() => {
    if (!storedRef || !wantsZoomedPicture) return;
    const gone = new AbortController();
    let made: string | null = null;
    void requestPicture(storedRef, "backgroundZoomed", { signal: gone.signal, isVisible: () => true }).then((picture) => {
      if (gone.signal.aborted || !picture) return; // 못 만들면 큰 원본을 펼치지 않고 밑그림을 둔다.
      if (picture !== "original") made = URL.createObjectURL(picture);
      setZoomedUrl(made ?? url);
    });
    return () => {
      gone.abort();
      setZoomedUrl(null);
      if (made) URL.revokeObjectURL(made);
    };
  }, [storedRef, url, wantsZoomedPicture]);

  const sharpUrl = preview === null ? url : use === "background" ? (wantsZoomedPicture ? zoomedUrl : null) : zoomedIn ? url : null;
  return (
    <div ref={boxRef} className="relative h-full w-full">
      {preview && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="preview"
          src={preview.url}
          alt={alt}
          draggable={false}
          className={LAYER[use]}
          // 투명한 사진은 두 장이 겹치면 진해진다. 불투명하면 그대로 깔아 둔다.
          style={{ visibility: preview.alpha && sharpUrl && sharpPainted ? "hidden" : undefined }}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
            if (w && h) setNatural({ w, h });
          }}
          onError={() => {
            setPreview(null);
            if (!storedRef) return;
            void (use === "photo" ? dropBrokenPreview(storedRef) : dropBrokenPreview(storedRef, use));
          }}
        />
      )}
      {sharpUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="sharp"
          src={sharpUrl}
          alt={preview ? "" : alt}
          draggable={false}
          className={LAYER[use]}
          onLoad={(e) => {
            if (!preview?.alpha) return;
            void e.currentTarget.decode().then(() => setSharpPainted(true), () => {});
          }}
          onError={() => {
            if (sharpUrl === url) return onBroken?.();
            setZoomedUrl(null);
            setSharpPainted(false);
            if (storedRef) void dropBrokenPreview(storedRef, "backgroundZoomed");
          }}
        />
      )}
    </div>
  );
}
