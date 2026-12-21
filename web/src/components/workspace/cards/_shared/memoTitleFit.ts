/* 메모 앞면 제목 글자 크기 정책(2026-12-17 사용자 결정):
 * 카드 폭 기준 최대 크기에서 시작해, 글이 메모 안에 다 들어갈 때까지 줄인다. */

export const TITLE_LINE_HEIGHT = 1.15;
export const TITLE_MIN_PX = 12;

/**
 * moss/250: 앞면 제목 크기 단계의 배율. M(1)이 지금 크기이고, 모든 단계가 카드 폭을 따라 커진다.
 * 배율은 최대 크기 식(clamp)의 세 값에 모두 곱한다.
 */
export const TITLE_SIZE_SCALE = { s: 0.7, m: 1, l: 1.3, xl: 1.6 } as const;
export type TitleSizeStep = keyof typeof TITLE_SIZE_SCALE;

/** CSS `clamp(18px, 22cqw, 140px)`와 같은 최대 크기. scale 은 크기 단계 배율. */
export function maxTitlePx(availWidth: number, scale = 1): number {
  return Math.min(140 * scale, Math.max(18 * scale, availWidth * 0.22 * scale));
}

/** maxTitlePx 와 같은 식의 CSS 값. */
export function maxTitleCss(scale = 1): string {
  if (scale === 1) return "clamp(18px, 22cqw, 140px)";
  const r = (n: number) => Math.round(n * scale * 100) / 100;
  return `clamp(${r(18)}px, ${r(22)}cqw, ${r(140)}px)`;
}

/**
 * moss/250: 크기 단계를 얹은 글자 크기. null 이면 그 단계의 최대 크기(CSS clamp)다.
 * - M 이 줄지 않았으면(fitM null) 그 단계 최대 크기에서 줄인 값(fitScaled)을 쓴다.
 * - M 이 이미 줄었으면 더 큰 크기는 들어가지 않는다. 그래도 단계 차이가 보이게 줄인 M 에 배율을 곱한다
 *   — L·XL 의 긴 제목은 카드에서 넘쳐 잘린다(고른 사람이 크게 보기를 원했다).
 */
export function stepTitlePx(fitM: number | null, fitScaled: number | null, scale: number): number | null {
  if (scale === 1) return fitM;
  if (fitM === null) return fitScaled;
  return Math.round(fitM * scale * 100) / 100;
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
  scale = 1,
): number | null {
  const fits = (px: number) =>
    heightAt(px) <= Math.min(availHeight, maxLines * TITLE_LINE_HEIGHT * px) + 1;
  const max = Math.floor(maxTitlePx(availWidth, scale));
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
