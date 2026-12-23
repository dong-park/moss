"use client";

import { useWorkspace, type Card } from "@/state/workspace";
import type { MemoTitleAlign, TextSize } from "@/state/db/schema";
import { canEditCanvas } from "@/state/canvasEdit";
import { useShare } from "@/state/share/store";
import { useT } from "@/i18n/Provider";
import { isMemoColor, MEMO_COLORS, MEMO_DEFAULT_TINT, type MemoColor } from "../../memoVariety";
import { useCompactControls } from "../../useCompactControls";
import { memoFace } from "./face";

/* ─────────────────────────────────────────────────────────────
 * moss/250 — 메모 한 장을 고르면 카드 위에 뜨는 정렬·크기·색 막대.
 *
 * 생김새는 글상자 막대(TextStyleToolbar)를 따른다. 메모 카드는 overflow 를 자르므로
 * 카드 안이 아니라 카드 옆(같은 월드 레이어)에 그린다. 카드의 가로 가운데에 맞추고,
 * 기울지 않는다 — 기운 카드도 바깥 상자의 가로 가운데는 카드 가운데와 같다.
 *
 * 뜨는 때: 이 메모만 골랐고, 제목을 고치는 중이 아니고, 종이 앞면(링크·체크리스트·색인
 * 앞면 아님)이고, 이 캔버스를 고칠 수 있고, 폰의 좁은 화면이 아닐 때.
 * ───────────────────────────────────────────────────────────── */

const ALIGNS: MemoTitleAlign[] = ["topLeft", "center", "topRight"];
const SIZES: TextSize[] = ["s", "m", "l", "xl"];
/** 우클릭 「색」 메뉴와 같은 5색, 같은 순서. */
const COLORS: { id: MemoColor | null; swatch: string }[] = [
  { id: null, swatch: MEMO_DEFAULT_TINT },
  ...(Object.keys(MEMO_COLORS) as MemoColor[]).map((id) => ({ id, swatch: MEMO_COLORS[id] })),
];
/** 막대 아래 끝과 카드 위 끝 사이. 기운 카드의 모서리(2~3px)보다 넉넉하다. */
export const MEMO_TOOLBAR_GAP = 10;

/** 이 카드에 막대를 띄울지 — 선택·편집·캔버스 권한·화면 폭을 구독한다. */
export function useMemoToolbarVisible(card: Card): boolean {
  const isOnlySelected = useWorkspace(
    (s) => s.selectedIds.length === 1 && s.selectedIds[0] === card.id,
  );
  const busy = useWorkspace(
    (s) => s.editingId === card.id || s.penMode || s.heldTool !== null || s.draggingId === card.id,
  );
  const boardId = useWorkspace((s) => s.currentBoardId);
  // 공유 정보가 바뀌면 다시 그린다 — 판정은 canEditCanvas 한 곳이 한다.
  useShare((s) => (boardId ? s.byBoard[boardId] : undefined));
  const compact = useCompactControls();
  if (card.kind !== "text" || !isOnlySelected || busy || compact) return false;
  if (!canEditCanvas(boardId)) return false;
  return memoFace(card.content).t === "paper";
}

export function MemoStyleToolbarLayer({ card }: { card: Card }) {
  const visible = useMemoToolbarVisible(card);
  if (!visible) return null;
  return <MemoStyleToolbar card={card} top={card.y} centerX={card.x + card.width / 2} />;
}

function AlignIcon({ align }: { align: MemoTitleAlign }) {
  // 16칸 상자 안에 짧은 두 줄 — 줄이 놓인 자리가 제목 자리다.
  const lines =
    align === "center"
      ? [[4, 12, 6.5], [5.5, 10.5, 9.5]]
      : align === "topRight"
        ? [[6, 13, 4], [8.5, 13, 7]]
        : [[3, 10, 4], [3, 7.5, 7]];
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      {lines.map(([x1, x2, y]) => (
        <line key={`${x1}-${y}`} x1={x1} x2={x2} y1={y} y2={y} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      ))}
    </svg>
  );
}

export function MemoStyleToolbar({
  card,
  top,
  centerX,
}: {
  card: Card;
  top: number;
  centerX: number;
}) {
  const t = useT();
  const setMemoTitleStyle = useWorkspace((s) => s.setMemoTitleStyle);
  const setMemoColor = useWorkspace((s) => s.setMemoColor);
  const activeAlign = card.titleAlign ?? "topLeft";
  const activeSize = card.titleSize ?? "m";
  const activeColor = isMemoColor(card.color) ? card.color : null;

  const sep = <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />;
  const btn = (active: boolean) =>
    [
      "flex h-6 min-w-7 cursor-pointer items-center justify-center rounded-md px-1 text-[12px] font-semibold transition-colors",
      active ? "bg-panel text-text" : "text-text-soft hover:bg-panel hover:text-text",
    ].join(" ");

  return (
    <div
      role="toolbar"
      aria-label={t("workspace.memoToolbar.label")}
      data-memo-toolbar
      data-memo-toolbar-for={card.id}
      // 캔버스로 번지면 선택이 풀리거나 고르기 상자가 생긴다 — 막대 조작은 클릭 전용이다.
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="absolute z-[45] flex w-max items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-bg px-1.5 py-1 shadow-card"
      style={{
        left: centerX,
        top: top - MEMO_TOOLBAR_GAP,
        transform: "translate(-50%, -100%)",
      }}
    >
      {ALIGNS.map((align) => (
        <button
          key={align}
          type="button"
          data-memo-align={align}
          aria-label={t(`workspace.memoToolbar.align.${align}`)}
          aria-pressed={activeAlign === align}
          onClick={() => setMemoTitleStyle(card.id, { titleAlign: align })}
          className={btn(activeAlign === align)}
        >
          <AlignIcon align={align} />
        </button>
      ))}
      {sep}
      {SIZES.map((size) => (
        <button
          key={size}
          type="button"
          data-memo-size={size}
          aria-label={t(`workspace.memoToolbar.size.${size}`)}
          aria-pressed={activeSize === size}
          onClick={() => setMemoTitleStyle(card.id, { titleSize: size })}
          className={btn(activeSize === size)}
        >
          {size.toUpperCase()}
        </button>
      ))}
      {sep}
      {COLORS.map((c) => (
        <button
          key={c.id ?? "default"}
          type="button"
          data-memo-toolbar-color={c.id ?? "default"}
          aria-label={t(c.id ? `workspace.memoColor.${c.id}` : "workspace.memoColor.default")}
          aria-pressed={activeColor === c.id}
          onClick={() => setMemoColor([card.id], c.id)}
          className={[
            "mx-0.5 h-5 w-5 cursor-pointer rounded-full border transition-transform",
            activeColor === c.id ? "scale-110 border-text" : "border-border hover:scale-105",
          ].join(" ")}
          style={{ background: c.swatch }}
        />
      ))}
    </div>
  );
}
