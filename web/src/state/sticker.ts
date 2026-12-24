/**
 * 스티커(kind "sticker") — 글 대신 감정을 벽에 붙이는 그림 한 장(spec 210).
 *
 * content 규약: 이모지면 이모지 문자 그대로(옛 앱도 글자로 보여 준다). moss 팩은 `moss:<이름>`.
 * 크기는 32~480px, 비율 고정. 기울기는 아무 각도나 된다. 새 스티커는 −8°~8° 사이로 기운다.
 * 이모지 그림은 Fluent Emoji Color SVG(MIT, public/stickers/fluent/LICENSE)다.
 * moss 팩(spec 230)은 일꾼이 직접 그린 SVG 12장이다(public/stickers/moss/<이름>.svg, 한 장 8KB 이하).
 */

export const STICKER_DEFAULT_SIZE = 96;
export const STICKER_MIN_SIZE = 32;
export const STICKER_MAX_SIZE = 480;
/** 새 스티커 기울기 한계(도). */
export const STICKER_NEW_TILT_MAX = 8;
/** 기기에 두는 "최근" 스티커 수. */
export const STICKER_RECENT_MAX = 16;
export const STICKER_RECENT_KEY = "moss.sticker.recent";

export type StickerGroupId = "moss" | "face" | "hand" | "animal" | "food" | "object";

/** [content, 그림 파일 이름] — 이모지는 Fluent 코드포인트(FE0F 뺌), moss 팩은 영문 이름. */
type Entry = readonly [string, string];

/**
 * moss 팩(spec 230) — 표시 도장 4개(고무 도장 잉크)와 손그림 작은 그림 8개. content는 `moss:<이름>`.
 */
export const MOSS_STICKERS = [
  "star-stamp", "question-stamp", "exclaim-stamp", "check-stamp",
  "heart", "sparkle", "thumbs-up", "cloud", "sprout", "coffee", "bulb", "speech",
] as const;
export type MossStickerName = (typeof MOSS_STICKERS)[number];

const MOSS_PREFIX = "moss:";

export const STICKER_GROUPS: Record<StickerGroupId, readonly Entry[]> = {
  moss: MOSS_STICKERS.map((name) => [`${MOSS_PREFIX}${name}`, name] as const),
  face: [
    ["😀", "1f600"], ["😂", "1f602"], ["🤣", "1f923"], ["😊", "1f60a"], ["😍", "1f60d"], ["🥰", "1f970"],
    ["😘", "1f618"], ["😎", "1f60e"], ["🤩", "1f929"], ["🥳", "1f973"], ["😇", "1f607"], ["🙃", "1f643"],
    ["😅", "1f605"], ["🤔", "1f914"], ["😮", "1f62e"], ["😱", "1f631"], ["🤯", "1f92f"], ["🫠", "1fae0"],
    ["😴", "1f634"], ["🥹", "1f979"], ["😢", "1f622"], ["😭", "1f62d"], ["😡", "1f621"], ["🤗", "1f917"],
  ],
  hand: [
    ["👍", "1f44d"], ["👎", "1f44e"], ["👏", "1f44f"], ["🙌", "1f64c"], ["🙏", "1f64f"], ["👋", "1f44b"],
    ["✌️", "270c"], ["👌", "1f44c"], ["🤞", "1f91e"], ["💪", "1f4aa"], ["🫶", "1faf6"], ["✊", "270a"],
  ],
  animal: [
    ["🐶", "1f436"], ["🐱", "1f431"], ["🐰", "1f430"], ["🦊", "1f98a"], ["🐻", "1f43b"], ["🐼", "1f43c"],
    ["🐨", "1f428"], ["🐯", "1f42f"], ["🦁", "1f981"], ["🐸", "1f438"], ["🐧", "1f427"], ["🐥", "1f425"],
    ["🦄", "1f984"], ["🐢", "1f422"], ["🐝", "1f41d"], ["🦋", "1f98b"],
  ],
  food: [
    ["🍎", "1f34e"], ["🍓", "1f353"], ["🍑", "1f351"], ["🍕", "1f355"], ["🍔", "1f354"], ["🍩", "1f369"],
    ["🍰", "1f370"], ["🎂", "1f382"], ["☕", "2615"], ["🍺", "1f37a"], ["🍦", "1f366"], ["🍙", "1f359"],
  ],
  object: [
    ["❤️", "2764"], ["⭐", "2b50"], ["✨", "2728"], ["🔥", "1f525"], ["🎉", "1f389"], ["🎁", "1f381"],
    ["🎈", "1f388"], ["💡", "1f4a1"], ["📌", "1f4cc"], ["✅", "2705"], ["❗", "2757"], ["❓", "2753"],
    ["💯", "1f4af"], ["🌈", "1f308"], ["☀️", "2600"], ["🌸", "1f338"], ["🍀", "1f340"], ["🎵", "1f3b5"],
    ["🏆", "1f3c6"], ["🚀", "1f680"],
  ],
};

