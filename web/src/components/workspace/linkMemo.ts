import { create } from "zustand";
import { memoFace } from "@/state/memoFace";
import { blocksToMarkdown, fetchLinkPreview, isUrlOnly } from "@/state/cardContent";
import { normalizeLinkUrl, parseBlock, serializeBlock } from "@/state/blocks";
import { useShare } from "@/state/share/store";
import { runAsUserAction, useWorkspace } from "@/state/workspace";

/**
 * 이 벽이 공유 중인가 — 공유하지 않은 벽의 주소는 사용자가 누르기 전엔 moss 서버로 나가지 않는다
 * (local-promise D1). 공유 중인 벽만 미리보기를 저절로 가져온다.
 */
export function isWallShared(boardId: string): boolean {
  return useShare.getState().byBoard[boardId]?.status === "shared";
}

/**
 * 주소 하나로 링크 블록 메모를 만든다 — 캔버스 붙여넣기와 도크 링크 버튼이 같이 쓴다.
 * `at`이 있으면 그 월드 좌표, 없으면 화면 가운데. 허용 스킴(http/https/mailto) 밖이면 null.
 * 미리보기 제목은 공유 중인 벽에서만 저절로 채운다(공유하지 않은 벽은 `loadLinkPreview`를 누를 때만).
 */
/** 도크 링크 버튼이 만드는 빈 링크 카드의 본문 — 주소를 넣기 전 자리표시. 앞면이 주소 입력칸을 그린다. */
export const EMPTY_LINK_CONTENT = "<!-- moss-link-empty -->";

export function createLinkMemo(
  raw: string,
  opts: { at?: { x: number; y: number }; centerSize?: { width: number; height: number } } = {},
): string | null {
  if (!isUrlOnly(raw.trim())) return null;
  return runAsUserAction(
    () => {
      const ws = useWorkspace.getState();
      const id = opts.at
        ? ws.addCardAt("text", opts.at.x, opts.at.y)
        : ws.addCardAtViewportCenter("text", opts.centerSize);
      ws.setEditing(null);
      fillLinkMemo(id, raw);
      return id;
    },
    { creates: true },
  );
}

/**
 * 이미 있는 메모(빈 링크 카드 등)를 주소 하나의 링크 블록으로 채운다. 허용 스킴 밖이면 false.
 * 미리보기 제목은 공유 중인 벽에서만 저절로 가져온다 — 공유하지 않은 벽은 주소가 서버를 거치지 않고,
 * 링크 앞면의 "미리보기 가져오기"가 `loadLinkPreview`를 부른다.
 */
export function fillLinkMemo(id: string, raw: string, title = ""): boolean {
  return editLinkMemo(id, raw, title);
}

/**
 * 링크 메모의 주소·제목을 고친다 — content는 `[제목](주소 "moss-link")` 한 줄이 된다.
 * 제목은 링크 블록 label에 담는다. 제목을 비우면 label은 주소이고, 공유 중인 벽이면
 * 미리보기 제목을 다시 가져온다. 허용 스킴(http·https·mailto) 밖이면 저장하지 않고 false.
 */
export function editLinkMemo(id: string, raw: string, title = ""): boolean {
  const url = raw.trim();
  if (!isLinkAddress(url)) return false;
  const label = title.trim();
  const block = serializeBlock({ type: "link", url, title: label || undefined });
  if (!block) return false;
  const ws = useWorkspace.getState();
  ws.setContent(id, block);
  if (label) clearPreviewStatus(id);
  else if (isWallShared(ws.currentBoardId) && isUrlOnly(url)) requestPreview(id, url, block);
  return true;
}

/** 링크 메모에 넣을 수 있는 주소 — 공백 없는 http·https·mailto 한 줄. 미리보기는 http·https만. */
export function isLinkAddress(url: string): boolean {
  if (isUrlOnly(url)) return true;
  return /^mailto:\S+$/i.test(url) && normalizeLinkUrl(url) === url;
}

/** label이 주소와 다르면 제목이 있다 — 사용자가 붙였든 미리보기가 채웠든 덮지 않는다. */
function hasTitle(block: { url: string; title?: string }): boolean {
  return !!block.title && block.title !== block.url;
}

function clearPreviewStatus(id: string) {
  if (!useLinkPreviewStatus.getState().byCard[id]) return;
  useLinkPreviewStatus.setState((s) => {
    const byCard = { ...s.byCard };
    delete byCard[id];
    return { byCard };
  });
}

/**
 * 링크 메모의 미리보기 제목을 가져와 채운다 — 이 주소만 `/api/preview`(moss 서버)로 나간다.
 * 제목이 이미 있거나 가져오는 사이 사용자가 내용을 고쳤으면 덮어쓰지 않는다. 제목을 채웠으면 true.
 */
export async function loadLinkPreview(id: string): Promise<boolean> {
  const before = useWorkspace.getState().cards.find((c) => c.id === id)?.content;
  if (before === undefined) return false;
  const block = parseBlock(blocksToMarkdown(before).trim());
  if (block?.type !== "link" || !isUrlOnly(block.url)) return false;
  if (hasTitle(block)) return false;
  const meta = await fetchLinkPreview(block.url);
  if (!meta?.title) return false;
  const withTitle = serializeBlock({ type: "link", url: block.url, title: meta.title });
  if (!withTitle) return false;
  const current = useWorkspace.getState().cards.find((c) => c.id === id)?.content;
  if (current !== before) return false;
  useWorkspace.getState().setContent(id, withTitle);
  return true;
}

/**
 * 지금 주소·제목 칸이 열린 링크 메모 — 앞면 ✎ 단추와 ⌘E가 연다. 한 번에 하나만 연다.
 * 카드 편집 상태(editingId)는 첫 클릭에도 켜지므로 따로 둔다.
 */
export const useLinkEdit = create<{ id: string | null }>(() => ({ id: null }));
export const openLinkEdit = (id: string) => useLinkEdit.setState({ id });
export const closeLinkEdit = () => useLinkEdit.setState({ id: null });

type PreviewStatus = { url: string; status: "loading" | "failed" | "ready"; token: number };
export const useLinkPreviewStatus = create<{ byCard: Record<string, PreviewStatus> }>(() => ({ byCard: {} }));
let requestToken = 0;

function requestPreview(id: string, url: string, originalContent: string) {
  const token = ++requestToken;
  const update = (status: PreviewStatus["status"]) =>
    useLinkPreviewStatus.setState((s) => ({
      byCard: { ...s.byCard, [id]: { url, status, token } },
    }));
  update("loading");
  void fetchLinkPreview(url)
    .catch(() => null)
    .then((meta) => {
      if (useLinkPreviewStatus.getState().byCard[id]?.token !== token) return;
      const current = useWorkspace.getState().cards.find((c) => c.id === id)?.content;
      if (current !== originalContent) {
        useLinkPreviewStatus.setState((s) => {
          const byCard = { ...s.byCard };
          delete byCard[id];
          return { byCard };
        });
        return;
      }
      const bare = serializeBlock({ type: "link", url });
      const withTitle =
        meta?.title && originalContent === bare
          ? serializeBlock({ type: "link", url, title: meta.title })
          : null;
      if (withTitle && withTitle !== originalContent) useWorkspace.getState().setContent(id, withTitle);
      update(meta?.title ? "ready" : "failed");
    });
}

export function retryLinkPreview(id: string): void {
  const card = useWorkspace.getState().cards.find((c) => c.id === id);
  if (!card) return;
  const face = memoFace(card.content);
  if (face.t !== "link") return;
  requestPreview(id, face.url, card.content);
}
