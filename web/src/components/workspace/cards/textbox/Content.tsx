"use client";

import { useLayoutEffect, useRef } from "react";
import {
  TEXTBOX_PADDING_X,
  textboxFontPx,
  useWorkspace,
} from "@/state/workspace";
import { textLook } from "@/state/textLook";
import { useT } from "@/i18n/Provider";
import { useAutoFocusOnEdit } from "../_shared/useAutoFocusOnEdit";
import type { CardContentProps } from "../_shared/types";
import { TextStyleToolbar } from "./TextStyleToolbar";
import { useImeSafeBlur } from "../../ime";
import { TEXT_DEFAULT_COLOR, TEXTBOX_AUTO_MAX_WIDTH } from "./style";

/* ─────────────────────────────────────────────────────────────
 * FEAT-text-tool — 캔버스 위 평문 텍스트(textbox).
 *
 * 흰 종이가 기본이고, textPaper가 "none"이면 글자만 그린다. 편집 시 <textarea>(자동 높이), 비편집 시
 * white-space: pre-wrap 텍스트. 자동 폭이면 숨은 span으로 내용 폭을 재서
 * store의 width 캐시를 갱신한다(§5). 고정 폭이면 지정 폭에서 줄바꿈한다.
 *
 * 빈 채로 편집을 끝내면 휴지통 없이 즉시 삭제한다(AC-6) — onCommitEdit 대신
 * hardDeleteNote. 되돌리기 대상도 아니다(§2).
 * ───────────────────────────────────────────────────────────── */

export function TextboxCardContent({
  card,
  editing,
  onChange,
  onCommitEdit,
}: CardContentProps) {
  const t = useT();
  const setTextMeasuredWidth = useWorkspace((s) => s.setTextMeasuredWidth);
  const hardDeleteNote = useWorkspace((s) => s.hardDeleteNote);
  const isOnlySelected = useWorkspace(
    (s) => s.selectedIds.length === 1 && s.selectedIds[0] === card.id,
  );

  const { textAlign, textPaper } = textLook(card);
  const plain = textPaper === "none";
  const sizePx = textboxFontPx(card);
  // 새 텍스트 칸의 최소 높이(220×130). 옛 텍스트는 없다 — 내용 높이 그대로.
  const minHeight = card.minHeight;
  const color = card.color ?? TEXT_DEFAULT_COLOR;
  const autoWidth = card.autoWidth !== false;
  // 손잡이로 높이를 정한 텍스트 — 칸 높이를 채우고 넘친 글은 안에서 스크롤한다.
  const fixedHeight = card.fixedHeight === true;

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);

  useAutoFocusOnEdit(textareaRef, editing);

  // 자동 폭 측정 — 한 줄로 그린 숨은 span의 폭 + 좌우 여백이 카드 폭.
  // 월드 레이어 안이라 getBoundingClientRect는 scale이 곱해진다 → offsetWidth
  // (레이아웃 px, transform 무관)로 월드 폭을 잰다. 웹폰트 로드 후 한 번 더 재측정.
  useLayoutEffect(() => {
    if (!autoWidth) return;
    const measure = () => {
      const span = measureRef.current;
      if (!span) return;
      const w = Math.ceil(span.offsetWidth) + TEXTBOX_PADDING_X * 2;
      setTextMeasuredWidth(card.id, Math.min(w, TEXTBOX_AUTO_MAX_WIDTH));
    };
    measure();
    let cancelled = false;
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts?.ready) {
      void fonts.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [autoWidth, card.content, card.id, sizePx, setTextMeasuredWidth]);

  // 편집 중 자동 높이 — 내용 높이에 맞춘다(§5 "height는 저장하지 않음").
  useLayoutEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [editing, card.content, card.width, sizePx, autoWidth]);

  const commit = () => {
    if (card.content.trim() === "") {
      hardDeleteNote(card.id);
      return;
    }
    onCommitEdit();
  };
  // 한글 조합 중 blur면 확정된 글자로 저장한다(T11) — 비어 보여 카드가 지워지는 일도 막는다.
  const onTextBlur = useImeSafeBlur<HTMLTextAreaElement>(() => commit());

  const textStyle: React.CSSProperties = {
    fontSize: sizePx,
    lineHeight: 1.3,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    color,
    textAlign,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: "var(--font-sans)",
  };

  return (
    <div
      // spec/card-faces.md: T는 흰 카드에 굵은 글씨 — 첫 화면 카드와 같은 모양.
      className={fixedHeight ? "relative flex h-full w-full flex-col" : "relative w-full"}
      style={{
        ...(minHeight !== undefined && !fixedHeight ? { minHeight } : {}),
        padding: `12px ${TEXTBOX_PADDING_X}px`,
        borderRadius: 6,
        ...(plain ? {} : { background: "var(--color-card-base)", boxShadow: "var(--shadow-card)" }),
      }}
      data-textbox-root
      data-text-paper={textPaper}
    >
      {/* 자동 폭 측정용 — 화면 밖, 같은 폰트·줄바꿈 없음. */}
      {autoWidth && (
        <span
          ref={measureRef}
          aria-hidden="true"
          style={{
            ...textStyle,
            position: "absolute",
            left: -99999,
            top: 0,
            whiteSpace: "pre",
            visibility: "hidden",
            pointerEvents: "none",
          }}
        >
          {card.content || " "}
        </span>
      )}

      <div className={fixedHeight ? "min-h-0 flex-1 overflow-y-auto" : undefined}>
        {editing ? (
          <textarea
            ref={textareaRef}
            data-textbox-input
            aria-label={t("workspace.textbox.inputLabel")}
            value={card.content}
            wrap="soft"
            onChange={(e) => onChange(e.target.value)}
            onBlur={onTextBlur}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                commit();
              }
            }}
            className="block w-full resize-none border-none bg-transparent p-0 outline-none"
            style={{
              ...textStyle,
              overflow: "hidden",
              ...(minHeight !== undefined && !fixedHeight ? { minHeight: Math.max(0, minHeight - 24) } : {}),
            }}
          />
        ) : (
          <div
            data-textbox-text
            style={{ ...textStyle, minHeight: `${Math.round(sizePx * 1.3)}px` }}
          >
            {card.content}
        </div>
      )}
      </div>

      {isOnlySelected && !editing && <TextStyleToolbar card={card} />}
    </div>
  );
}
