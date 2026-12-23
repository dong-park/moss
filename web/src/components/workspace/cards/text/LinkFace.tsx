"use client";

import { useT } from "@/i18n/Provider";
import type { MemoFace } from "@/state/memoFace";
import { closeLinkEdit, editLinkMemo, openLinkEdit, retryLinkPreview, useLinkEdit, useLinkPreviewStatus } from "../../linkMemo";
import { useTouchControls } from "../../useTouchControls";
import { LinkFields } from "./LinkFields";
import { LinkPreviewAction } from "./LinkPreviewAction";

export function LinkFace({ cardId, face }: { cardId: string; face: Extract<MemoFace, { t: "link" }> }) {
  const t = useT();
  const mobile = useTouchControls();
  const preview = useLinkPreviewStatus((s) => s.byCard[cardId]);
  const status = preview?.url === face.url ? preview.status : null;
  const editing = useLinkEdit((s) => s.id === cardId) && !mobile;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div className="moss-card-face" data-memo-face="link">
      <div className="card face link">
        <small><span className="fav" style={{ background: "var(--color-text-muted)" }}>{face.site[0]?.toUpperCase()}</span>{face.site}</small>
        {editing ? (
          <LinkFields
            autoFocus
            initialUrl={face.url}
            // 제목이 없으면 memoFace가 주소를 제목으로 준다 — 칸은 비워 둔다.
            initialTitle={face.title === face.url ? "" : face.title}
            onSave={(url, title) => {
              if (!editLinkMemo(cardId, url, title)) return false;
              closeLinkEdit();
              return true;
            }}
            onLeave={closeLinkEdit}
          />
        ) : (
          <>
            <p>{face.title}</p>
            {!mobile && (
              <button
                type="button"
                className="link-edit"
                data-link-input
                aria-label={t("workspace.tool.linkEdit")}
                title={`${t("workspace.tool.linkEdit")} (⌘E)`}
                onMouseDown={stop}
                onPointerDown={stop}
                onDoubleClick={stop}
                onClick={(e) => {
                  e.stopPropagation();
                  openLinkEdit(cardId);
                }}
              >
                ✎
              </button>
            )}
            {status === "loading" && <small role="status">{t("reviewGuidance.link.loading")}</small>}
            {status === "failed" && <div onKeyDown={stop} onMouseDown={stop} onPointerDown={stop} onClick={stop} onDoubleClick={stop}>
              <small role="status">{t("reviewGuidance.link.failed")}</small>
              <button type="button" className="min-h-8 rounded px-2 text-xs underline" onClick={() => retryLinkPreview(cardId)}>{t("reviewGuidance.link.retry")}</button>
            </div>}
            <LinkPreviewAction cardId={cardId} url={face.url} title={face.title} />
          </>
        )}
      </div>
    </div>
  );
}
