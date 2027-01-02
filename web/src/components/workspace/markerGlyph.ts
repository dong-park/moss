/**
 * 독의 펜·지우개 그림. 색이 바뀌므로 파일 대신 data URI 로 그린다 — img 안이라 gradient id 가 겹치지 않는다.
 * 펜 모양은 public/icons/dock/mac/marker.svg(메뉴 아이콘)와 같고, 띠만 색이 보이게 넓혔다.
 */
const dataUri = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">${body}</svg>`)}`;

const SHADOW = '<ellipse cx="54" cy="86" rx="24" ry="5" fill="#25344b" opacity=".16"/>';

export function penGlyph(color: string): string {
  return dataUri(
    '<defs><linearGradient id="barrel" x1="0%" y1="0%" x2="100%" y2="0%">' +
      '<stop offset="0" stop-color="#2a3340"/><stop offset=".18" stop-color="#5c6774"/><stop offset=".42" stop-color="#1b2128"/>' +
      '<stop offset=".7" stop-color="#3d4652"/><stop offset="1" stop-color="#14181d"/></linearGradient>' +
      '<linearGradient id="cap" x1="0%" y1="0%" x2="0%" y2="100%">' +
      '<stop offset="0" stop-color="#fffdf8"/><stop offset=".45" stop-color="#efe6d6"/><stop offset="1" stop-color="#d7cbb6"/></linearGradient>' +
      '<filter id="contact" x="-40%" y="-20%" width="180%" height="160%">' +
      '<feDropShadow dx=".4" dy="1.8" stdDeviation="1.2" flood-color="#25344b" flood-opacity=".28"/></filter></defs>' +
      SHADOW +
      '<g transform="rotate(-22 50 52)" filter="url(#contact)">' +
      `<path d="M40 70h20l-4 16c-.6 2.4-3 4-6 4s-5.4-1.6-6-4z" fill="${color}"/>` +
      '<rect x="36" y="28" width="28" height="44" rx="5" fill="url(#barrel)"/>' +
      '<rect x="38" y="32" width="4" height="34" rx="2" fill="#fff" opacity=".22"/>' +
      '<rect x="34" y="14" width="32" height="20" rx="6" fill="url(#cap)"/>' +
      `<rect x="34" y="26" width="32" height="9" fill="${color}"/>` +
      '<path d="M38 16h24" stroke="#fff" stroke-opacity=".8" stroke-width="1" stroke-linecap="round"/></g>',
  );
}

export const CLOTH_GLYPH = dataUri(
  '<ellipse cx="52" cy="83" rx="28" ry="5" fill="#25344b" opacity=".16"/>' +
    '<g data-glyph="cloth" transform="rotate(-28 50 50)">' +
    '<rect x="18" y="33" width="64" height="34" rx="8" fill="#fbf8f2" stroke="#c9c2b4" stroke-width="1.5"/>' +
    '<path d="M42 33h32a8 8 0 0 1 8 8v18a8 8 0 0 1-8 8H42z" fill="#4a5563"/></g>',
);

/** 지우개를 든 테두리 색. */
export const CLOTH_FRAME_COLOR = "#6a686b";
