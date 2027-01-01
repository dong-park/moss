import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { MemoExpandDialog } from "@/components/workspace/cards/MemoExpandDialog";
import { addMemo, bootBoard, setupNavigatorStorage, teardown, ws } from "@/components/workspace/__tests__/undoTestKit";
import AboutPage from "../about/page";
import PrivacyPage from "../legal/privacy/page";
import TermsPage from "../legal/terms/page";

/**
 * 아이패드에서 펜으로 쓸 때 줌 막대의 '−'나 탭 이름이 선택되고 복사 메뉴가 떴다.
 * 선택은 body에서 끄고, 입력칸과 [data-selectable] 안에서만 켠다.
 *
 * jsdom은 user-select 상속과 -webkit-touch-callout을 계산하지 않는다. globals.css의 실제 규칙을
 * 읽어 "가장 가까운 선언"을 조상 쪽으로 찾는다. 브라우저 계산값은 PR의 화면 확인이 맡는다.
 */
const css = readFileSync(join(__dirname, "../globals.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");

type Prop = "-webkit-user-select" | "user-select" | "-webkit-touch-callout";

/** prop을 선언한 최상위 규칙들. 뒤에 온 규칙이 이긴다(이 규칙들의 선택자는 서로 겹치지 않는다). */
function rulesFor(prop: Prop) {
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) => {
    const value = body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`))?.[1].trim();
    if (!value) return [];
    return [{ selector: selector.trim(), value: value.replace(/\s*!important$/, ""), important: value.endsWith("!important") }];
  });
}

function effective(el: Element, prop: Prop): string | undefined {
  const rules = rulesFor(prop);
  for (let node: Element | null = el; node; node = node.parentElement) {
    const own = rules.filter((rule) => node!.matches(rule.selector)).at(-1);
    if (own) return own.value;
    if (prop !== "-webkit-touch-callout" && node.classList.contains("select-none")) return "none";
  }
  return undefined;
}

function expectSelectable(el: Element | null) {
  expect(el).toBeTruthy();
  expect(effective(el!, "user-select")).toBe("text");
  expect(effective(el!, "-webkit-user-select")).toBe("text");
}

function expectNotSelectable(el: Element | null) {
  expect(el).toBeTruthy();
  expect(effective(el!, "user-select")).toBe("none");
  expect(effective(el!, "-webkit-user-select")).toBe("none");
}

describe("글자 선택은 기본으로 꺼져 있다", () => {
  it("body 아래 글자와 단추는 선택되지 않고 길게 누르기 메뉴도 뜨지 않는다", () => {
    const { container } = render(<div><button>−</button></div>);
    expectNotSelectable(container.querySelector("button"));
    expect(effective(container.querySelector("button")!, "-webkit-touch-callout")).toBe("none");
  });

  it("선택이 꺼진 메모지 안이라도 입력칸과 편집 영역은 선택된다", () => {
    const { container } = render(
      <div className="select-none">
        <input defaultValue="제목" />
        <textarea defaultValue="본문" />
        <div contentEditable suppressContentEditableWarning>편집</div>
      </div>,
    );
    expectSelectable(container.querySelector("input"));
    expectSelectable(container.querySelector("textarea"));
    expectSelectable(container.querySelector("[contenteditable]"));
  });
});

describe("카드 앞면의 입력칸", () => {
  // 할 일·링크 앞면의 입력칸은 `all: unset`을 써서 user-select까지 되돌린다. 명시도도 더 높다.
  it("all: unset을 쓰는 입력칸에서도 선택이 켜진다", () => {
    expect(css).toMatch(/\.check input \{ all: unset/);
    const input = document.createElement("input");
    for (const prop of ["user-select", "-webkit-user-select"] as const) {
      expect(rulesFor(prop).find((rule) => input.matches(rule.selector))).toMatchObject({ value: "text", important: true });
    }
  });

  it("고치기 전의 할 일 글자는 메모지처럼 선택되지 않는다", () => {
    const { container } = render(<div className="select-none"><input readOnly value="할 일" /></div>);
    expectNotSelectable(container.querySelector("input"));
  });
});

describe("읽는 페이지의 본문은 선택된다", () => {
  it.each([
    ["소개", AboutPage],
    ["개인정보 처리방침", PrivacyPage],
    ["이용약관", TermsPage],
  ])("%s", (_name, Page) => {
    const { container } = render(<Page />);
    expectSelectable(container.querySelector("h1"));
    expectSelectable(container.querySelector("p"));
    expect(effective(container.querySelector("p")!, "-webkit-touch-callout")).toBe("default");
  });
});

describe("크게 연 메모", () => {
  beforeEach(() => {
    setupNavigatorStorage();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  });
  afterEach(async () => {
    cleanup();
    await teardown();
    vi.unstubAllGlobals();
  });

  async function open(mode: "read" | "edit") {
    await bootBoard("selection");
    const id = addMemo(0, 0);
    ws().setTitle(id, "제목 글자");
    ws().setContent(id, "본문 글자");
    render(<I18nProvider locale="ko"><MemoExpandDialog /></I18nProvider>);
    act(() => ws().setExpandedCard(id, mode));
    await waitFor(() => expect(document.querySelector(".ProseMirror p")).toBeTruthy());
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
  }

  it("읽기 상태의 제목과 본문은 선택되고 길게 누르기 메뉴가 뜬다", async () => {
    const dialog = await open("read");
    const body = dialog.querySelector(".ProseMirror p")!;
    expect(dialog.querySelector(".ProseMirror")!.getAttribute("contenteditable")).toBe("false");
    expectSelectable(body);
    expect(effective(body, "-webkit-touch-callout")).toBe("default");
    const title = [...dialog.querySelectorAll("div")].find(
      (el) => el.childElementCount === 0 && el.textContent === "제목 글자",
    );
    expectSelectable(title ?? null);
    expectNotSelectable(dialog.querySelector("button"));
  });

  it("편집 상태의 제목과 본문은 선택되고 펜·지우개 단추는 선택되지 않는다", async () => {
    const dialog = await open("edit");
    expectSelectable(dialog.querySelector(".ProseMirror p"));
    expectSelectable(dialog.querySelector("[data-memo-title-input]"));
    const tools = dialog.querySelectorAll("[data-memo-paper-tools] button");
    expect(tools.length).toBeGreaterThanOrEqual(2);
    tools.forEach(expectNotSelectable);
  });
});
