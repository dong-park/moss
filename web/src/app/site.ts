/**
 * 서비스의 웹 주소. 공유 미리보기, 자료 옮기기, 옛 주소 넘기기가 모두 이 두 값을 쓴다.
 * 환경변수는 로컬에서 서로 다른 두 출처로 시험할 때만 넣는다.
 */
export const SITE_URL = process.env.NEXT_PUBLIC_MOSS_SITE_URL || "https://memo.dooda.space";
/** 옮기기 전 주소. API·동기화·MCP·데스크톱 앱은 계속 이 주소를 쓴다. */
export const OLD_SITE_URL = process.env.NEXT_PUBLIC_MOSS_OLD_SITE_URL || "https://moss.dongpark.dev";
/** GA4 측정 ID. 페이지에 그대로 드러나는 공개 값이고, SITE_URL에서만 쓴다. */
export const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || "G-STY8VZ0W7V";
