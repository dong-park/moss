"use client";

import { useEffect } from "react";
import { MEMO_COLORS, memoTint } from "../../memoVariety";

/* 색을 미리 입힌 종이 그림. 같은 색 메모는 그림 한 장을 같이 쓴다.
 * 카드마다 종이 그림에 mask와 multiply를 걸면 WebKit이 장마다 따로 그려 판을 열 때 멈춘다.
 * 색(memoVariety.ts)이나 text.png를 바꾸면 `bun scripts/build-memo-paper.mjs`로 다시 만든다. */

/** 파일 이름에 색 값을 넣는다. 색이 바뀌면 주소도 바뀌어 옛 캐시가 남지 않는다. */
export function memoPaperUrl(color?: string): string {
  return `/cards/v2/text-${memoTint(color).slice(1)}.webp`;
}

/** 모든 색의 종이와, 독에서 끌 때 쓰는 흰 종이. */
export const MEMO_PAPER_URLS = [
  ...new Set([memoPaperUrl(), ...Object.keys(MEMO_COLORS).map(memoPaperUrl)]),
  "/cards/v2/text.png",
];

function loadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.fetchPriority = "low";
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(url));
    img.src = url;
  });
}

/**
 * 안 쓴 색도 한 번 받아 둔다. 서비스 워커가 저장하므로 오프라인에서 색을 바꿔도 종이가 보인다.
 * 이미 저장된 그림은 다시 받지 않는다.
 */
export async function cacheMemoPapers(): Promise<void> {
  if (!("serviceWorker" in navigator) || typeof caches === "undefined") return;
  await navigator.serviceWorker.ready;
  try {
    for (const url of MEMO_PAPER_URLS) if (!(await caches.match(url))) await loadImage(url);
  } catch {
    // 오프라인이면 다음에 열 때 받는다.
  }
}

/** 로그인한 작업 화면에서, 판을 다 연 뒤에 안 쓴 색의 종이를 받는다. */
export function MemoPaperCache() {
  useEffect(() => {
    const timer = setTimeout(() => void cacheMemoPapers(), 5000);
    return () => clearTimeout(timer);
  }, []);
  return null;
}
