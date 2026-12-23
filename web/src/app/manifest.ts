import type { MetadataRoute } from "next";
import { t } from "@/i18n";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: t("meta.title"),
    short_name: t("meta.title"),
    description: t("meta.description"),
    start_url: "/",
    display: "standalone",
    background_color: "#eff0f2",
    theme_color: "#2f6be0",
    icons: [
      { src: "/icons/app/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/app/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/app/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    lang: "ko",
  };
}
