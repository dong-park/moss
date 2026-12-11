"use client";

import { useEffect } from "react";
import { useT } from "@/i18n/Provider";
import { fillLinkMemo } from "../../linkMemo";
import { useTouchControls } from "../../useTouchControls";
import { useMobileCanvas } from "../../mobileCanvas";
import { LinkFields } from "./LinkFields";

/**
 * 빈 링크 카드 앞면 (spec/card-faces.md) — 도크 링크 버튼이 만든다. 카드 안 주소 칸에 주소를,
 * 그 아래 제목 칸에 제목(비워도 된다)을 넣고 Enter면 링크 앞면이 된다. http·https·mailto가 아니면 안내만 띄운다.
 * 주소 없이 나가도 카드는 남는다 — 빈 메모와 같다.
 */
export function LinkInputFace({ cardId, editing, onCommitEdit }: { cardId: string; editing: boolean; onCommitEdit: () => void }) {
  const t = useT();
  const mobile = useTouchControls();
  // 도크에서 막 만든 카드는 편집 상태로 온다 — 바로 붙여넣게 포커스.
  useEffect(() => {
    if (!editing) return;
    if (mobile) { useMobileCanvas.getState().editLink(cardId); onCommitEdit(); }
  }, [editing, mobile, cardId, onCommitEdit]);

  if (mobile) return (
    <div className="moss-card-face" data-memo-face="linkEmpty">
      <div className="card face link"><small>{t("workspace.tool.link")}</small><p>{t("workspace.mobile.linkEmpty")}</p></div>
    </div>
  );

  return (
    <div className="moss-card-face" data-memo-face="linkEmpty">
      <div className="card face link">
        <small>
          <span className="fav" style={{ background: "#c9c5bc" }} />
          {t("workspace.tool.link")}
        </small>
        <LinkFields
          autoFocus={editing}
          onSave={(url, title) => {
            if (!fillLinkMemo(cardId, url, title)) return false;
            onCommitEdit();
            return true;
          }}
          onLeave={() => {
            if (editing) onCommitEdit();
          }}
        />
      </div>
    </div>
  );
}
