import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@/i18n/Provider";
import { encodeFrameContent } from "@/state/frameContent";
import { useWorkspace, type Card } from "@/state/workspace";
import { FrameCardContent } from "../Content";

vi.mock("../../photo/usePhotoUrl", () => ({ usePhotoUrl: () => ({ state: "missing", url: null }) }));

function card(): Card {
  return {
    id: "f1",
    kind: "frame",
    x: 0,
    y: 0,
    width: 320,
    height: 220,
    content: encodeFrameContent({ name: "판" }),
  };
}

const view = () =>
  render(
    <I18nProvider locale="ko">
      <FrameCardContent card={card()} />
    </I18nProvider>,
  );

afterEach(() => {
  cleanup();
  useWorkspace.setState({ simpleMode: false });
});

describe("FrameCardContent · 간편모드 (spec/simple-mode AC-2)", () => {
  it("평소에는 이름표가 보인다", () => {
    useWorkspace.setState({ simpleMode: false });
    const { container } = view();
    expect(container.querySelector("[data-frame-label]")).toBeTruthy();
  });

  it("간편모드에서는 이름표가 사라지고 판 선은 남는다", () => {
    useWorkspace.setState({ simpleMode: true });
    const { container } = view();
    expect(container.querySelector("[data-frame-label]")).toBeNull();
    expect(container.querySelector("[data-frame-line]")).toBeTruthy();
  });
});
