"use client";

import { useEffect, useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { FolderPicker, useFinderData } from "@/components/finder/MobileFinder";
import { useWorkspace, type Card } from "@/state/workspace";
import { TEXT_ALIGNS, textLook } from "@/state/textLook";
import { notifyCanvasMoveFailed } from "@/state/canvasEdit";
import { useT } from "@/i18n/Provider";
import { layout } from "@/design/tokens";
import { dockSlotRef } from "./dockSlot";
import { linkUrl, reconcileMobileOperation, useMobileCanvas } from "./mobileCanvas";
import { useVisualViewport } from "./useVisualViewport";
import { MobileLinkEditor } from "./MobileLinkEditor";
import { MobileResizeControls } from "./MobileResizeControls";
import { resizeCardDimensions } from "./cardSizing";
import { isConnectableCard } from "./connectors/geometry";
import styles from "./mobileCanvas.module.css";
import controlStyles from "./canvasControls.module.css";
import { mobileHistoryKey, useMobileHistory } from "./useMobileHistory";

export function MobileCardControls({ compact, actions }: { compact: boolean; actions?: ReactNode }) {
  const t = useT();
  const viewport = useVisualViewport();
  const keyboardInset = viewport ? Math.max(0, window.innerHeight - viewport.top - viewport.height) : 0;
  const card = useWorkspace((s) => s.selectedIds.length === 1 ? s.cards.find((c) => c.id === s.selectedIds[0]) : undefined);
  const operation = useMobileCanvas((s) => s.operation);
  const close = useMobileCanvas((s) => s.close);
  useMobileHistory(operation.kind === "connect" || operation.kind === "resize" ? mobileHistoryKey(operation) : null);
  useEffect(() => {
    if (operation.kind !== "connect" && operation.kind !== "resize") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation(); close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [operation.kind, close]);
  // finder-folders N10: 카드 메뉴 「다른 캔버스로 옮기기」 — 고르는 동안 열린 캔버스 고르기 화면.
  const [pickingCanvas, setPickingCanvas] = useState(false);
  useEffect(() => {
    reconcileMobileOperation();
    return useWorkspace.subscribe(reconcileMobileOperation);
  }, []);
  if (!card) return null;
  const url = linkUrl(card);
  return <>
    <div ref={dockSlotRef} className={styles.actions} data-compact={compact} data-mobile-card-controls data-canvas-control="dock" role="toolbar" aria-label={t("workspace.mobile.actions")}
      style={{ bottom: `calc(${layout.dock.bottomMargin + keyboardInset}px + env(safe-area-inset-bottom, 0px))` }}>
      {operation.kind === "connect" ? <>
        <p role="status" className={styles.hint}>{t("workspace.mobile.connectHint")}</p>
        <button type="button" onClick={close}>{t("workspace.mobile.cancel")}</button>
      </> : operation.kind === "resize" ? <>
        <MobileResizeControls card={card} apply={next => resizeCardDimensions(card.id, next)} close={close} />
      </> : compact ? <>
        {/* 폰: 자주 쓰는 것만 꺼내 두고 나머지는 ⋯ 안에 둔다. 고르기는 빈 곳을 눌러 푼다. */}
        {actions}
        {url !== null
          ? url && <a href={url} target="_blank" rel="noopener noreferrer">{t("workspace.mobile.open")}</a>
          : card.kind === "photo" && <button type="button" onClick={() => useWorkspace.getState().setExpandedCard(card.id, "edit")}>{t("workspace.mobile.edit")}</button>}
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild>
            <button type="button" aria-label={t("workspace.mobile.more")} className="text-xl">⋯</button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content side="top" align="end" sideOffset={10} collisionPadding={12} className={controlStyles.moreMenu}>
              {url !== null && (
                <MenuItem onSelect={() => useMobileCanvas.getState().editLink(card.id)}>{t("workspace.mobile.editLink")}</MenuItem>
              )}
              {card.kind === "textbox" && <>
                {TEXT_ALIGNS.filter((align) => align !== textLook(card).textAlign).map((align) => (
                  <MenuItem key={align} onSelect={() => useWorkspace.getState().setTextLook(card.id, { textAlign: align })}>
                    {t(`workspace.textbox.align.${align}`)}
                  </MenuItem>
                ))}
                <MenuItem onSelect={() => useWorkspace.getState().setTextLook(card.id, { textPaper: otherPaper(card) })}>
                  {t(`workspace.textbox.paper.${otherPaper(card)}`)}
                </MenuItem>
              </>}
              {isConnectableCard(card) && (
                <MenuItem onSelect={() => useMobileCanvas.getState().connect(card.id)}>{t("workspace.mobile.connect")}</MenuItem>
              )}
              <MenuItem data-move-to-canvas onSelect={() => setPickingCanvas(true)}>{t("workspace.mobile.moveToCanvas")}</MenuItem>
              <MenuItem onSelect={() => useMobileCanvas.getState().resize(card.id)}>{t("workspace.mobile.resize")}</MenuItem>
              <MenuItem data-card-delete onSelect={() => useWorkspace.getState().removeSelected([card.id])}>{t("workspace.mobile.delete")}</MenuItem>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </> : <>
        {actions}
        {url !== null ? <>
          {url && <a href={url} target="_blank" rel="noopener noreferrer">{t("workspace.mobile.open")}</a>}
          <button type="button" onClick={() => useMobileCanvas.getState().editLink(card.id)}>{t("workspace.mobile.editLink")}</button>
        </> : card.kind === "photo" || (card.kind === "text" && !compact) ? <button type="button" onClick={() => useWorkspace.getState().setExpandedCard(card.id, "edit")}>{t("workspace.mobile.edit")}</button> : null}
        {isConnectableCard(card) && <button type="button" onClick={() => useMobileCanvas.getState().connect(card.id)}>{t("workspace.mobile.connect")}</button>}
        <button type="button" data-move-to-canvas onClick={() => setPickingCanvas(true)}>{t("workspace.mobile.moveToCanvas")}</button>
        <button type="button" onClick={() => useMobileCanvas.getState().resize(card.id)}>{t("workspace.mobile.resize")}</button>
        <button type="button" onClick={() => { close(); useWorkspace.getState().clearSelection(); }}>{t("workspace.mobile.clear")}</button>
      </>}
    </div>
    {operation.kind === "link" && <MobileLinkEditor key={operation.token} operation={operation} />}
    {pickingCanvas && <CanvasPicker cardId={card.id} onDone={() => setPickingCanvas(false)} />}
  </>;
}

const otherPaper = (card: Card) => (textLook(card).textPaper === "none" ? "white" : "none");

function MenuItem({ children, ...props }: DropdownMenu.DropdownMenuItemProps) {
  return (
    <DropdownMenu.Item {...props} className="flex min-h-11 cursor-pointer items-center rounded-lg px-3 text-[15px] text-text outline-none data-[highlighted]:bg-[color:var(--color-hover)]">
      {children}
    </DropdownMenu.Item>
  );
}

/** 카드를 보낼 캔버스를 고른다. 지금 캔버스가 든 폴더에서 시작한다. 옮기기는 끌어 놓기(N8)와 같은 길이다. */
function CanvasPicker({ cardId, onDone }: { cardId: string; onDone: () => void }) {
  const data = useFinderData();
  const currentBoardId = useWorkspace((s) => s.currentBoardId);
  const start = data.boards.find((b) => b.id === currentBoardId)?.folderId ?? null;
  return (
    <FolderPicker
      mode="canvas"
      data={data}
      currentBoardId={currentBoardId}
      start={start}
      onCancel={onDone}
      onPickCanvas={(boardId) => {
        onDone();
        // moss/140: 실패는 삼키지 않는다 — 알리고 카드는 출발에 남는다.
        // 도착을 못 열면 moveCardsToCanvas 가 알리고 false 를 준다. 그 밖에 던진 것도 알린다.
        void useWorkspace.getState().moveCardsToCanvas([cardId], boardId).catch((err: unknown) => {
          console.warn("[CanvasPicker] 옮기기 실패", err);
          notifyCanvasMoveFailed();
        });
      }}
    />
  );
}
