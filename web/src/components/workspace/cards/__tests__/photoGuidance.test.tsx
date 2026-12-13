import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { useWorkspace, type Card } from "@/state/workspace";
import { IMAGE_ACCEPT, IMAGE_FORMAT_LABELS, MAX_IMAGE_BYTES } from "@/state/attachmentLimits";
import { storePhoto } from "../../canvasCapture";
import { PhotoCardContent } from "../photo/Content";
vi.mock("../../canvasCapture", () => ({ storePhoto: vi.fn() }));
vi.mock("../photo/usePhotoUrl", () => ({ usePhotoUrl: () => ({ state: "missing", url: null }) }));
const blank: Card = { id: "photo", kind: "photo", content: "", x: 0, y: 0, width: 240, height: 180 };
function mount() {
  useWorkspace.setState({ cards: [blank] });
  return render(<I18nProvider locale="ko"><PhotoCardContent card={blank} editing={false} onChange={vi.fn()} onCommitEdit={vi.fn()} /></I18nProvider>);
}
beforeEach(() => { vi.mocked(storePhoto).mockReset(); });
it("empty card is one photo button (no guidance text); types and limit stay on its tooltip; cancel leaves card empty", () => {
  const { container } = mount();
  // 2026-12-14 사용자 결정: 안내 글을 걷고 가운데 사진 그림 하나만 둔다.
  expect(container.querySelector("[data-attachment-guidance]")).toBeNull();
  const pick = screen.getByRole("button", { name: "사진 고르기" });
  expect(pick.querySelector("svg")).toBeTruthy();
  expect(pick.getAttribute("title")).toContain(IMAGE_FORMAT_LABELS);
  expect(pick.getAttribute("title")).toContain(`${MAX_IMAGE_BYTES / 1024 / 1024} MiB`);
  const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  fireEvent.click(pick);
  expect(clickSpy).toHaveBeenCalledTimes(1);
  clickSpy.mockRestore();
  const input = container.querySelector('input[type="file"]')!;
  expect(input.getAttribute("accept")).toBe(IMAGE_ACCEPT);
  fireEvent.change(input, { target: { files: [] } });
  expect(storePhoto).not.toHaveBeenCalled();
  expect(useWorkspace.getState().cards[0].attachmentRef).toBeUndefined();
});
it("local save is pending until storage completes and failed selection stays retryable", async () => {
  let finish!: (v: null) => void;
  vi.mocked(storePhoto).mockReturnValueOnce(new Promise(r => { finish = r; })).mockRejectedValueOnce(new Error("disk full"));
  const { container } = mount();
  const input = container.querySelector('input[type="file"]')!;
  const file = new File(["image"], "test.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [file] } });
  expect(screen.getByRole("status").textContent).toContain("이 기기에");
  expect(screen.getByRole("button", { name: "사진 고르기" })).toBeDisabled();
  await act(async () => { finish(null); });
  expect(screen.getByRole("alert").textContent).toContain("다시 선택");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "사진 고르기" })).toBeEnabled();
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(storePhoto).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "사진 고르기" })).toBeEnabled());
  expect(useWorkspace.getState().cards[0].attachmentRef).toBeUndefined();
});
