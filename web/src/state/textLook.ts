import type { TextAlign, TextPaper } from "./db/schema";

/**
 * 텍스트(textbox)의 배경과 정렬. 옛 텍스트는 두 칸이 없고 흰 종이·왼쪽으로 그린다.
 * 새 텍스트는 이 기기에서 마지막에 고른 값으로 시작한다.
 */
export interface TextLook {
  textAlign: TextAlign;
  textPaper: TextPaper;
}

export const TEXT_ALIGNS: readonly TextAlign[] = ["left", "center", "right"];
export const TEXT_LOOK_KEY = "moss.text.look";

export function textLook(card: { textAlign?: unknown; textPaper?: unknown }): TextLook {
  return {
    textAlign: TEXT_ALIGNS.find((a) => a === card.textAlign) ?? "left",
    textPaper: card.textPaper === "none" ? "none" : "white",
  };
}

export function loadTextLook(): TextLook {
  try {
    return textLook(JSON.parse(localStorage.getItem(TEXT_LOOK_KEY) ?? "{}") ?? {});
  } catch {
    return textLook({});
  }
}

export function saveTextLook(look: TextLook): void {
  try {
    localStorage.setItem(TEXT_LOOK_KEY, JSON.stringify(look));
  } catch {
    // 저장소가 막혀도 고른 카드에는 적용된다.
  }
}
