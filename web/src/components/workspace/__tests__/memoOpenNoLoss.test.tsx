/**
 * 펼친 메모에서 글을 잃는 두 길 — 남의 글을 덮는 길, 치자마자 닫는 길.
 * 실제 Milkdown과 실제 보드 문서로 본다. 다른 기기는 따로 연 Y.Doc으로 흉내 낸다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { act, cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { undo } from "@milkdown/prose/history";
import { Plugin, TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { $prose } from "@milkdown/utils";
import { I18nProvider } from "@/i18n/Provider";
import { getDB } from "@/state/db/schema";
import { useToasts } from "@/state/notifications";
import { __trashIdleForTest } from "@/state/workspace";
import { updateNoteField } from "@/state/ydoc/model";
import { editorPlugins } from "@/components/workspace/cards/_shared/editor/extensions";
import { MemoExpandDialog } from "@/components/workspace/cards/MemoExpandDialog";
import {
  addMemo, bootBoard, doc, note, pressUndo, readyCheck, setupNavigatorStorage, sleep, teardown, waitFor, ws,
} from "./undoTestKit";

const originalRange = {
  getClientRects: Range.prototype.getClientRects,
  getBoundingClientRect: Range.prototype.getBoundingClientRect,
};

beforeEach(() => {
  setupNavigatorStorage();
  useToasts.getState().clear();
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
});
afterEach(async () => {
  Range.prototype.getClientRects = originalRange.getClientRects;
  Range.prototype.getBoundingClientRect = originalRange.getBoundingClientRect;
  await __trashIdleForTest();
  cleanup();
  await teardown();
});

const pm = () => document.querySelector<HTMLElement>("[role=dialog] .ProseMirror")!;
/** 열린 편집기의 view. 시험용 플러그인으로 잡는다. */
let live: EditorView;
editorPlugins.push(...[$prose(() => new Plugin({ view: (v) => ((live = v), {}) }))].flat());
const view = () => live;
const shown = () => [...pm().children].map((p) => p.textContent).join("\n");
const trash = async () => {
  await __trashIdleForTest();
  return getDB().trash.toArray();
};

/** 사람이 친 것처럼 본문 첫 문단의 DOM을 고친다. */
function typeInto(text: string) {
  const t = document.createTreeWalker(pm().querySelector("p")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
  t.data = text;
}

/** 다른 기기가 지금 본문을 보고 고쳐 보낸다. */
async function remoteWrite(id: string, content: string) {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc()));
  updateNoteField(other, id, "content", content);
  await act(async () => {
    Y.applyUpdate(doc(), Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc())), "remote-peer");
    await sleep(0);
  });
  await waitFor(() => ws().cards.find((c) => c.id === id)?.content === content, "원격 반영");
}

async function openMemo(content: string): Promise<string> {
  const P = await bootBoard();
  const id = addMemo(0, 0);
  ws().setContent(id, content);
  await readyCheck(P);
  render(
    <I18nProvider locale="ko">
      <MemoExpandDialog />
    </I18nProvider>,
  );
  act(() => ws().setExpandedCard(id, "edit"));
  await rtlWaitFor(() => expect(pm()?.querySelector("p")).toBeTruthy(), { timeout: 3000 });
  await act(() => sleep(300));
  pm().focus();
  return id;
}

