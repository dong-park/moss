/**
 * 도크 도구 생성 — 도크 버튼 클릭과 글자 키 단축키가 같은 길로 카드를 만든다.
 *
 * moss/110: 수식키 없는 글자 키 하나(Figma·Miro 관례). ⌘1~7은 Chrome 맥이 탭 전환에 써서
 * 페이지에 오지 않는다. M 메모 · D 할 일 · L 링크 · P 사진 · T 텍스트 · F 메모판 · B 폴더(Finder 창).
 * 사진은 도크 사진 버튼처럼 빈 사진 카드를 놓는다.
 * spec 210: S 스티커 — 카드를 만들지 않고 스티커 고르기 창을 열고 닫는다.
 * moss/070: I 인덱스 메모지(스펙의 ⌘8은 ⌘1~7과 같은 까닭으로 Chrome 맥에서 페이지에 오지 않아 글자 키로 옮겼다).
 */
import { canCreateCards, PHOTO_DEFAULT_WIDTH, runAsUserAction, useWorkspace, type ToolId } from "@/state/workspace";
import { EMPTY_LINK_CONTENT } from "./linkMemo";
import { useMobileCanvas } from "./mobileCanvas";
import { useFinder } from "@/components/finder/finderStore";
import { useStickerPicker } from "./stickerPickerStore";

/** 도크 전용 버튼 — 옛 도구 id 대신 쓴다(spec/dock-link-todo-photo.md). */
export type DockOnlyId = "todo" | "linkMemo" | "photo" | "index";
export type DockToolId = ToolId | "signals" | "sticker" | DockOnlyId;

export const DOCK_ONLY: readonly DockOnlyId[] = ["todo", "linkMemo", "photo", "index"];
export const isDockOnly = (id: DockToolId): id is DockOnlyId =>
  (DOCK_ONLY as readonly string[]).includes(id);

/**
 * 도구 → 자판 위치(`KeyboardEvent.code`). 한글 자판에서도 같은 자리를 누르면 같은 도구다.
 * 배정: 영어 이름 첫 글자(Memo·to-Do·Link·Photo·Text·Frame·Board·Index). T·F는 Figma 와 같다.
 * 이미 쓰는 수식키 없는 키(Space 이동·Delete·Esc·Tab)와 겹치지 않는다.
 * 겹치는 것: ⌘B·⌘F·⌘P 등은 수식키가 있어 다른 훅 몫이다.
 */
export const TOOL_KEYS = {
  text: "KeyM",
  todo: "KeyD",
  linkMemo: "KeyL",
  photo: "KeyP",
  textbox: "KeyT",
  frame: "KeyF",
  board: "KeyB",
  index: "KeyI",
  sticker: "KeyS",
} as const satisfies Partial<Record<DockToolId, string>>;

type KeyedTool = keyof typeof TOOL_KEYS;

/** 도구의 단축키 글자("M"). 없으면 null. */
export function shortcutLetterOf(id: DockToolId): string | null {
  const code = (TOOL_KEYS as Partial<Record<DockToolId, string>>)[id];
  return code ? code.slice(3) : null;
}

/** 자판 위치 → 도구. 배정이 없으면 null. */
export function toolForCode(code: string): KeyedTool | null {
  for (const [id, c] of Object.entries(TOOL_KEYS)) if (c === code) return id as KeyedTool;
  return null;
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
  if (!canCreateCards()) return;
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
  // Finder와 스티커 고르기 창은 카드를 만들지 않는다 — 준비 중에도 연다.
  if (toolId !== "board" && toolId !== "sticker" && !canCreateCards()) return;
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
  // finder-folders N6: 폴더 도구는 Finder 창을 열고 닫는다.
  if (toolId === "board") {
    useFinder.getState().toggleFinder();
    return;
  }
  // spec 210: 스티커는 고르기 창에서 고른다.
  if (toolId === "sticker") useStickerPicker.getState().toggle();
}
