import type { Metadata } from "next";
// 자체 호스팅 Geist Mono (geist 패키지의 next/font/local 번들).
// next/font/google과 달리 빌드 시 Google Fonts를 fetch하지 않아 오프라인/CI에서도 빌드된다.
import { GeistMono } from "geist/font/mono";
import localFont from "next/font/local";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import { Providers } from "@/components/providers";
import { I18nProvider } from "@/i18n/Provider";
import { t } from "@/i18n";
import { ToastContainer } from "@/components/notifications/ToastContainer";
import { OfflineStrip } from "@/components/notifications/OfflineStrip";
import { StorageBootstrap } from "@/components/notifications/StorageBootstrap";
import { ServiceWorkerRegister } from "@/components/notifications/ServiceWorkerRegister";
import { DESKTOP_BOOTSTRAP_SCRIPT } from "@/components/workspace/desktopMode";
import { MoveNotice } from "@/components/move/MoveNotice";
import { MOVED_REDIRECT_SCRIPT } from "@/state/move/moved";
import { SITE_URL } from "./site";
import "./globals.css";

// 메모지 앞면 손글씨. SIL OFL 1.1 (fonts/NanumPenScript-OFL.txt).
const memoHand = localFont({
  src: "./fonts/NanumPenScript-Regular.woff2",
  variable: "--font-memo-hand",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: t("meta.title"),
  description: t("meta.description"),
  // 모든 페이지가 같은 미리보기를 쓴다 — 보드 이름이나 초대한 사람을 링크에 드러내지 않는다.
  openGraph: {
    type: "website",
    locale: "ko_KR",
    siteName: t("meta.title"),
    title: t("meta.title"),
    description: t("meta.description"),
    images: [{ url: "/brand/og.png", width: 1200, height: 630, alt: t("meta.title") }],
  },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ko"
      suppressHydrationWarning
      className={`${GeistMono.variable} ${memoHand.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: MOVED_REDIRECT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: DESKTOP_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <GoogleAnalytics />
        <I18nProvider locale="ko">
          <Providers>
            <StorageBootstrap />
            <ServiceWorkerRegister />
            <OfflineStrip />
            {children}
            <MoveNotice />
            <ToastContainer />
          </Providers>
        </I18nProvider>
      </body>
    </html>
  );
}
