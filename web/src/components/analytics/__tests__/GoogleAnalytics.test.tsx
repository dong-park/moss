import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleAnalytics, analyticsPage, analyticsReferrer } from "../GoogleAnalytics";

const ORIGIN = window.location.origin;
const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));

const scripts = () => document.querySelectorAll('script[src*="googletagmanager"]');
const sent = () => JSON.stringify((window.dataLayer ?? []).map((a) => Array.from(a as ArrayLike<unknown>)));
// GA는 config에서 첫 화면을 스스로 센다. 그 뒤 화면은 page_view 이벤트로 센다.
const pageViews = () =>
  (window.dataLayer ?? [])
    .map((a) => Array.from(a as ArrayLike<unknown>))
    .filter((a) => a[0] === "config" || (a[0] === "event" && a[1] === "page_view"));

function open(path: string) {
  nav.path = path.split(/[?#]/)[0];
  window.history.replaceState(null, "", path);
}

beforeEach(() => {
  delete window.dataLayer;
  delete window.gtag;
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("moss-stats-off");
  scripts().forEach((s) => s.remove());
  delete document.documentElement.dataset.desktop;
  open("/");
});

describe("analyticsPage", () => {
  it.each([
    ["/", "/b"],
    ["/b/3f0c-secret", "/b"],
    ["/j/invite-token", "/j"],
    ["/about", "/about"],
    ["/legal/privacy", "/legal/privacy"],
    ["/legal/terms", "/legal/terms"],
    ["/move", "/move"],
    ["/legal/secret", "/other"],
    ["/invite-token", "/other"],
  ])("%s → %s", (path, page) => expect(analyticsPage(path)).toBe(page));
});

describe("analyticsReferrer", () => {
  it("다른 사이트는 출처만, 우리 사이트는 비운다", () => {
    expect(analyticsReferrer("https://www.google.com/search?q=x", ORIGIN)).toBe("https://www.google.com/");
    expect(analyticsReferrer(`${ORIGIN}/j/invite-token`, ORIGIN)).toBe("");
    expect(analyticsReferrer("https://moss.dongpark.dev/b/secret", ORIGIN)).toBe("https://moss.dongpark.dev/");
    expect(analyticsReferrer("", ORIGIN)).toBe("");
  });
});

describe("GoogleAnalytics", () => {
  it("측정 ID가 없거나 운영 주소가 아니면 불러오지 않는다", () => {
    render(<GoogleAnalytics measurementId="" siteUrl={ORIGIN} />);
    render(<GoogleAnalytics measurementId="G-X" siteUrl="https://memo.dooda.space" />);
    expect(scripts()).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });

  it("데스크톱 앱에서는 불러오지 않는다", () => {
    document.documentElement.dataset.desktop = "1";
    render(<GoogleAnalytics measurementId="G-X" siteUrl={ORIGIN} />);
    expect(scripts()).toHaveLength(0);
  });

  it("stats=off로 연 기기는 다음 방문에도 빠지고, stats=on이면 다시 센다", () => {
    const visit = (path: string) => {
      cleanup();
      open(path);
      render(<GoogleAnalytics measurementId="G-X" siteUrl={ORIGIN} />);
    };
    visit("/about?stats=off");
    visit("/b/one");
    expect(scripts()).toHaveLength(0);
    expect(window.gtag).toBeUndefined();
    visit("/about?stats=on");
    expect(scripts()).toHaveLength(1);
  });

  it("토큰·쿼리·탭 제목은 빼고 utm만 보낸다", () => {
    open("/j/invite-token?utm_source=blog&key=secret#hash-secret");
    document.title = "비밀 보드 · 두다 메모";
    render(<GoogleAnalytics measurementId="G-X" siteUrl={ORIGIN} />);
    expect(scripts()).toHaveLength(1);
    expect(pageViews()).toHaveLength(1);
    expect(sent()).toContain(`${ORIGIN}/j?utm_source=blog`);
    expect(sent()).not.toMatch(/invite-token|secret|비밀 보드/);
  });

  it("보드를 오가면 다시 세지 않고, 다른 화면으로 가면 센다", () => {
    open("/");
    const props = { measurementId: "G-X", siteUrl: ORIGIN };
    const { rerender } = render(<GoogleAnalytics {...props} />);
    open("/b/one");
    rerender(<GoogleAnalytics {...props} />);
    open("/b/two");
    rerender(<GoogleAnalytics {...props} />);
    expect(pageViews()).toHaveLength(1);
    open("/about");
    rerender(<GoogleAnalytics {...props} />);
    expect(pageViews()).toHaveLength(2);
    expect(scripts()).toHaveLength(1);
  });
});