describe("펼친 메모가 다른 기기의 글을 받는다", () => {
  it("B의 글이 보이고, 이어 친 글자와 함께 남는다. 포커스도 그대로다", async () => {
    const id = await openMemo("hello");
    await remoteWrite(id, "hello\n\n예약 번호 8842\n");
    await rtlWaitFor(() => expect(shown()).toBe("hello\n예약 번호 8842"));
    expect(document.activeElement).toBe(pm());
    typeInto("helloㅇ");
    await act(() => sleep(300));
    expect(note(id)?.content).toBe("helloㅇ\n\n예약 번호 8842\n");
    expect(await trash()).toEqual([]);
  });

  it("받기만 하고 닫으면 본문을 다시 쓰지 않는다", async () => {
    const id = await openMemo("hello");
    await remoteWrite(id, "- a\n- b");
    await act(() => sleep(300));
    fireEvent.click(screen.getAllByRole("button", { name: "닫기" })[0]);
    await act(() => sleep(300));
    expect(note(id)?.content).toBe("- a\n- b");
  });

  it("문단이 목록·제목·표로 바뀌거나 비어도 그대로 받고 다시 쓰지 않는다", async () => {
    const id = await openMemo("hello\n\nworld");
    for (const [md, text] of [
      ["* hello\n* world\n  * deep", "helloworlddeep"],
      ["# hello\n\n> world", "hello\nworld"],
      ["| a | b |\n| - | - |\n| 1 | 2 |", "ab12"],
      ["", ""],
      ["hello", "hello"],
    ]) {
      await remoteWrite(id, md);
      await act(() => sleep(250));
      expect(shown().replace(/\u200b/g, "")).toBe(text);
      expect(note(id)?.content).toBe(md);
      expect(document.activeElement).toBe(pm());
    }
    expect(await trash()).toEqual([]);
  });

  it("받은 글을 내가 옛 글로 되고치면 그것도 저장된다", async () => {
    const id = await openMemo("hello");
    await remoteWrite(id, "hello B");
    await act(() => sleep(300));
    typeInto("hello");
    await act(() => sleep(300));
    expect(note(id)?.content).toBe("hello\n");
  });

  it("받은 글은 ⌘Z로 지워지지 않고 내가 친 글자만 되돌린다", async () => {
    const id = await openMemo("hello");
    typeInto("hello mine");
    await act(() => sleep(300));
    await remoteWrite(id, "hello mine\n\nTHEIRS\n");
    await rtlWaitFor(() => expect(shown()).toBe("hello mine\nTHEIRS"));
    act(() => void undo(view().state, view().dispatch));
    expect(shown()).toBe("hello\nTHEIRS");
    act(() => void undo(view().state, view().dispatch));
    expect(shown()).toBe("hello\nTHEIRS");
    await act(() => sleep(300));
    expect(note(id)?.content).toBe("hello\n\nTHEIRS\n");
  });

  it("닫은 뒤 캔버스 ⌘Z도 남의 글을 지우지 않는다", async () => {
    const id = await openMemo("hello");
    await remoteWrite(id, "hello\n\nTHEIRS\n");
    typeInto("hello mine");
    await act(() => sleep(300));
    fireEvent.click(screen.getAllByRole("button", { name: "닫기" })[0]);
    await act(() => sleep(50));
    pressUndo();
    expect(note(id)?.content).toBe("hello\n\nTHEIRS\n");
  });

  it("커서는 앞에서 늘어난 만큼 따라간다", async () => {
    const id = await openMemo("hello");
    act(() => view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 3))));
    await remoteWrite(id, "앞줄\n\nhello");
    await rtlWaitFor(() => expect(shown()).toBe("앞줄\nhello"));
    expect(view().state.selection.$head.parent.textContent).toBe("hello");
    expect(view().state.selection.$head.parentOffset).toBe(2);
  });

  it("내가 내보낸 글이 되돌아와도 편집기를 건드리지 않는다", async () => {
    await openMemo("hello");
    typeInto("- x"); // 직렬화하면 `\- x`가 되는 글
    await act(() => sleep(20));
    const before = view().state.doc;
    await act(() => sleep(400));
    expect(view().state.doc).toBe(before);
    expect(await trash()).toEqual([]);
  });

  it("한글을 조합하는 동안에는 바꾸지 않고, 끝난 뒤 바꾼다", async () => {
    const id = await openMemo("hello");
    fireEvent.compositionStart(pm());
    await remoteWrite(id, "hello\n\nTHEIRS\n");
    await act(() => sleep(300));
    expect(view().composing).toBe(true);
    expect(shown()).toBe("hello");
    fireEvent.compositionEnd(pm());
    await rtlWaitFor(() => expect(shown()).toBe("hello\nTHEIRS"));
    expect(await trash()).toEqual([]);
  });
});

describe("안 내보낸 내 글이 있을 때 남의 본문이 온다", () => {
  it("내 글이 이기고, 덮인 본문은 휴지통에 한 장만 최신으로 남고 한 번 알린다", async () => {
    const id = await openMemo("hello");
    typeInto("hello A1");
    await sleep(20);
    await remoteWrite(id, "hello B1");
    await act(() => sleep(400));
    expect(note(id)?.content).toBe("hello A1\n");
    typeInto("hello A2");
    await sleep(20);
    await remoteWrite(id, "hello B2");
    await act(() => sleep(400));
    expect(note(id)?.content).toBe("hello A2\n");
    const rows = await trash();
    expect(rows.map((r) => r.note.content)).toEqual(["hello B2"]);
    expect(rows[0].id).not.toBe(id);
    expect(useToasts.getState().toasts.map((t) => t.title)).toEqual([
      "다른 곳에서 동시에 고친 글은 휴지통에 남겼어요",
    ]);
    expect(ws().trashCount).toBe(1);
  });

  it("덮이는 글이 내 글에 그대로 들어 있으면 사본을 만들지 않는다", async () => {
    const id = await openMemo("hello");
    typeInto("hello world again");
    await sleep(20);
    await remoteWrite(id, "hello world");
    await act(() => sleep(400));
    expect(note(id)?.content).toBe("hello world again\n");
    expect(await trash()).toEqual([]);
    expect(useToasts.getState().toasts).toEqual([]);
  });

  it("남긴 사본을 복구하면 덮였던 글이 새 메모로 돌아온다", async () => {
    const id = await openMemo("hello");
    typeInto("hello A");
    await sleep(20);
    await remoteWrite(id, "hello B");
    await act(() => sleep(400));
    const [row] = await trash();
    await act(() => ws().restoreFromTrash(row.id));
    expect(note(row.id)?.content).toBe("hello B");
    expect(note(id)?.content).toBe("hello A\n");
  });
});

describe("치자마자 나간다", () => {
  const leave: [string, () => void][] = [
    ["beforeunload", () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))],
    ["pagehide", () => window.dispatchEvent(new Event("pagehide"))],
  ];
  it.each(leave)("%s 때 편집기에 남은 글이 바로 문서에 들어간다", async (_name, go) => {
    const id = await openMemo("hello");
    typeInto("hello 끝까지");
    await sleep(20);
    expect(note(id)?.content).toBe("hello");
    act(go);
    expect(note(id)?.content).toBe("hello 끝까지\n");
  });
});
