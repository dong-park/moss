/**
 * 독의 펜·지우개 그림. 펜은 색이 바뀌므로 파일 대신 data URI 로 그린다 — img 안이라 filter id 가 겹치지 않는다.
 * 오려 붙인 색종이 한 벌(public/icons/dock/paper)이다. 펜 모양은 그 폴더의 marker.svg(메뉴 아이콘)와 같다.
 */

/** 종이 조각의 얇은 그림자와 밝은 가장자리. b는 큰 조각, s는 작은 조각이다. */
const shadow = (id: string, dx: number, dy: number, edge: number, opacity: number) =>
  `<filter id="${id}" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100" color-interpolation-filters="sRGB">` +
  '<feDropShadow in="SourceGraphic" dx="0" dy=".2" stdDeviation=".5" flood-color="#1c2638" flood-opacity=".3" result="c"/>' +
  `<feGaussianBlur in="SourceAlpha" stdDeviation="${dx}"/><feOffset dx="${dx}" dy="${dy}" result="o"/>` +
  `<feFlood flood-color="#1c2638" flood-opacity="${opacity}"/><feComposite in2="o" operator="in" result="h"/>` +
  `<feOffset in="SourceAlpha" dx="-${edge}" dy="-${edge}" result="e"/>` +
  '<feFlood flood-color="#fff" flood-opacity=".65"/><feComposite in2="e" operator="in" result="w"/>' +
  '<feMerge><feMergeNode in="h"/><feMergeNode in="c"/><feMergeNode in="w"/><feMergeNode in="SourceGraphic"/></feMerge></filter>';

const DEFS = `<defs>${shadow("b", 1.3, 2.2, 0.6, 0.36)}${shadow("s", 0.8, 1.3, 0.4, 0.34)}</defs>`;

const dataUri = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${DEFS}${body}</svg>`)}`;

const piece = (filter: "b" | "s", fill: string, d: string) => `<path filter="url(#${filter})" fill="${fill}" d="${d}"/>`;

export function penGlyph(color: string): string {
  return dataUri(
    piece("b", color, "M24.0 68.9Q24.7 67.6 25.8 68.6L34.0 76.0Q35.1 77.0 34.0 77.9L23.1 87.0Q21.9 87.9 21.2 86.6L18.6 81.7Q18.0 80.4 18.7 79.0Z") +
    piece("b", "#fffdf7", "M28.7 55.6Q29.3 54.3 30.5 55.3L46.8 70.0Q47.9 71.0 46.7 71.8L34.5 79.8Q33.2 80.6 32.1 79.6L22.4 70.9Q21.3 69.9 22.0 68.6Z") +
    piece("b", color, "M68.6 6.9Q69.6 5.8 70.8 6.7L91.4 24.1Q92.6 25.1 91.6 26.2L48.1 74.5Q47.1 75.6 46.0 74.6L26.6 55.9Q25.5 54.8 26.5 53.7Z") +
    piece("s", "#fffdf7", "M60.2 15.4Q61.2 14.3 62.3 15.3L83.9 33.5Q85.0 34.4 84.0 35.5L80.0 40.0Q79.0 41.1 77.9 40.1L56.6 21.6Q55.5 20.6 56.5 19.5Z"),
  );
}

export const CLOTH_GLYPH = dataUri(
  '<g data-glyph="cloth">' +
    piece("b", "#e2806a", "M7.3 59.4Q6.5 58.1 7.7 57.2L69.4 11.2Q70.6 10.3 71.5 11.5L93.2 41.5Q94.1 42.7 92.9 43.6L36.3 84.7Q35.1 85.6 33.6 85.6L29.4 85.8Q27.9 85.9 26.7 84.9L23.3 82.3Q22.1 81.4 21.3 80.1Z") +
    piece("b", "#5788b5", "M26.9 42.1Q26.0 40.8 27.2 39.9L69.8 8.4Q71.0 7.5 71.9 8.7L96.0 41.9Q96.9 43.1 95.7 44.0L51.7 75.3Q50.5 76.2 49.6 75.0Z") +
    piece("s", "#fffdf7", "M38.1 33.7Q37.2 32.4 38.5 31.6L45.7 26.2Q46.9 25.3 47.7 26.5L70.9 59.9Q71.7 61.2 70.5 62.0L63.5 66.9Q62.3 67.8 61.4 66.5Z") +
    piece("s", "#e2806a", "M40.7 85.3Q40.0 84.0 41.5 83.7L47.5 82.3Q49.0 82.0 49.2 83.5L49.8 86.5Q50.0 88.0 48.6 88.4L44.4 89.6Q43.0 90.0 42.3 88.7Z") +
    piece("s", "#e2806a", "M57.2 85.9Q56.0 85.0 57.5 84.8L60.5 84.2Q62.0 84.0 61.7 85.5L61.3 87.5Q61.0 89.0 59.8 88.1Z") +
    "</g>",
);

/** 지우개를 든 테두리 색. */
export const CLOTH_FRAME_COLOR = "#6a686b";
