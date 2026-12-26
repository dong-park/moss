import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { useWorkspace, type Card } from "@/state/workspace";
import { renderCard } from "./setupCard";

/** baseProps 밖 필드까지 쓰는 textbox 카드 한 장을 store에 심고 렌더한다. */
function seed(card: Partial<Card> = {}): Card {
  const full: Card = {
    id: "tb",
    kind: "textbox",
    x: 0,
    y: 0,
    width: 200,
    content: "본문",
    autoWidth: false,
    textSize: "m",
    ...card,
  };
  useWorkspace.setState({ cards: [full], selectedIds: [], editingId: null });
  return full;
}

afterEach(() => {
  useWorkspace.setState({ cards: [], selectedIds: [], editingId: null });
  localStorage.clear();
});

describe("FEAT-text-tool · TextboxCardContent", () => {
  it("편집 중 — textarea가 뜨고 타이핑이 onChange로 전달된다", () => {
    seed({ content: "안녕" });
    const onChange = vi.fn();
    renderCard("textbox", {
      content: "안녕",
      editing: true,
      onChange,
      card: { id: "tb", autoWidth: false },
    });
    const input = screen.getByLabelText("텍스트 입력") as HTMLTextAreaElement;
    expect(input.value).toBe("안녕");
    fireEvent.change(input, { target: { value: "안녕하세요" } });
    expect(onChange).toHaveBeenCalledWith("안녕하세요");
  });

  it("비편집 — 평문 텍스트로 content를 보여준다", () => {
    seed();
    renderCard("textbox", {
      content: "구역 제목",
      editing: false,
      card: { id: "tb", autoWidth: false },
    });
    expect(screen.getByText("구역 제목")).toBeTruthy();
    expect(screen.queryByLabelText("텍스트 입력")).toBeNull();
  });

  it("배경 없음·가운데 — 종이와 그림자가 없고, 편집 중에도 가운데다", () => {
    const look = { autoWidth: false, textPaper: "none", textAlign: "center" } as const;
    seed(look);
    const { container, unmount } = renderCard("textbox", { content: "연차", editing: false, card: { id: "tb", ...look } });
    const root = container.querySelector<HTMLElement>("[data-textbox-root]")!;
    expect(root.style.background).toBe("");
    expect(root.style.boxShadow).toBe("");
    expect(screen.getByText("연차").style.textAlign).toBe("center");
    unmount();
    renderCard("textbox", { content: "연차", editing: true, card: { id: "tb", ...look } });
    expect(screen.getByLabelText("텍스트 입력").style.textAlign).toBe("center");
  });

  it("막대에서 배경과 정렬을 고른다. 옛 텍스트는 흰 종이·왼쪽이 켜져 있다", () => {
    const card = seed();
    useWorkspace.setState({ selectedIds: ["tb"] });
    renderCard("textbox", { content: "본문", editing: false, card });
    const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect([pressed("흰 종이"), pressed("왼쪽 정렬"), pressed("배경 없음")]).toEqual(["true", "true", "false"]);
    fireEvent.click(screen.getByRole("button", { name: "배경 없음" }));
    fireEvent.click(screen.getByRole("button", { name: "가운데 정렬" }));
    expect(useWorkspace.getState().cards[0]).toMatchObject({ textPaper: "none", textAlign: "center" });
  });

  it("Esc — 내용이 있으면 onCommitEdit", () => {
    seed({ content: "메모" });
    const onCommit = vi.fn();
    renderCard("textbox", {
      content: "메모",
      editing: true,
      onCommit,
      card: { id: "tb", autoWidth: false },
    });
    fireEvent.keyDown(screen.getByLabelText("텍스트 입력"), { key: "Escape" });
    expect(onCommit).toHaveBeenCalled();
  });

  it("빈 채로 바깥을 클릭하면 휴지통 없이 삭제 (AC-6)", () => {
    seed({ content: "" });
    const onCommit = vi.fn();
    renderCard("textbox", {
      content: "",
      editing: true,
      onCommit,
      card: { id: "tb", autoWidth: false },
    });
    fireEvent.blur(screen.getByLabelText("텍스트 입력"));
    expect(onCommit).not.toHaveBeenCalled();
    expect(useWorkspace.getState().cards.find((c) => c.id === "tb")).toBeUndefined();
  });

  it("자동 폭은 scale 무관 offsetWidth로 재고 폰트 로드 후 재측정 (P1-1)", async () => {
    let offset = 200;
    const offsetSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(() => offset);
    // 월드 레이어 scale이 곱해진 값 — 측정에 쓰이면 안 된다.
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({
        width: 400,
        height: 0,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
    const fontsDescriptor = Object.getOwnPropertyDescriptor(document, "fonts");
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((r) => {
      resolveReady = r;
    });
    Object.defineProperty(document, "fonts", {
      value: { ready },
      configurable: true,
    });

    try {
      seed({ id: "tb", content: "안", autoWidth: true, width: 60 });
      renderCard("textbox", {
        content: "안",
        editing: false,
        card: { id: "tb", autoWidth: true },
      });
      await act(async () => {
        await Promise.resolve();
      });
      // 400(scale 곱)이 아니라 offsetWidth 200 + 좌우 패딩 28(14×2).
      expect(useWorkspace.getState().cards[0].width).toBe(228);

      offset = 260;
      await act(async () => {
        resolveReady();
        await ready;
      });
      expect(useWorkspace.getState().cards[0].width).toBe(288);
    } finally {
      offsetSpy.mockRestore();
      rectSpy.mockRestore();
      if (fontsDescriptor) {
        Object.defineProperty(document, "fonts", fontsDescriptor);
      } else {
        delete (document as { fonts?: unknown }).fonts;
      }
    }
  });

  it("선택 시 툴바 — 크기 버튼이 setTextStyle을 부른다 (AC-5)", () => {
    seed({ textSize: "m" });
    useWorkspace.setState({ selectedIds: ["tb"] });
    renderCard("textbox", {
      content: "본문",
      editing: false,
      card: { id: "tb", autoWidth: false },
    });
    fireEvent.click(screen.getByLabelText("크게"));
    expect(useWorkspace.getState().cards[0].textSize).toBe("l");

    fireEvent.click(screen.getByLabelText("빨강"));
    expect(useWorkspace.getState().cards[0].color).toBe("#dc2626");
  });

  it("px 칸에 12를 넣으면 글자가 12px이고 단계 표시가 꺼진다", () => {
    seed({ textSize: "m" });
    useWorkspace.setState({ selectedIds: ["tb"] });
    const { rerenderWith } = renderCard("textbox", { content: "본문", editing: false, card: { id: "tb", autoWidth: false } });
    const px = screen.getByLabelText("글자 크기 px") as HTMLInputElement;
    expect(px.value).toBe("18");
    fireEvent.change(px, { target: { value: "12" } });
    fireEvent.keyDown(px, { key: "Enter" });
    const card = useWorkspace.getState().cards[0];
    expect(card.textSizePx).toBe(12);
    rerenderWith({ card });
    expect((screen.getByText("본문") as HTMLElement).style.fontSize).toBe("12px");
    for (const label of ["작게", "보통", "크게", "아주 크게"]) {
      expect(screen.getByLabelText(label).getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("px 칸에 4나 300을 넣으면 8~120으로 맞춰진다", () => {
    seed({ textSize: "m" });
    useWorkspace.setState({ selectedIds: ["tb"] });
    const { rerenderWith } = renderCard("textbox", { content: "본문", editing: false, card: { id: "tb", autoWidth: false } });
    const px = () => screen.getByLabelText("글자 크기 px") as HTMLInputElement;
    fireEvent.change(px(), { target: { value: "4" } });
    fireEvent.blur(px());
    expect(useWorkspace.getState().cards[0].textSizePx).toBe(8);
    rerenderWith({ card: useWorkspace.getState().cards[0] });
    expect(px().value).toBe("8");
    fireEvent.change(px(), { target: { value: "300" } });
    fireEvent.keyDown(px(), { key: "Enter" });
    expect(useWorkspace.getState().cards[0].textSizePx).toBe(120);
  });

  it("단계를 누르면 px 칸에 그 값이 보인다", () => {
    seed({ textSize: "m", textSizePx: 12 });
    useWorkspace.setState({ selectedIds: ["tb"] });
    const { rerenderWith } = renderCard("textbox", { content: "본문", editing: false, card: { id: "tb", autoWidth: false, textSizePx: 12 } });
    fireEvent.click(screen.getByLabelText("아주 크게"));
    rerenderWith({ card: useWorkspace.getState().cards[0] });
    expect((screen.getByLabelText("글자 크기 px") as HTMLInputElement).value).toBe("44");
    expect(screen.getByLabelText("아주 크게").getAttribute("aria-pressed")).toBe("true");
  });

  it("새 텍스트는 220×130 칸으로 시작하고 글을 쳐도 폭이 그대로다", async () => {
    const offsetSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 900);
    try {
      const id = useWorkspace.getState().addCardAt("textbox", 0, 0);
      const created = useWorkspace.getState().cards.find((c) => c.id === id)!;
      const { container, rerenderWith } = renderCard("textbox", { content: "", editing: true, card: created });
      const root = container.querySelector("[data-textbox-root]") as HTMLElement;
      expect(created.width).toBe(220);
      expect(root.style.minHeight).toBe("130px");
      for (const text of ["오", "오늘 할", "오늘 할 일 정리하기, 길게 길게 이어지는 설명 한 줄"]) {
        useWorkspace.getState().setContent(id, text);
        rerenderWith({ content: text, card: useWorkspace.getState().cards.find((c) => c.id === id)! });
        await act(async () => { await Promise.resolve(); });
        expect(useWorkspace.getState().cards.find((c) => c.id === id)!.width).toBe(220);
      }
    } finally {
      offsetSpy.mockRestore();
    }
  });
});
