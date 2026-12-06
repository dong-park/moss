/**
 * 도크 도구 생성 — 도크 버튼 클릭과 ⌘1~8 단축키가 같은 길로 카드를 만든다.
 *
 * spec 030(트랙패드·단축키): ⌘1 메모 · ⌘2 할 일 · ⌘3 링크 · ⌘4 사진 · ⌘5 텍스트 ·
 * ⌘6 메모판(보드) · ⌘7 파일함(폴더). 사진은 도크 사진 버튼처럼 빈 사진 카드를 놓는다.
 * moss/070: ⌘8 인덱스 메모지. ⌘1~7 자리는 그대로 두고 뒤에 붙인다.
 */
import { PHOTO_DEFAULT_WIDTH, runAsUserAction, useWorkspace, type ToolId } from "@/state/workspace";
import { EMPTY_LINK_CONTENT } from "./linkMemo";
import { useMobileCanvas } from "./mobileCanvas";

/** 도크 전용 버튼 — 옛 도구 id 대신 쓴다(spec/dock-link-todo-photo.md). */
export type DockOnlyId = "todo" | "linkMemo" | "photo" | "index";
export type DockToolId = ToolId | "signals" | DockOnlyId;

export const DOCK_ONLY: readonly DockOnlyId[] = ["todo", "linkMemo", "photo", "index"];
export const isDockOnly = (id: DockToolId): id is DockOnlyId =>
  (DOCK_ONLY as readonly string[]).includes(id);

/** ⌘1~8 순서. 인덱스 0 = ⌘1. */
export const SHORTCUT_TOOLS = [
  "text",
  "todo",
  "linkMemo",
  "photo",
  "textbox",
  "frame",
  "board",
  "index",
] as const satisfies readonly DockToolId[];

/** 도구의 단축키 숫자(1~8). 없으면 null. */
export function shortcutDigitOf(id: DockToolId): number | null {
  const i = (SHORTCUT_TOOLS as readonly DockToolId[]).indexOf(id);
  return i < 0 ? null : i + 1;
}

export interface CreateOptions {
  /** 좁은 화면 — 메모를 만들면 바로 펼쳐 편집한다. */
  compact?: boolean;
  /** 터치 화면 — 링크는 모바일 링크 입력으로 연다. */
  touchControls?: boolean;
}

/** 도크 전용 버튼 — `at`이 있으면 그 월드 좌표, null이면 화면 가운데. */
export function createDockOnly(
  toolId: DockOnlyId,
  at: { x: number; y: number } | null,
  { touchControls = false }: CreateOptions = {},
): void {
  const ws = () => useWorkspace.getState();
  // cmd-z-undo 웨이브 3: 버튼 한 번 = 생성 1단계(앞면 본문 포함). 편집 묶음은 그 뒤 열린다.
  if (toolId === "todo") {
    runAsUserAction(
      () => {
        const id = at ? ws().addCardAt("text", at.x, at.y) : ws().addCardAtViewportCenter("text");
        // 빈 항목 하나로 할 일 앞면을 띄우고 카드에서 바로 적는다(TodoFace가 제목에 포커스).
        ws().setContent(id, "- [ ] ");
        ws().setEditing(id);
      },
      { creates: true },
    );
    return;
  }
  if (toolId === "linkMemo") {
    runAsUserAction(
      () => {
        // 빈 링크 카드 — 카드 안 입력칸에 주소를 넣는다(LinkInputFace가 포커스).
        const id = at ? ws().addCardAt("text", at.x, at.y) : ws().addCardAtViewportCenter("text");
        ws().setContent(id, EMPTY_LINK_CONTENT);
        if (touchControls) useMobileCanvas.getState().editLink(id);
        else ws().setEditing(id);
      },
      { creates: true },
    );
    return;
  }
  // moss/070: 인덱스 메모지 — 130×34 책갈피, 만들자마자 제목 입력 상태.
  if (toolId === "index") {
    if (at) ws().addIndexAt(at.x, at.y);
    else ws().addIndexAtViewportCenter();
    return;
  }
  // 빈 사진 카드 — 카드의 "사진 고르기"를 눌러 파일 창을 연다.
  if (!at) {
    const v = ws().viewport;
    at = {
      x: (window.innerWidth / 2 - v.x) / v.scale - PHOTO_DEFAULT_WIDTH / 2,
      y: (window.innerHeight / 2 - v.y) / v.scale - 20,
    };
  }
  ws().addPhotoAt(at.x, at.y);
}

/**
 * 클릭(또는 Enter·단축키) — 화면 가운데에 생성. 접근성 §8: 키보드만으로 생성 가능해야 한다.
 * 중심 좌표 계산은 스토어(addCardAtViewportCenter 등)가 맡는다.
 */
export function createToolAtCenter(toolId: DockToolId, opts: CreateOptions = {}): void {
  const ws = useWorkspace.getState();
  if (isDockOnly(toolId)) {
    createDockOnly(toolId, null, opts);
    return;
  }
  if (toolId === "text") {
    const id = ws.addCardAtViewportCenter("text");
    if (opts.compact) ws.setExpandedCard(id, "edit");
    return;
  }
  // FEAT-text-tool: 클릭/Enter로도 화면 가운데에 텍스트 생성(§8 접근성).
  if (toolId === "textbox") {
    ws.addCardAtViewportCenter("textbox");
    return;
  }
  if (toolId === "frame") {
    ws.addFrameAtViewportCenter();
    return;
  }
  if (toolId === "board") {
    ws.createSubcanvasAtViewportCenter();
  }
}
