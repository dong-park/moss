"use client";

import { useState } from "react";
import {
  TEXT_PX_MAX,
  TEXT_PX_MIN,
  TEXT_SIZE_PX,
  clampTextPx,
  textboxFontPx,
  useWorkspace,
  type Card,
} from "@/state/workspace";
import type { TextAlign, TextPaper, TextSize } from "@/state/db/schema";
import { TEXT_ALIGNS, textLook } from "@/state/textLook";
import { useT } from "@/i18n/Provider";
import { isCommitEnter } from "../../ime";
import { TEXT_COLOR_PRESETS, TEXT_DEFAULT_COLOR } from "./style";

const SIZES: TextSize[] = ["s", "m", "l", "xl"];
const PAPERS: TextPaper[] = ["none", "white"];
const ALIGN_LINES: Record<TextAlign, [number, number][]> = {
  left: [[2, 14], [2, 9], [2, 12]],
  center: [[2, 14], [4.5, 11.5], [3, 13]],
  right: [[2, 14], [7, 14], [4, 14]],
};

function AlignIcon({ align }: { align: TextAlign }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      {ALIGN_LINES[align].map(([x1, x2], i) => (
        <line key={i} x1={x1} x2={x2} y1={4 + i * 4} y2={4 + i * 4} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      ))}
    </svg>
  );
}

const lookButton = (active: boolean) =>
  [
    "flex h-6 min-w-7 cursor-pointer items-center justify-center rounded-md px-1.5 text-[12px] font-semibold transition-colors",
    active ? "bg-panel text-text" : "text-text-soft hover:bg-panel hover:text-text",
  ].join(" ");

/**
 * FEAT-text-tool §6: 선택된 textbox 위에 뜨는 크기·정렬·배경·색 툴바.
 *
 * 카드 안쪽(Content 루트)에 absolute로 얹는다 — DraggableCard가 textbox만
 * overflow:visible이라 카드 위로 삐져나와도 잘리지 않는다.
 * mousedown을 멈춰 드래그/선택 해제로 번지지 않게 한다(툴바 조작은 클릭 전용).
 */
export function TextStyleToolbar({ card }: { card: Card }) {
  const t = useT();
  const setTextStyle = useWorkspace((s) => s.setTextStyle);
  const setTextLook = useWorkspace((s) => s.setTextLook);
  const look = textLook(card);
  const fontPx = textboxFontPx(card);
  // 단계 표시는 지금 px가 그 단계 값과 같을 때만 켠다 — 12px처럼 사이 값이면 다 꺼진다.
  const activeSize = card.textSizePx === undefined
    ? (card.textSize ?? "m")
    : SIZES.find((size) => TEXT_SIZE_PX[size] === fontPx);
  const activeColor = card.color ?? TEXT_DEFAULT_COLOR;
  // 치는 중인 값만 따로 쥔다(null이면 지금 px). Enter·blur 때 8~120으로 맞춰 저장한다
  // — 치는 도중 "1"이 8로 튀지 않게.
  const [draft, setDraft] = useState<string | null>(null);
  const commitPx = () => {
    if (draft === null) return;
    setDraft(null);
    const px = clampTextPx(Number(draft));
    if (draft.trim() === "" || px === undefined) return;
    if (px !== card.textSizePx) setTextStyle(card.id, { textSizePx: px });
  };

  return (
    <div
      role="toolbar"
      aria-label={t("workspace.textbox.toolbar.label")}
      data-textbox-toolbar
      // preventDefault: 툴바 클릭이 textarea 포커스를 빼앗아 편집이 끝나지 않게.
      // stopPropagation: 카드 드래그/선택 해제로 번지지 않게.
      onMouseDown={(e) => {
        // px 칸은 포커스를 받아야 칠 수 있다.
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="absolute -top-10 left-0 z-[32] flex w-max items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-bg px-1.5 py-1 shadow-card"
    >
      {SIZES.map((size) => (
        <button
          key={size}
          type="button"
          aria-label={t(`workspace.textbox.size.${size}`)}
          aria-pressed={activeSize === size}
          onClick={() => setTextStyle(card.id, { textSize: size })}
          className={[
            "flex h-6 w-7 cursor-pointer items-center justify-center rounded-md text-[12px] font-semibold transition-colors",
            activeSize === size
              ? "bg-panel text-text"
              : "text-text-soft hover:bg-panel hover:text-text",
          ].join(" ")}
          style={{ fontSize: Math.min(12, TEXT_SIZE_PX[size] * 0.5) }}
        >
          {size.toUpperCase()}
        </button>
      ))}

      <label className="ml-1 flex shrink-0 items-center gap-1.5 pr-1 text-[11px] text-text-soft">
        <input
          type="number"
          inputMode="numeric"
          min={TEXT_PX_MIN}
          max={TEXT_PX_MAX}
          step={1}
          aria-label={t("workspace.textbox.size.px")}
          data-textbox-px
          // 전역 *:focus-visible 링(2px, 바깥 2px)이 옆 "px" 글자를 덮어서 끈다 — 테두리·ring으로 대신 보인다.
          style={{ outline: "none" }}
          value={draft ?? String(fontPx)}
          onChange={(e) => setDraft(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={commitPx}
          onKeyDown={(e) => {
            // 캔버스 단축키(삭제·되돌리기 등)로 번지지 않게.
            e.stopPropagation();
            if (isCommitEnter(e)) {
              e.preventDefault();
              commitPx();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(null);
            }
          }}
          className="h-6 w-11 shrink-0 rounded-md border border-border bg-bg px-1.5 text-right text-[12px] text-text outline-none focus:border-text focus-visible:ring-1 focus-visible:ring-text [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        px
      </label>

      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />

      {TEXT_ALIGNS.map((align) => (
        <button
          key={align}
          type="button"
          aria-label={t(`workspace.textbox.align.${align}`)}
          aria-pressed={look.textAlign === align}
          onClick={() => setTextLook(card.id, { textAlign: align })}
          className={lookButton(look.textAlign === align)}
        >
          <AlignIcon align={align} />
        </button>
      ))}

      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />

      {PAPERS.map((paper) => (
        <button
          key={paper}
          type="button"
          aria-pressed={look.textPaper === paper}
          onClick={() => setTextLook(card.id, { textPaper: paper })}
          className={lookButton(look.textPaper === paper)}
        >
          {t(`workspace.textbox.paper.${paper}`)}
        </button>
      ))}

      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />

      {TEXT_COLOR_PRESETS.map((preset) => (
        <button
          key={preset.key}
          type="button"
          aria-label={t(`workspace.textbox.color.${preset.key}`)}
          aria-pressed={activeColor === preset.value}
          onClick={() => setTextStyle(card.id, { color: preset.value })}
          className={[
            "h-5 w-5 cursor-pointer rounded-full border transition-transform",
            activeColor === preset.value
              ? "scale-110 border-text"
              : "border-border hover:scale-105",
          ].join(" ")}
          style={{ background: preset.value }}
        />
      ))}
    </div>
  );
}
