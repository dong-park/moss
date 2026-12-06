/**
 * 고른 메모에 이미지 붙이기, ⌘C → ⌘V 카드 복제 (moss 큐 010).
 *
 * 붙여넣기·복사 이벤트를 window에 보내 Canvas의 처리기를 지나게 한다. 되돌리기는
 * undoTestKit의 준비 확인 뒤 cmd+z 1번으로 본다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// OPFS putBlob은 브라우저 전용 — 저장 ref만 돌려준다(undo.review3.test.ts와 같다).
vi.mock("@/state/db/opfs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/db/opfs")>();
  return { ...actual, putBlob: vi.fn(async (filename: string) => `opfs:${filename}`) };
});
vi.mock("@/components/workspace/cards/_shared/MarkdownEditor", () => ({
  default: ({ value }: { value: string }) => <div data-testid="inline-editor">{value}</div>,
  ExpandedMarkdownEditor: (props: { value: string }) => <div>{props.value}</div>,
}));

import { act, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { Canvas } from "@/components/workspace/Canvas";
import { useWorkspace } from "@/state/workspace";
import { parseBlock } from "@/state/blocks";
import { __resetCardClipForTest } from "@/components/workspace/canvasClipboard";
import {
  addMemo,
  bootBoard,
  card,
  note,
  pressUndo,
  readyCheck,
  setupNavigatorStorage,
  sleep,
  teardown,
  um,
  waitFor,
  ws,
} from "./undoTestKit";

beforeEach(() => {
  setupNavigatorStorage();
  __resetCardClipForTest();
});
afterEach(async () => {
  __resetCardClipForTest();
  await teardown();
});

function mount() {
  return render(
    <I18nProvider locale="ko">
      <Canvas />
    </I18nProvider>,
  );
}

const flush = () => act(async () => { await sleep(0); });

function pngFile(name = "shot.png"): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: "image/png" });
}

/** 시스템 클립보드 흉내. 복사가 쓴 글을 붙여넣기가 읽는다. 이미지가 남아 있을 수 있다. */
function makeClipboard(initial: { text?: string; files?: File[] } = {}) {
  const store = new Map<string, string>();
  let files: File[] = initial.files ?? [];
  if (initial.text !== undefined) store.set("text/plain", initial.text);
  const transfer = () =>
    ({
      get files() {
        return files;
      },
      items: [],
      getData: (type: string) => store.get(type) ?? "",
      setData: (type: string, value: string) => {
        // 실제 브라우저처럼 복사는 클립보드 전체를 바꾼다 — 남은 이미지가 사라진다.
        files = [];
        store.clear();
        store.set(type, value);
      },
    }) as unknown as DataTransfer;
  const fire = (type: "copy" | "paste") => {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(ev, "clipboardData", { value: transfer() });
    window.dispatchEvent(ev);
    return ev;
  };
  return {
    copy: () => fire("copy"),
    paste: () => fire("paste"),
    text: () => store.get("text/plain"),
  };
}

const kinds = (kind: string) => ws().cards.filter((c) => c.kind === kind);
const select = (...ids: string[]) =>
  act(() => useWorkspace.setState({ selectedIds: ids, editingId: null }));

