/** 옛 주소에 남기는 표시: 이 브라우저는 자료를 빠짐없이 옮겼다. 표시를 지우면 다시 옛 주소에서 열린다. */
import { OLD_SITE_URL, SITE_URL } from "@/app/site";

export const MOVED_KEY = "moss:movedTo";

export function markMoved(): void {
  localStorage.setItem(MOVED_KEY, SITE_URL);
}

export function hasMoved(): boolean {
  try {
    return localStorage.getItem(MOVED_KEY) === SITE_URL;
  } catch {
    return false;
  }
}

/**
 * 첫 페인트 전에 돈다(layout.tsx `<head>`). 옛 주소에서 옮기기를 끝낸 브라우저만 같은 경로의 새 주소로
 * 보낸다. 데스크톱 앱과 앱 로그인 화면(`/desktop-auth`)은 옛 주소에 남는다.
 * 주소에 `?stay=1`을 붙이면 넘기지 않는다 — 옛 주소에 남은 자료를 다시 봐야 할 때 쓴다.
 */
export const MOVED_REDIRECT_SCRIPT = `(function(){try{var l=window.location,q=new URLSearchParams(l.search);if(l.origin!==${JSON.stringify(OLD_SITE_URL)}||window.__MOSS_DESKTOP_HOST__||window.__MOSS_DESKTOP_MODE__||q.get("desktop")==="1"||q.get("stay")==="1"||l.pathname.indexOf("/desktop-auth")===0)return;if(localStorage.getItem(${JSON.stringify(MOVED_KEY)})===${JSON.stringify(SITE_URL)})l.replace(${JSON.stringify(SITE_URL)}+l.pathname+l.search+l.hash);}catch(_e){}})();`;
