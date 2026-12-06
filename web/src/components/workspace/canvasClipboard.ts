/* ─────────────────────────────────────────────────────────────
 * 캔버스 카드 클립보드 — 고른 메모에 이미지 붙이기, ⌘C → ⌘V 카드 복제.
 *
 * - ⌘C: 고른 카드의 글을 시스템 클립보드에 text/plain으로 쓴다. 다른 앱에 붙이면 메모 글이
 *   붙고, 클립보드에 남아 있던 이미지가 다음 ⌘V에 다시 붙지 않는다. 고른 카드 스냅샷은
 *   이 탭 메모리에 둔다.
 * - ⌘V: 클립보드 글이 마지막 ⌘C 글과 같고 이미지가 없으면 그 카드를 24px씩 비켜 복제한다.
 *   붙여넣기 한 번이 되돌리기 1단계다.
 * - 이미지 ⌘V: 메모 1장만 골랐으면(편집 아님) 그 메모 끝에 이미지 블록을 붙인다.
 *   그 밖에는 호출부가 사진 카드를 만든다.
 * 입력칸에 포커스가 있으면 둘 다 기본 동작에 양보한다 — 호출부가 먼저 거른다.
 * ───────────────────────────────────────────────────────────── */

import { runAsUserAction, useWorkspace, type Card } from "@/state/workspace";
import { DROP_STACK_OFFSET_PX, storeImageBlock } from "./canvasCapture";

interface CardClip {
  boardId: string;
  cards: Card[];
  text: string;
  /** 이 복사로 붙여넣은 횟수 — 붙일 때마다 24px씩 더 비켜 놓는다. */
  pastes: number;
}

let clip: CardClip | null = null;

/** 시험용 — 탭 메모리의 복사본을 비운다. */
export function __resetCardClipForTest(): void {
  clip = null;
}

const normalize = (s: string) => s.replace(/\r\n?/g, "\n").trim();

/** 다른 앱에 붙일 카드 글. 제목이 있으면 첫 줄, 카드끼리는 빈 줄로 나눈다. */
export function cardsToPlainText(cards: readonly Card[]): string {
  return cards
    .map((c) => [c.title?.trim(), c.content.trim()].filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}

/** 화면에서 글을 끌어 고른 상태인가 — 그때 ⌘C는 그 글을 복사한다. */
function hasTextSelection(): boolean {
  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

/**
 * ⌘C — 고른 카드가 있으면 복사하고 true. 편집 중이거나 고른 카드가 없으면 false(기본 동작).
 */
export function handleCardCopy(e: ClipboardEvent): boolean {
  const s = useWorkspace.getState();
  if (s.editingId || s.expandedCardId || s.selectedIds.length === 0) return false;
  if (hasTextSelection()) return false;
  const picked = new Set(s.selectedIds);
  const cards = s.cards.filter((c) => picked.has(c.id));
  if (cards.length === 0) return false;
  const text = cardsToPlainText(cards);
  if (!e.clipboardData) return false;
  e.preventDefault();
  e.clipboardData.setData("text/plain", text);
  clip = { boardId: s.currentBoardId, cards: cards.map((c) => ({ ...c })), text: normalize(text), pastes: 0 };
  return true;
}

/**
 * ⌘V — 클립보드가 마지막 카드 복사 그대로면 복제하고 true. 다른 글이 들어 있거나
 * 다른 보드면 false(호출부의 다른 붙여넣기로 간다).
 */
export function pasteCopiedCards(clipboardText: string): boolean {
  if (!clip) return false;
  const s = useWorkspace.getState();
  if (clip.boardId !== s.currentBoardId) return false;
  if (normalize(clipboardText) !== clip.text) return false;
  const offset = DROP_STACK_OFFSET_PX * (clip.pastes + 1);
  const ids = runAsUserAction(() => s.duplicateCards(clip!.cards, offset, offset), { creates: true });
  if (ids.length === 0) return false;
  clip.pastes += 1;
  return true;
}

/** 이미지 ⌘V가 붙을 메모 — 메모(kind "text") 1장만 골랐고 편집 중이 아닐 때 그 id. */
export function imagePasteTarget(): string | null {
  const s = useWorkspace.getState();
  if (s.editingId || s.expandedCardId || s.selectedIds.length !== 1) return null;
  const card = s.cards.find((c) => c.id === s.selectedIds[0]);
  return card && card.kind === "text" ? card.id : null;
}

/** 이미지 파일을 저장하고 메모 끝에 이미지 블록으로 붙인다. 붙인 블록 수. */
export async function appendImagesToMemo(memoId: string, files: readonly File[]): Promise<number> {
  const blocks = (await Promise.all(files.map((f) => storeImageBlock(f)))).filter(
    (b): b is string => !!b,
  );
  if (blocks.length === 0) return 0;
  const card = useWorkspace.getState().cards.find((c) => c.id === memoId);
  if (!card) return 0;
  const body = card.content.replace(/\s+$/, "");
  // 블록은 한 문단에 하나 — 빈 줄로 나눠야 단독 이미지로 그려진다(blocks.ts firstBlockIsImage).
  const added = blocks.join("\n\n");
  const next = body ? `${body}\n\n${added}` : added;
  runAsUserAction(() => useWorkspace.getState().setContent(memoId, next));
  return blocks.length;
}
