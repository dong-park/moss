/* 메모 앞면 제목 글자 크기 정책(2026-12-17 사용자 결정):
 * 카드 폭 기준 최대 크기에서 시작해, 글이 메모 안에 다 들어갈 때까지 줄인다. */

export const TITLE_LINE_HEIGHT = 1.15;
export const TITLE_MIN_PX = 12;

/** CSS `clamp(18px, 22cqw, 140px)`와 같은 최대 크기. */
export function maxTitlePx(availWidth: number): number {
  return Math.min(140, Math.max(18, availWidth * 0.22));
}

/**
 * 글이 들어가는 가장 큰 글자 크기(px)를 찾는다. 최대 크기로 들어가면 null.
 * heightAt(px)는 그 크기로 감쌌을 때 글 높이를 돌려준다.
 */
export function fitTitlePx(
  heightAt: (px: number) => number,
  availWidth: number,
  availHeight: number,
  maxLines: number,
): number | null {
  const fits = (px: number) =>
    heightAt(px) <= Math.min(availHeight, maxLines * TITLE_LINE_HEIGHT * px) + 1;
  const max = Math.floor(maxTitlePx(availWidth));
  if (fits(max)) return null;
  let lo = TITLE_MIN_PX;
  let hi = max - 1;
  let best = TITLE_MIN_PX;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}
