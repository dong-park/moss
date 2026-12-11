/**
 * moss/070 인덱스 메모지 — 판을 버그·개선·나중처럼 구역으로 나누는 작은 책갈피 색 메모지.
 *
 * 새 카드 종류를 만들지 않고 메모(kind "text")의 앞면 하나로 둔다(spec/card-faces.md 관례 —
 * 할 일·링크도 본문으로 앞면을 정한다). 본문은 이 표시 하나, 글은 `title`, 색은 메모 색 `color`다.
 * 그래서 동기화·내보내기·가져오기·MCP가 손대지 않고 그대로 싣고, 옛 앱은 제목만 있는 메모로 그린다.
 */
export const INDEX_CONTENT = "<!-- moss-index -->";

/** 새 인덱스 메모지 크기(월드 px). 높이는 앞면이 그리는 높이와 같다. */
export const INDEX_WIDTH = 130;
export const INDEX_HEIGHT = 34;

export function isIndexContent(content: string | undefined): boolean {
  return content === INDEX_CONTENT;
}
