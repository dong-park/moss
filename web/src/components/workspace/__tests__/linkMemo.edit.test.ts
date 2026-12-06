import { beforeEach, expect, it, vi } from "vitest";
import { editLinkMemo, fillLinkMemo, loadLinkPreview } from "../linkMemo";
import { useShare } from "@/state/share/store";
import { useWorkspace, type Card } from "@/state/workspace";
import { fetchLinkPreview, type LinkContent } from "@/state/cardContent";
vi.mock("@/state/cardContent", async (original) => ({ ...await original<typeof import("@/state/cardContent")>(), fetchLinkPreview: vi.fn() }));

const content = () => useWorkspace.getState().cards[0]?.content;
const setContent = (c: string) => useWorkspace.setState({ cards: [{ ...useWorkspace.getState().cards[0], content: c }] });

beforeEach(() => {
  vi.mocked(fetchLinkPreview).mockReset();
  useShare.setState({ byBoard: {} });
  useWorkspace.setState({ currentBoardId: "wall", cards: [{ id: "a", kind: "text", width: 240, x: 0, y: 0, content: "" } as Card] });
});

it("새 링크에 제목을 붙이면 링크 블록 label이 그 제목이다", () => {
  expect(fillLinkMemo("a", "https://github.com/dong-park/moss", "moss 저장소")).toBe(true);
  expect(content()).toBe('[moss 저장소](https://github.com/dong-park/moss "moss-link")');
});

it("제목·주소를 고치면 content가 [제목](주소 \"moss-link\")로 바뀐다", () => {
  setContent('[Old](https://a.example "moss-link")');
  expect(editLinkMemo("a", "https://b.example/x", "새 제목")).toBe(true);
  expect(content()).toBe('[새 제목](https://b.example/x "moss-link")');
});

it("제목의 괄호·따옴표는 이스케이프되고 주소 앞뒤 공백은 지운다", () => {
  setContent('[Old](https://a.example "moss-link")');
  expect(editLinkMemo("a", "  https://b.example  ", 'a "b" (c)')).toBe(true);
  expect(content()).toBe('[a \\"b\\" \\(c\\)](https://b.example "moss-link")');
});

it("제목을 비우면 주소가 label이 된다", () => {
  setContent('[Old](https://a.example "moss-link")');
  expect(editLinkMemo("a", "https://a.example", "   ")).toBe(true);
  expect(content()).toBe('[https://a.example](https://a.example "moss-link")');
});

it("허용 밖 스킴이나 주소가 아닌 값은 저장하지 않는다", () => {
  const before = '[Old](https://a.example "moss-link")';
  setContent(before);
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://a.example", "file:///etc/passwd", "그냥 글", ""]) {
    expect(editLinkMemo("a", bad, "t")).toBe(false);
    expect(content()).toBe(before);
  }
  expect(fillLinkMemo("a", "javascript:alert(1)", "t")).toBe(false);
  expect(content()).toBe(before);
});

it("mailto는 허용한다", () => {
  setContent('[Old](https://a.example "moss-link")');
  expect(editLinkMemo("a", "mailto:me@example.com", "메일")).toBe(true);
  expect(content()).toBe('[메일](mailto:me@example.com "moss-link")');
});

it("사용자 제목이 있으면 loadLinkPreview가 덮지 않는다", async () => {
  setContent('[내 제목](https://a.example "moss-link")');
  vi.mocked(fetchLinkPreview).mockResolvedValue({ url: "https://a.example", title: "Remote" });
  expect(await loadLinkPreview("a")).toBe(false);
  expect(content()).toBe('[내 제목](https://a.example "moss-link")');
});

it("제목이 없으면 loadLinkPreview가 미리보기 제목을 채운다", async () => {
  setContent('[https://a.example](https://a.example "moss-link")');
  vi.mocked(fetchLinkPreview).mockResolvedValue({ url: "https://a.example", title: "Remote" });
  expect(await loadLinkPreview("a")).toBe(true);
  expect(content()).toBe('[Remote](https://a.example "moss-link")');
});

it("미리보기를 가져오는 사이 사용자가 제목을 붙이면 덮지 않는다", async () => {
  setContent('[https://a.example](https://a.example "moss-link")');
  let done!: (m: LinkContent) => void;
  vi.mocked(fetchLinkPreview).mockReturnValue(new Promise((r) => { done = r; }));
  const p = loadLinkPreview("a");
  editLinkMemo("a", "https://a.example", "내 제목");
  done({ url: "https://a.example", title: "Remote" });
  expect(await p).toBe(false);
  expect(content()).toBe('[내 제목](https://a.example "moss-link")');
});

it("공유 벽에서 제목을 붙여 만든 링크는 나중에 온 미리보기가 덮지 않는다", async () => {
  useShare.setState({ byBoard: { wall: { status: "shared", inviteToken: null } } });
  vi.mocked(fetchLinkPreview).mockResolvedValue({ url: "https://a.example", title: "Remote" });
  fillLinkMemo("a", "https://a.example", "내 제목");
  editLinkMemo("a", "https://a.example", "내 제목");
  await new Promise((r) => setTimeout(r, 0));
  expect(content()).toBe('[내 제목](https://a.example "moss-link")');
});

it("공유 벽에서 제목을 비우고 저장하면 미리보기 제목을 다시 가져온다", async () => {
  useShare.setState({ byBoard: { wall: { status: "shared", inviteToken: null } } });
  setContent('[내 제목](https://a.example "moss-link")');
  vi.mocked(fetchLinkPreview).mockResolvedValue({ url: "https://a.example", title: "Remote" });
  editLinkMemo("a", "https://a.example", "");
  await vi.waitFor(() => expect(content()).toBe('[Remote](https://a.example "moss-link")'));
});
