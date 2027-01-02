/** 사파리·맥 앱·아이패드의 모든 브라우저. 이 엔진에만 있는 글꼴 값으로 가린다(globals.css 의 @supports 와 같은 조건). */
export const isWebKit = (): boolean =>
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("font", "-apple-system-body");
