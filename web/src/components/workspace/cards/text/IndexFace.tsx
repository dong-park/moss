"use client";

import { useRef } from "react";
import { useT } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { INDEX_HEIGHT } from "@/state/indexContent";
import { isCommitEnter, useImeSafeBlur } from "../../ime";
import { isMemoColor, type MemoColor } from "../../memoVariety";
import { isFocusInSameCard } from "../_shared/memoTitleFocus";
import { useAutoFocusOnEdit } from "../_shared/useAutoFocusOnEdit";

/**
 * moss/070 인덱스 메모지 색. 저장 값은 메모 색 이름 그대로다(MEMO_COLORS 키) — 내보내기·옛 앱은
 * 메모 색으로 읽는다. 인덱스는 작아서 메모 종이보다 진한 색으로 칠한다. 기본(색 없음)은 노랑.
 */
export const INDEX_COLORS: Record<MemoColor | "default", string> = {
  default: "#f6d77a",
  pink: "#f6b0a3",
  blue: "#a9cff0",
  lime: "#bfe3a9",
  purple: "#d3c1ee",
};

export function indexColor(color: string | undefined): string {
  return isMemoColor(color) ? INDEX_COLORS[color] : INDEX_COLORS.default;
}

/** 오른쪽 끝을 뾰족하게 깎은 책갈피 모양. 그림 s6 ⑬. */
const BOOKMARK_CLIP = "polygon(0 0, calc(100% - 12px) 0, 100% 50%, calc(100% - 12px) 100%, 0 100%)";

/** 책갈피 모양만 그린다 — 앞면과 도크 끌기 미리보기가 같이 쓴다. */
export function IndexTab({
  color,
  width,
  children,
}: {
  color: string | undefined;
  width?: number;
  children?: React.ReactNode;
}) {
  return (
    <div
      data-index-tab=""
      className="relative flex items-center"
      style={{
        ["--index-color" as string]: indexColor(color),
        width: width ?? "100%",
        height: INDEX_HEIGHT,
        background: "var(--index-color)",
        clipPath: BOOKMARK_CLIP,
        // 왼쪽 띠 — 책갈피를 판에 붙인 자리. 같은 색을 조금 어둡게.
        boxShadow: "inset 5px 0 0 rgba(0,0,0,0.12), inset 0 -1px 0 rgba(0,0,0,0.08)",
        padding: "0 18px 0 12px",
      }}
    >
      {children}
    </div>
  );
}

/**
 * 인덱스 메모지 앞면 — 130×34 책갈피, 글은 제목 한 줄뿐이다(줄바꿈 없음).
 * 도크에서 막 만든 카드는 편집 상태로 와서 제목 칸에 포커스가 박힌다.
 * 더블클릭도 메모 창을 열지 않고 이 칸을 다시 연다(DraggableCard).
 */
export function IndexFace({
  card,
  editing,
  onCommitEdit,
}: {
  card: Card;
  editing: boolean;
  onCommitEdit: () => void;
}) {
  const t = useT();
  const setTitle = useWorkspace((s) => s.setTitle);
  const commitTitle = useWorkspace((s) => s.commitTitle);
  const inputRef = useRef<HTMLInputElement>(null);
  useAutoFocusOnEdit(inputRef, editing);

  const finish = () => {
    commitTitle(card.id);
    onCommitEdit();
  };
  const handleBlur = useImeSafeBlur<HTMLInputElement>((e) => {
    if (!editing || isFocusInSameCard(e.relatedTarget, card.id)) return;
    finish();
  });

  const title = card.title ?? "";
  const text: React.CSSProperties = {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: `${INDEX_HEIGHT}px`,
    color: "rgba(40,32,20,0.88)",
  };
  return (
    <div data-memo-face="index" style={{ height: INDEX_HEIGHT }}>
      <IndexTab color={card.color}>
        {editing ? (
          <input
            ref={inputRef}
            type="text"
            data-memo-title-input
            aria-label={t("workspace.tool.indexTitle")}
            placeholder={t("workspace.tool.indexPlaceholder")}
            className="w-full min-w-0 border-none bg-transparent p-0 outline-none placeholder:text-[rgba(40,32,20,0.4)] focus-visible:outline-none"
            style={text}
            value={title}
            onChange={(e) => setTitle(card.id, e.target.value)}
            onBlur={handleBlur}
            onKeyDown={(e) => {
              if (isCommitEnter(e) || e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                finish();
              }
            }}
          />
        ) : (
          <span
            className="block min-w-0 select-none overflow-hidden text-ellipsis whitespace-nowrap"
            style={{ ...text, opacity: title ? 1 : 0.45 }}
          >
            {title || t("workspace.tool.indexPlaceholder")}
          </span>
        )}
      </IndexTab>
    </div>
  );
}
