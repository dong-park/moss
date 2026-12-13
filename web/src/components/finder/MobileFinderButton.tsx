"use client";

import { useT } from "@/i18n/Provider";
import { useFinder } from "./finderStore";
import { FolderGlyph } from "./FinderWindow";

/** finder-folders N10: 좁은 화면 탭 줄 앞의 폴더 단추. 누르면 화면 전체 Finder 를 연다. */
export function MobileFinderButton() {
  const t = useT();
  const open = useFinder((s) => s.open);
  return (
    <button
      type="button"
      aria-label={t("workspace.canvasTabs.openFinder")}
      aria-pressed={open}
      onClick={() => useFinder.getState().openFinder()}
      data-mobile-finder-button
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-bg shadow-card"
    >
      <FolderGlyph small />
    </button>
  );
}
