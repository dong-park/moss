"use client";

import { useState, useSyncExternalStore } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useT } from "@/i18n/Provider";
import { useAuth } from "@/state/auth";
import { MemberAvatar } from "@/components/share/MemberAvatar";
import { ConnectedAppsDialog } from "@/components/auth/ConnectedAppsDialog";
import {
  isMossDesktopHost,
  MOSS_OPEN_DESKTOP_SETTINGS_EVENT,
} from "@/components/workspace/desktopHost";

const noopSubscribe = () => () => {};
const getServerFalse = () => false;

/**
 * 우상단 계정 아이콘 → 이름 + (데스크톱 앱 설정) + 연결된 앱 + 로그아웃 메뉴 (spec/logout.md).
 * 확인 창은 없다 — 로그아웃해도 이 기기의 보드는 남고, 공유 연결은 CollabSession이 끊는다.
 */
export function AccountMenu() {
  const t = useT();
  const user = useAuth((s) => s.user);
  const [appsOpen, setAppsOpen] = useState(false);
  const isDesktopHost = useSyncExternalStore(
    noopSubscribe,
    isMossDesktopHost,
    getServerFalse,
  );
  if (!user) return null;

  return (
    <>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-account-menu=""
          aria-label={t("collab.auth.account.menu")}
          className="flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-full"
        >
          <MemberAvatar member={user} monochrome className="h-[28px] w-[28px] text-[11.5px]" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-[var(--z-panel)] w-[200px] rounded-[10px] border border-border bg-white p-1 shadow-modal"
        >
          <div className="flex items-center gap-2 px-2.5 py-2 text-[13px] font-semibold text-text">
            <MemberAvatar member={user} monochrome className="h-[20px] w-[20px] flex-none text-[10px]" />
            <span className="truncate">{user.name.trim() || "?"}</span>
          </div>
          <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
          {isDesktopHost ? (
            <DropdownMenu.Item
              className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-hover"
              onSelect={() => {
                window.dispatchEvent(new CustomEvent(MOSS_OPEN_DESKTOP_SETTINGS_EVENT));
              }}
            >
              <span>{t("workspace.desktopSettings.button")}</span>
              <span className="text-[11px] text-[#8e8e93]">⌘,</span>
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
