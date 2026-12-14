"use client";

import { stickerSrc } from "@/state/sticker";
import type { Card } from "@/state/workspace";

/**
 * spec 210 — 스티커 한 장. 종이·테두리 없이 그림만 그린다.
 * 팩에 있는 이모지는 Fluent Emoji SVG, moss 팩은 moss SVG, 그 밖(팩에 없는 이모지·모르는 moss 이름)은 글자로 그린다.
 */
export function StickerCardContent({ card }: { card: Card }) {
  const src = stickerSrc(card.content);
  const size = Math.min(card.width, card.height ?? card.width);
  return (
    <div
      data-sticker={card.content}
      className="pointer-events-none flex h-full w-full select-none items-center justify-center"
      style={{ filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.18))" }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- 정적 SVG, 크기는 카드가 정한다.
        <img src={src} alt={card.content} draggable={false} className="h-full w-full object-contain" />
      ) : (
        <span aria-label={card.content} style={{ fontSize: size * 0.8, lineHeight: 1 }}>
          {card.content.startsWith("moss:") ? "🌿" : card.content}
        </span>
      )}
    </div>
  );
}
