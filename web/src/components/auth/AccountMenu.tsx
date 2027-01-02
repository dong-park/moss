"use client";

import { useState, useSyncExternalStore } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useT } from "@/i18n/Provider";
import { useAuth } from "@/state/auth";
import { useWorkspace } from "@/state/workspace";
import { useExportStore } from "@/state/exportStore";
import { useCompactControls } from "@/components/workspace/useCompactControls";
import { overviewCanvas } from "@/components/workspace/ZoomBar";
import { OPEN_SHARE_EVENT } from "@/components/share/ShareControl";
import { MemberAvatar } from "@/components/share/MemberAvatar";
import { ConnectedAppsDialog } from "@/components/auth/ConnectedAppsDialog";
import {
  isMossDesktopHost,
  MOSS_OPEN_DESKTOP_SETTINGS_EVENT,
} from "@/components/workspace/desktopHost";

/** 폰 메뉴 칸 — 손가락 높이 44px. */
const ITEM =
  "flex min-h-11 cursor-pointer items-center rounded-md px-2.5 text-[15px] text-text outline-none transition-colors data-[highlighted]:bg-hover";

const noopSubscribe = () => () => {};
const getServerFalse = () => false;

/**
 * 우상단 계정 아이콘 → 이름 + (데스크톱 앱 설정) + 연결된 앱 + 로그아웃 메뉴 (spec/logout.md).
 * 확인 창은 없다 — 로그아웃해도 이 기기의 보드는 남고, 공유 연결은 CollabSession이 끊는다.
 * 폰 캔버스에서는 화면에서 숨긴 도구(공유·표·전체 보기·휴지통·간편모드·내보내기)를 이 메뉴에 모은다.
 * `onReveal` 이 있으면 접힌 막대다 — 누르면 메뉴 대신 막대를 펼친다.
 */
export function AccountMenu({ onReveal }: { onReveal?: () => void }) {
  const t = useT();
  const user = useAuth((s) => s.user);
  const [menuOpen, setMenuOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const compact = useCompactControls();
  const isCanvas = useWorkspace((s) => s.view === "canvas");
  const phoneCanvas = compact && isCanvas;
  const isDesktopHost = useSyncExternalStore(
    noopSubscribe,
    isMossDesktopHost,
    getServerFalse,
  );
  if (!user) return null;

  return (
    <>
    <DropdownMenu.Root
      open={menuOpen}
      onOpenChange={(next) => {
        if (next && onReveal) onReveal();
        else setMenuOpen(next);
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-account-menu=""
          aria-label={t("collab.auth.account.menu")}
          className={`flex cursor-pointer items-center justify-center rounded-full ${phoneCanvas ? "h-11 w-11" : "h-[28px] w-[28px]"}`}
        >
          <MemberAvatar member={user} monochrome className={phoneCanvas ? "h-8 w-8 text-[13px]" : "h-[28px] w-[28px] text-[11.5px]"} />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className={`z-[var(--z-panel)] ${phoneCanvas ? "w-[240px]" : "w-[200px]"} rounded-[10px] border border-border bg-white p-1 shadow-modal`}
        >
          <div className="flex items-center gap-2 px-2.5 py-2 text-[13px] font-semibold text-text">
            <MemberAvatar member={user} monochrome className="h-[20px] w-[20px] flex-none text-[10px]" />
            <span className="truncate">{user.name.trim() || "?"}</span>
          </div>
          <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
          {phoneCanvas ? (
            <>
              <DropdownMenu.Item className={ITEM} onSelect={() => window.dispatchEvent(new Event(OPEN_SHARE_EVENT))}>
                {t("collab.share.aria")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => useWorkspace.getState().setView("table")}>
                {t("collab.auth.account.tableView")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => overviewCanvas()}>
                {t("workspace.zoom.all")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => useWorkspace.getState().setTrashOpen(true)}>
                {t("workspace.tool.trash")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => useWorkspace.getState().toggleSimpleMode()}>
                {t("workspace.simpleMode.on")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => useExportStore.getState().openExportModal()}>
                {t("export.menu.export")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={ITEM} onSelect={() => useExportStore.getState().openImportDialog()}>
                {t("import.menu.import")}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
            </>
          ) : null}
          {isDesktopHost ? (
            <DropdownMenu.Item
              className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-hover"
              onSelect={() => {
                window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
              }}
            >
              <span>{t("workspace.desktopSettings.button")}</span>
              <span className="text-[11px] text-[var(--color-text-muted)]">⌘,</span>
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Item
            className="cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-hover"
            onSelect={() => setAppsOpen(true)}
          >
            {t("collab.auth.account.connectedApps")}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-hover"
            onSelect={() => void useAuth.getState().logout()}
          >
            {t("collab.auth.account.logout")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {appsOpen ? <ConnectedAppsDialog onClose={() => setAppsOpen(false)} /> : null}
    </>
  );
}