export const STICKER_GROUP_IDS = Object.keys(STICKER_GROUPS) as StickerGroupId[];

const FILE_BY_EMOJI = new Map<string, string>(
  STICKER_GROUP_IDS.filter((g) => g !== "moss").flatMap((g) => STICKER_GROUPS[g].map(([ch, file]) => [ch, file] as const)),
);
const MOSS_NAMES = new Set<string>(MOSS_STICKERS);

/** 스티커 그림 주소. 팩에 없는 이모지·모르는 moss 이름은 null — 글자로 그린다. */
export function stickerSrc(content: string): string | null {
  if (content.startsWith(MOSS_PREFIX)) {
    const name = content.slice(MOSS_PREFIX.length);
    return MOSS_NAMES.has(name) ? `/stickers/moss/${name}.svg` : null;
  }
  const file = FILE_BY_EMOJI.get(content);
  return file ? `/stickers/fluent/${file}.svg` : null;
}

/** 스티커 content로 받을 값인가 — 이모지 문자열이나 `moss:<이름>`. 비거나 너무 길면 아니다. */
export function isStickerContent(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 64;
}

/** 새 스티커 기울기 — [−8, 8]도. rand는 [0,1). 0이 나오면 저장 규약상 "기울기 없음"이라 그대로 둔다. */
export function newStickerTilt(rand: () => number = Math.random): number {
  const deg = (rand() * 2 - 1) * STICKER_NEW_TILT_MAX;
  return Math.round(deg * 100) / 100;
}

/** 아무 각도나 (−180, 180]으로 접는다. */
export function normalizeStickerAngle(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.round(a * 100) / 100;
}

/**
 * 비율을 지킨 스티커 크기 — 원하는 폭을 받아 긴 변·짧은 변이 모두 32~480 안에 들게 줄인다.
 * ratio = 폭 ÷ 높이.
 */
export function stickerSize(wantWidth: number, ratio: number): { width: number; height: number } | undefined {
  if (!Number.isFinite(wantWidth) || !Number.isFinite(ratio) || ratio <= 0) return;
  const minW = Math.max(STICKER_MIN_SIZE, STICKER_MIN_SIZE * ratio);
  const maxW = Math.min(STICKER_MAX_SIZE, STICKER_MAX_SIZE * ratio);
  if (minW > maxW) return;
  const width = Math.max(minW, Math.min(maxW, wantWidth));
  return { width, height: width / ratio };
}

export type StickerCorner = "nw" | "ne" | "se" | "sw";

/**
 * 모서리 끌기 → 새 크기와 자리. 마주 보는 모서리가 제자리에 있다.
 * 끈 거리(dx, dy)를 대각선 방향으로 투영해 폭 변화로 쓴다 — 비율은 늘 처음 비율이다.
 */
export function stickerResizeFromCorner(
  start: { x: number; y: number; width: number; height: number },
  corner: StickerCorner,
  dx: number,
  dy: number,
  sizeOf: (width: number, ratio: number) => { width: number; height?: number } | undefined = stickerSize,
): { x: number; y: number; width: number; height: number } | undefined {
  const ratio = start.width / start.height;
  const sx = corner.includes("e") ? 1 : -1;
  const sy = corner.includes("s") ? 1 : -1;
  // 대각선 단위 벡터 (w, h)/|.| 위로 투영 → 대각선 길이 변화 → 폭 변화.
  const diag = Math.hypot(start.width, start.height);
  const along = (sx * dx * start.width + sy * dy * start.height) / diag;
  const sized = sizeOf(start.width + along * (start.width / diag), ratio);
  if (!sized) return;
  const size = { width: sized.width, height: sized.height ?? sized.width / ratio };
  return {
    ...size,
    x: sx > 0 ? start.x : start.x + start.width - size.width,
    y: sy > 0 ? start.y : start.y + start.height - size.height,
  };
}

/** 최근 목록에 하나 더한다 — 맨 앞으로, 같은 것은 빼고, 16개를 넘으면 가장 오래된 것을 뺀다. */
export function pushRecentSticker(list: readonly string[], content: string, max = STICKER_RECENT_MAX): string[] {
  return [content, ...list.filter((c) => c !== content)].slice(0, max);
}

export function loadRecentStickers(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): string[] {
  try {
    const raw = storage?.getItem(STICKER_RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isStickerContent).slice(0, STICKER_RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** 쓴 스티커를 기기 최근 목록에 남긴다. 벽 문서에는 쓰지 않는다. */
export function rememberSticker(
  content: string,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
): string[] {
  const next = pushRecentSticker(loadRecentStickers(storage), content);
  try {
    storage?.setItem(STICKER_RECENT_KEY, JSON.stringify(next));
  } catch {
    // 저장소가 막혀도 붙이기는 된다.
  }
  return next;
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}
