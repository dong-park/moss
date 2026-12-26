"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { GA_MEASUREMENT_ID, SITE_URL } from "@/app/site";
import { detectInitialDesktopMode } from "@/components/workspace/desktopMode";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const PUBLIC_PAGES = new Set(["/about", "/legal/privacy", "/legal/terms", "/move"]);

/** GA에 보낼 화면 이름. 초대 토큰과 보드 ID는 여기서 빠진다. 모르는 경로는 그대로 보내지 않는다. */
export function analyticsPage(pathname: string): string {
  // `/`는 곧바로 보드로 넘어가는 갈림길이라 보드와 같은 화면으로 센다.
  if (pathname === "/" || pathname.startsWith("/b/")) return "/b";
  if (pathname.startsWith("/j/")) return "/j";
  return PUBLIC_PAGES.has(pathname) ? pathname : "/other";
}

export function analyticsReferrer(referrer: string, origin: string): string {
  if (!referrer) return "";
  const from = new URL(referrer).origin;
  return from === origin ? "" : `${from}/`;
}

function utmQuery(search: string): string {
  const utm = [...new URLSearchParams(search)].filter(([key]) => key.startsWith("utm_"));
  return utm.length ? `?${new URLSearchParams(utm)}` : "";
}

const STATS_OFF_KEY = "moss-stats-off";

/** `?stats=off`로 한 번 열면 이 기기는 통계에서 빠진다. `?stats=on`으로 되돌린다. 운영자 접속을 빼는 데 쓴다. */
function statsOff(search: string): boolean {
  try {
    const choice = new URLSearchParams(search).get("stats");
    if (choice === "off") localStorage.setItem(STATS_OFF_KEY, "1");
    if (choice === "on") localStorage.removeItem(STATS_OFF_KEY);
    return localStorage.getItem(STATS_OFF_KEY) === "1";
  } catch {
    // 저장소를 막은 브라우저에서는 이번 화면만 따른다.
    return new URLSearchParams(search).get("stats") === "off";
  }
}

/** 방문 수를 세고, `state/usage.ts`가 쓸 gtag를 만든다. 메모 내용, 보드 이름과 ID, 초대 토큰은 보내지 않는다. */
export function GoogleAnalytics({
  measurementId = GA_MEASUREMENT_ID,
  siteUrl = SITE_URL,
}: {
  measurementId?: string;
  siteUrl?: string;
}) {
  const page = analyticsPage(usePathname());

  useEffect(() => {
    if (!measurementId || window.location.origin !== siteUrl || detectInitialDesktopMode()) return;

    if (statsOff(window.location.search)) return;

    const first = !window.gtag;
    if (!window.gtag) {
      window.dataLayer = [];
      // gtag.js는 배열이 아니라 arguments 객체만 명령으로 읽는다.
      window.gtag = function () {
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer!.push(arguments);
      };
    }
    const gtag = window.gtag;

    // 탭 제목에는 보드 이름이 들어 있어 화면 이름으로 덮는다.
    gtag("set", {
      page_location: `${siteUrl}${page}${first ? utmQuery(window.location.search) : ""}`,
      page_title: page,
      page_referrer: first ? analyticsReferrer(document.referrer, siteUrl) : "",
    });

    if (first) {
      gtag("consent", "default", {
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      });
      gtag("js", new Date());
      // 첫 화면은 GA가 스스로 센다. 이 속성은 send_page_view: false 를 무시해서, 직접 보내면 두 번 센다.
      gtag("config", measurementId, {
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      });
      const script = document.createElement("script");
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
      document.head.appendChild(script);
    } else {
      gtag("event", "page_view");
    }
  }, [page, measurementId, siteUrl]);

  return null;
}
