"use client";

import { useState } from "react";
import { useT } from "@/i18n/Provider";
import { BoardPhoto } from "../photo/BoardPhoto";
import { usePhotoUrl } from "../photo/usePhotoUrl";

/* ─────────────────────────────────────────────────────────────
 * moss/090 — 메모 앞면 이미지 썸네일.
 *
 * 2026-12-06 사용자 결정: 메모에 이미지를 붙이면 앞면에 바로 보여야 한다.
 * 첫 이미지 하나만 작은 썸네일로 그리고, 나머지 이미지 수는 옆에 「+N」으로 적는다.
 *
 * 크기·자리(일꾼이 정함): 카드 폭의 30% 정사각형, 왼쪽 아래(제목과 같은 9% 여백).
 * 제목은 왼쪽 위부터 내려오고 썸네일이 있으면 두 줄까지만 쓴다 — 둘이 겹치지 않는다.
 * 오른쪽 아래는 개수 배지(MemoFrontBadges) 자리라 왼쪽에 둔다.
 *
 * 그림을 못 읽으면(첨부 없음·올리는 중·디코드 실패) 깨진 그림 대신 같은 크기의
 * 자리 표시를 그린다. 누르면 메모 창이 열린다 — TextCardContent의 onFrontClick이
 * [data-memo-thumb]를 잡는다.
 * ───────────────────────────────────────────────────────────── */

/** 썸네일 한 변 ÷ 카드 폭. 아래 줄 폭 82% × 칸 폭 36.6%다. */
const THUMB_RATIO = 0.3;

export function MemoFrontThumb({ refs, cardWidth }: { refs: readonly string[]; cardWidth: number }) {
  const t = useT();
  const first = refs[0];
  const res = usePhotoUrl(first);
  // 디코드 실패한 주소. 주소가 바뀌면(파일이 뒤늦게 동기화) 다시 그려 본다.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  if (!first) return null;
  const more = refs.length - 1;
  const url = res.state === "ready" && res.url && res.url !== brokenUrl ? res.url : null;

  return (
    <div
      className="pointer-events-none absolute z-10 flex items-end gap-1.5"
      style={{ left: "var(--memo-pad-x, 9%)", bottom: "var(--memo-pad, 9%)", width: "82%", containerType: "inline-size" }}
      data-memo-thumb-row
    >
      <div
        data-memo-thumb
        role="img"
        aria-label={t("workspace.memoFront.thumb.image")}
        className="pointer-events-auto relative shrink-0 cursor-pointer overflow-hidden rounded-[4px] border border-black/10 bg-white/70 shadow-card"
        style={{ width: "36.6%", aspectRatio: "1 / 1" }}
      >
        {url && res.state === "ready" ? (
          <BoardPhoto
            key={url}
            url={url}
            storedRef={res.storedRef}
            width={cardWidth * THUMB_RATIO}
            height={cardWidth * THUMB_RATIO}
            alt=""
            onBroken={() => setBrokenUrl(url)}
          />
        ) : (
          <div
            data-memo-thumb-fallback={res.state === "loading" ? "loading" : "unreadable"}
            title={res.state === "loading" ? undefined : t("workspace.memoFront.thumb.unreadable")}
            className="flex h-full w-full items-center justify-center text-text-faint"
            style={{ fontSize: "clamp(12px, 10cqw, 40px)" }}
          >
            <span aria-hidden="true">🖼</span>
          </div>
        )}
      </div>
      {more > 0 && (
        <span
          data-memo-thumb-more
          aria-label={t("workspace.memoFront.thumb.more", { count: more })}
          className="rounded-full bg-bg/90 px-1.5 py-0.5 text-text-soft shadow-card"
          style={{ fontSize: "clamp(11px, 7cqw, 28px)", lineHeight: 1.1 }}
        >
          +{more}
        </span>
      )}
    </div>
  );
}
