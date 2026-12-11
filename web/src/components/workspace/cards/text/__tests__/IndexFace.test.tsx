import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { INDEX_CONTENT, INDEX_HEIGHT } from "@/state/indexContent";
import { INDEX_COLORS } from "../IndexFace";
import { TextCardContent } from "../Content";

/* moss/070 — 인덱스 메모지 앞면: 130×34 책갈피, 제목 한 줄, 메모 색. */

const ID = "idx-1";
const card = () => useWorkspace.getState().cards.find((c) => c.id === ID)!;

function renderFace(editing = true, onCommitEdit = () => {}) {
  return render(
    <I18nProvider locale="ko">
      <div data-card-id={ID}>
        <TextCardContent card={card()} editing={editing} onChange={() => {}} onCommitEdit={onCommitEdit} />
      </div>
    </I18nProvider>,
  );
}

beforeEach(() => {
  useWorkspace.setState({
    cards: [{ id: ID, kind: "text", x: 0, y: 0, width: 130, height: 34, content: INDEX_CONTENT } as Card],
    editingId: ID,
  });
});

describe("IndexFace", () => {
  it("책갈피 모양으로 그리고 편집 중이면 제목 칸에 포커스한다", () => {
    renderFace(true);
    const face = document.querySelector<HTMLElement>("[data-memo-face='index']")!;
    expect(face).not.toBeNull();
    expect(face.style.height).toBe(`${INDEX_HEIGHT}px`);
    const input = screen.getByLabelText("인덱스 제목") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
  });

  it("글은 제목 한 줄로만 들어간다 — 줄바꿈은 지운다", () => {
    renderFace(true);
    const input = screen.getByLabelText("인덱스 제목");
    fireEvent.change(input, { target: { value: "버그\n고칠 것" } });
    // 한 줄 입력칸이라 줄바꿈이 들어오지 않는다.
    expect(card().title).not.toMatch(/\n/);
    expect(card().title).toMatch(/^버그 ?고칠 것$/);
    expect(card().content).toBe(INDEX_CONTENT);
  });

  it("Enter면 편집을 끝낸다", () => {
    const done = vi.fn();
    renderFace(true, done);
    fireEvent.keyDown(screen.getByLabelText("인덱스 제목"), { key: "Enter" });
    expect(done).toHaveBeenCalled();
  });

  it("읽기 상태는 제목을 보이고, 색은 메모 색 이름을 따른다", () => {
    useWorkspace.setState({ cards: [{ ...card(), title: "개선", color: "blue" }] });
    renderFace(false);
    expect(screen.getByText("개선")).toBeTruthy();
    const tab = document.querySelector<HTMLElement>("[data-index-tab]")!;
    expect(tab.style.getPropertyValue("--index-color")).toBe(INDEX_COLORS.blue);
  });
});