describe("이미지 ⌘V", () => {
  it("메모 1장을 고르고 붙이면 그 메모 끝에 image 블록이 붙고 카드 수는 그대로다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    ws().setContent(m, "모은 자료");
    mount();
    await readyCheck(P);
    select(m);
    const count = ws().cards.length;

    const ev = makeClipboard({ files: [pngFile()] }).paste();
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => card(m).content.includes("opfs"), "이미지 블록");

    expect(ws().cards.length).toBe(count);
    expect(kinds("photo")).toHaveLength(0);
    const lines = card(m).content.split("\n");
    expect(lines[0]).toBe("모은 자료");
    expect(parseBlock(lines[lines.length - 1])?.type).toBe("image");
    expect(note(m)?.content).toBe(card(m).content);
  });

  it("⌘V 한 번(이미지 → 메모)을 ⌘Z 한 번으로 되돌린다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    ws().setContent(m, "모은 자료");
    mount();
    await readyCheck(P);
    select(m);

    makeClipboard({ files: [pngFile("a.png"), pngFile("b.png")] }).paste();
    await waitFor(() => card(m).content.includes("opfs"), "이미지 블록");
    await sleep(600);
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    expect(note(m)?.content).toBe("모은 자료");
  });

  it("아무것도 안 골랐으면 사진 카드가 생긴다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    mount();
    await readyCheck(P);
    select();

    makeClipboard({ files: [pngFile()] }).paste();
    await waitFor(() => kinds("photo").length === 1, "사진 카드");
    expect(card(m).content).toBe("");
  });

  it("카드 2장 이상 골랐으면 사진 카드가 생기고 메모는 그대로다", async () => {
    const P = await bootBoard();
    const a = addMemo(100, 100);
    const b = addMemo(400, 100);
    mount();
    await readyCheck(P);
    select(a, b);

    makeClipboard({ files: [pngFile()] }).paste();
    await waitFor(() => kinds("photo").length === 1, "사진 카드");
    expect(card(a).content).toBe("");
    expect(card(b).content).toBe("");
  });

  it("편집 중인 입력칸의 붙여넣기는 건드리지 않는다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    mount();
    await readyCheck(P);
    select(m);
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();

    const ev = makeClipboard({ files: [pngFile()] }).paste();
    await flush();
    expect(ev.defaultPrevented).toBe(false);
    expect(card(m).content).toBe("");
    expect(kinds("photo")).toHaveLength(0);
    input.remove();
  });
});

describe("⌘C → ⌘V 카드 복제", () => {
  it("고른 카드를 24px 비켜 복제하고 복제본을 고른다. 남은 클립보드 이미지는 안 붙는다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    ws().setContent(m, "복제할 메모");
    mount();
    await readyCheck(P);
    select(m);

    // 앞서 스크린숏을 복사해 둔 클립보드.
    const clip = makeClipboard({ files: [pngFile()] });
    const copy = clip.copy();
    expect(copy.defaultPrevented).toBe(true);
    // 다른 앱에 붙이면 메모 글이 붙는다.
    expect(clip.text()).toBe("복제할 메모");

    clip.paste();
    await flush();

    const texts = kinds("text");
    expect(texts).toHaveLength(2);
    expect(kinds("photo")).toHaveLength(0);
    const dup = texts.find((c) => c.id !== m)!;
    expect(dup.content).toBe("복제할 메모");
    expect(dup.x).toBe(card(m).x + 24);
    expect(dup.y).toBe(card(m).y + 24);
    expect(ws().selectedIds).toEqual([dup.id]);
    expect(note(dup.id)?.content).toBe("복제할 메모");
  });

  it("⌘V 한 번(복제)을 ⌘Z 한 번으로 되돌린다", async () => {
    const P = await bootBoard();
    const a = addMemo(100, 100);
    const b = addMemo(400, 100);
    mount();
    await readyCheck(P);
    select(a, b);

    const clip = makeClipboard();
    clip.copy();
    clip.paste();
    await flush();
    const dups = ws().selectedIds;
    expect(dups).toHaveLength(2);
    for (const id of dups) expect(note(id)).toBeDefined();
    await sleep(600);
    expect(um().undoStack.length).toBe(1);
    pressUndo();
    for (const id of dups) expect(note(id)).toBeUndefined();
    expect(note(a)).toBeDefined();
    expect(note(b)).toBeDefined();
  });

  it("복사 뒤 클립보드 글이 바뀌었으면 복제하지 않는다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    ws().setContent(m, "원본");
    mount();
    await readyCheck(P);
    select(m);

    makeClipboard().copy();
    // 다른 앱에서 다른 글을 복사했다.
    makeClipboard({ text: "다른 글" }).paste();
    await flush();
    expect(kinds("text")).toHaveLength(1);
  });

  it("편집 중인 입력칸의 복사는 건드리지 않는다", async () => {
    const P = await bootBoard();
    const m = addMemo(100, 100);
    mount();
    await readyCheck(P);
    select(m);
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();

    const ev = makeClipboard().copy();
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
  });
});
