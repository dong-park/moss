import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// OPFS putBlob은 브라우저 전용 — jsdom엔 없으므로 스텁(나머지 opfs는 실제 유지).
vi.mock("@/state/db/opfs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/db/opfs")>();
  return { ...actual, putBlob: vi.fn(async (filename: string) => `opfs:${filename}`) };
});

import { useWorkspace, SYSTEM_BOARD_ID } from "@/state/workspace";
import { useStorage } from "@/state/storage";
import { resetDB } from "@/state/db/schema";
import { countBlocks } from "@/state/blocks";
import { flushAll, flushCard } from "@/state/cardPersist";
import { putBlob } from "@/state/db/opfs";
import { configureAttachments, resetAttachments } from "@/state/share/attachments";
import { resetShareStore, useShare } from "@/state/share/store";
import { useAuth } from "@/state/auth";
import { configureAIClient } from "@/state/ai/client";
import type { BoardFile, FilesApi } from "@/state/share/files";
import { dispatchOp, type BridgeNote } from "@/state/bridge/mossBridge";
import { UNTRACKED_ORIGIN } from "@/state/ydoc/origin";

// 1x1 PNG.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// storage 미초기화 → persistCard는 no-op. dispatchOp는 in-memory store만 검증한다.
beforeEach(() => {
  useStorage.setState({ initialized: false });
  useWorkspace.setState({
    cards: [],
    selectedIds: [],
    editingId: null,
    expandedCardId: null,
    currentBoardId: SYSTEM_BOARD_ID,
  });
});

describe("dispatchOp", () => {
  it("ping → connected + 현재 보드 id", async () => {
    const r = (await dispatchOp("ping")) as {
      connected: boolean;
      boardId: string;
      cards: number;
    };
    expect(r.connected).toBe(true);
    expect(r.boardId).toBe(SYSTEM_BOARD_ID);
    expect(r.cards).toBe(0);
  });

  it("notes.create → 카드가 store에 추가되고 id 반환", async () => {
    const r = (await dispatchOp("notes.create", { content: "안녕" })) as { id: string };
    expect(r.id).toBeTruthy();
    const cards = useWorkspace.getState().cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]!.content).toBe("안녕");
    expect(cards[0]!.kind).toBe("text");
    // 프로그래매틱 생성은 편집/선택을 남기지 않는다.
    expect(useWorkspace.getState().editingId).toBeNull();
    expect(useWorkspace.getState().selectedIds).toHaveLength(0);
  });

  it("notes.create → x/y 좌표 반영, 기본값 40", async () => {
    await dispatchOp("notes.create", { content: "a", x: 100, y: 200 });
    await dispatchOp("notes.create", { content: "b" });
    const cards = useWorkspace.getState().cards;
    expect({ x: cards[0]!.x, y: cards[0]!.y }).toEqual({ x: 100, y: 200 });
    expect({ x: cards[1]!.x, y: cards[1]!.y }).toEqual({ x: 40, y: 40 });
  });

  it("notes.create width/height → 폭만 반영, height는 정사각으로 강제", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "긴 메모",
      width: 700,
      height: 200,
    })) as { id: string };
    const card = useWorkspace.getState().cards.find((c) => c.id === r.id)!;
    expect(card.width).toBe(700);
    expect(card.height).toBe(700);
    expect(card.content).toBe("긴 메모");
  });

  it("notes.create blocks[image] → ![](opfs://..) 문단 단독 + width 720 기본", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "사진 메모",
      blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/png" }],
    })) as { id: string; kind: string };
    expect(r.kind).toBe("text");
    const card = useWorkspace.getState().cards.find((c) => c.id === r.id)!;
    expect(card.kind).toBe("text");
    expect(card.content).toContain("사진 메모");
    expect(card.content).toMatch(/!\[\]\(opfs:\/\/.+\)/);
    expect(card.width).toBe(720);
    expect(countBlocks(card.content).image).toBe(1);
  });

  it("notes.create blocks[image] placeholder → {{이름}} 치환, 블록 단독 유지", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "위\n\n{{shot}}\n\n아래",
      blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/png", placeholder: "shot" }],
    })) as { id: string };
    const content = useWorkspace.getState().cards.find((c) => c.id === r.id)!.content;
    expect(content).not.toContain("{{shot}}");
    expect(content).toMatch(/위\n\n!\[\]\(opfs:\/\/.+\)\n\n아래/);
    expect(countBlocks(content).image).toBe(1);
  });

  it("notes.create blocks[link] → text 카드 + [url](url \"moss-link\")", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "",
      blocks: [{ type: "link", url: "https://example.com" }],
    })) as { kind: string };
    expect(r.kind).toBe("text");
    const card = useWorkspace.getState().cards[0]!;
    expect(card.kind).toBe("text");
    expect(card.content).toContain('[https://example.com](https://example.com "moss-link")');
    expect(countBlocks(card.content).link).toBe(1);
  });

  it("notes.create blocks[link] 허용 안 하는 스킴 → throw, 카드 없음", async () => {
    await expect(
      dispatchOp("notes.create", {
        content: "",
        blocks: [{ type: "link", url: "javascript:alert(1)" }],
      }),
    ).rejects.toThrow("허용하지 않는 링크");
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("notes.create blocks[audio] → [녹음](opfs://.. \"moss-audio\")", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "",
      blocks: [{ type: "audio", dataBase64: "AAAA", mimeType: "audio/mpeg" }],
    })) as { kind: string };
    expect(r.kind).toBe("text");
    const content = useWorkspace.getState().cards[0]!.content;
    expect(content).toMatch(/\[녹음\]\(opfs:\/\/.+ "moss-audio"\)/);
    expect(countBlocks(content).audio).toBe(1);
  });

  it("notes.create blocks[file] → [원본 파일명](..), 파일명 없으면 기본 라벨", async () => {
    await dispatchOp("notes.create", {
      content: "",
      blocks: [
        { type: "file", dataBase64: "AAAA", mimeType: "application/pdf", filename: "문서.pdf" },
      ],
    });
    const content = useWorkspace.getState().cards[0]!.content;
    expect(content).toContain('[문서.pdf](opfs://');
    expect(content).toContain('"moss-file")');
    expect(countBlocks(content).file).toBe(1);

    await dispatchOp("notes.create", {
      content: "",
      blocks: [{ type: "file", dataBase64: "AAAA", mimeType: "application/pdf" }],
    });
    const c2 = useWorkspace.getState().cards[1]!.content;
    expect(c2).toContain("[파일](opfs://");
    expect(c2).not.toContain("[](");
    expect(countBlocks(c2).file).toBe(1);
  });

  it("notes.create placeholder in fence → 치환하지 않고 append", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "```\n{{ph}}\n```",
      blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/png", placeholder: "ph" }],
    })) as { id: string };
    const content = useWorkspace.getState().cards.find((c) => c.id === r.id)!.content;
    expect(content).toContain("```\n{{ph}}\n```");
    expect(countBlocks(content).image).toBe(1);
    expect(content).toMatch(/```\n\{\{ph\}\}\n```\n\n!\[\]\(opfs:\/\//);
  });

  it("notes.create 삽입 md가 다음 placeholder에 재매칭되지 않는다", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "{{b}}\n\n{{a}}",
      blocks: [
        {
          type: "file",
          dataBase64: "AAAA",
          mimeType: "application/pdf",
          filename: "doc.pdf",
        },
        { type: "image", dataBase64: PNG_B64, mimeType: "image/png", placeholder: "a" },
      ],
    })) as { id: string };
    const content = useWorkspace.getState().cards.find((c) => c.id === r.id)!.content;
    expect(countBlocks(content).image).toBe(1);
    expect(countBlocks(content).file).toBe(1);
    expect(content).toMatch(/!\[\]\(opfs:\/\/.+\)\n\n\[doc\.pdf\]/);
  });

  it("notes.create 여러 블록 → 글과 블록이 순서대로 들어간다", async () => {
    const r = (await dispatchOp("notes.create", {
      content: "앞글",
      blocks: [
        { type: "link", url: "https://a.com" },
        { type: "image", dataBase64: PNG_B64, mimeType: "image/png" },
      ],
    })) as { id: string };
    const content = useWorkspace.getState().cards.find((c) => c.id === r.id)!.content;
    const linkIdx = content.indexOf("https://a.com");
    const imgIdx = content.indexOf("![");
    expect(linkIdx).toBeGreaterThan(-1);
    expect(imgIdx).toBeGreaterThan(linkIdx);
    expect(countBlocks(content).link).toBe(1);
    expect(countBlocks(content).image).toBe(1);
  });

  it("notes.create 이미지 MIME 미지원 → throw, 카드 없음", async () => {
    await expect(
      dispatchOp("notes.create", {
        content: "",
        blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/bmp" }],
      }),
    ).rejects.toThrow("지원하지 않는 이미지 형식");
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("notes.create 이미지 10MB 초과 → throw, OPFS 기록 없음", async () => {
    vi.mocked(putBlob).mockClear();
    const big = "A".repeat(15_000_000);
    await expect(
      dispatchOp("notes.create", {
        content: "",
        blocks: [{ type: "image", dataBase64: big, mimeType: "image/png" }],
      }),
    ).rejects.toThrow("이미지가 너무 큽니다");
    expect(putBlob).not.toHaveBeenCalled();
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("notes.create kind=link|mindmap → throw(옛 독립 카드 금지)", async () => {
    await expect(dispatchOp("notes.create", { content: "x", kind: "link" })).rejects.toThrow(
      "지원하지 않는 kind",
    );
    await expect(dispatchOp("notes.create", { content: "x", kind: "mindmap" })).rejects.toThrow(
      "지원하지 않는 kind",
    );
    expect(useWorkspace.getState().cards).toHaveLength(0);
  });

  it("옛 첨부/마인드맵 op → 알 수 없는 op", async () => {
    await expect(
      dispatchOp("notes.createImage", { dataBase64: PNG_B64, mimeType: "image/png" }),
    ).rejects.toThrow("알 수 없는 op");
    await expect(
      dispatchOp("notes.createAudio", { dataBase64: "AAAA", mimeType: "audio/mpeg" }),
    ).rejects.toThrow("알 수 없는 op");
    await expect(dispatchOp("notes.createFile", { dataBase64: "AAAA" })).rejects.toThrow(
      "알 수 없는 op",
    );
    await expect(dispatchOp("notes.createMindmap", { tree: { text: "x" } })).rejects.toThrow(
      "알 수 없는 op",
    );
  });

  it("notes.createComment는 삭제된 op — 알 수 없는 op로 거부", async () => {
    await expect(dispatchOp("notes.createComment", { content: "x" })).rejects.toThrow(
      "알 수 없는 op",
    );
  });

  it("notes.list → BridgeNote 배열", async () => {
    await dispatchOp("notes.create", { content: "x" });
    const list = (await dispatchOp("notes.list")) as BridgeNote[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ content: "x", kind: "text" });
    expect(list[0]).toHaveProperty("id");
    expect(list[0]).toHaveProperty("width");
  });

  it("notes.get → id로 단건 조회, 없으면 throw", async () => {
    const { id } = (await dispatchOp("notes.create", { content: "z" })) as { id: string };
    const got = (await dispatchOp("notes.get", { id })) as BridgeNote;
    expect(got.content).toBe("z");
    await expect(dispatchOp("notes.get", { id: "nope" })).rejects.toThrow("찾을 수 없습니다");
  });

  it("notes.update → 본문 교체, 없으면 throw", async () => {
    const { id } = (await dispatchOp("notes.create", { content: "old" })) as { id: string };
    await dispatchOp("notes.update", { id, content: "new" });
    expect(useWorkspace.getState().cards[0]!.content).toBe("new");
    await expect(dispatchOp("notes.update", { id: "nope", content: "x" })).rejects.toThrow(
      "찾을 수 없습니다",
    );
  });

  it("손으로 붙인 벽: 메모·사진 기울기 저장", async () => {
    const { id: m } = (await dispatchOp("notes.create", { title: "a", x: 40, y: 40, width: 200, rotation: -1.7 })) as { id: string };
    const { id: p } = (await dispatchOp("photos.create", {
      dataBase64: PNG_B64, mimeType: "image/png", x: 300, y: 40, width: 120, rotation: 2.3,
    })) as { id: string };
    const cards = useWorkspace.getState().cards;
    expect(cards.find((c) => c.id === m)!.rotation).toBe(-1.7);
    expect(cards.find((c) => c.id === p)!.rotation).toBe(2.3);
  });

  it("photos.create → 비율 지킨 사진 카드, 캡션, 판 소속", async () => {
    const { id: frame } = (await dispatchOp("frames.create", { x: 0, y: 0, width: 700, height: 500 })) as { id: string };
    const { id } = (await dispatchOp("photos.create", {
      dataBase64: PNG_B64, mimeType: "image/png", naturalW: 400, naturalH: 600,
      x: 40, y: 40, width: 200, caption: "라뮤즈 씬",
    })) as { id: string };
    const p = useWorkspace.getState().cards.find((c) => c.id === id)!;
    expect([p.kind, p.width, p.height, p.content, p.frameId]).toEqual(["photo", 200, 300, "라뮤즈 씬", frame]);
    expect(p.attachmentRef).toBeTruthy();
    await expect(dispatchOp("photos.create", { dataBase64: PNG_B64, mimeType: "image/tiff" })).rejects.toThrow("형식");
    await expect(dispatchOp("photos.create", { boardId: "b-o", dataBase64: PNG_B64, mimeType: "image/png" })).rejects.toThrow("현재 보드");
  });

  it("frames.create → 판 크기·이름, 그 안에 만든 메모는 판 소속과 색을 갖는다", async () => {
    const { id: frame } = (await dispatchOp("frames.create", {
      x: 0, y: 0, width: 700, height: 300, name: "예식장",
    })) as { id: string };
    const f = useWorkspace.getState().cards.find((c) => c.id === frame)!;
    expect([f.kind, f.width, f.height]).toEqual(["frame", 700, 300]);
    expect(f.content).toContain("예식장");
    const { id } = (await dispatchOp("notes.create", {
      title: "확정", x: 32, y: 32, width: 200, color: "lime",
    })) as { id: string };
    const m = useWorkspace.getState().cards.find((c) => c.id === id)!;
    expect([m.frameId, m.color]).toEqual([frame, "lime"]);
    await expect(dispatchOp("notes.create", { title: "x", color: "red" })).rejects.toThrow("메모 색");
    await expect(dispatchOp("frames.create", { boardId: "b-other" })).rejects.toThrow("현재 보드");
  });

  it("notes.create/update title → 앞면 제목 반영, 본문은 그대로", async () => {
    const { id } = (await dispatchOp("notes.create", {
      content: "본문",
      title: "  예식장\n계약  ",
    })) as { id: string };
    expect(useWorkspace.getState().cards[0]!.title).toBe("예식장 계약");
    expect(((await dispatchOp("notes.list")) as BridgeNote[])[0]!.title).toBe("예식장 계약");

    await dispatchOp("notes.update", { id, title: "새 제목" });
    const card = useWorkspace.getState().cards[0]!;
    expect(card.title).toBe("새 제목");
    expect(card.content).toBe("본문");

    await dispatchOp("notes.update", { id, title: "" });
    expect(useWorkspace.getState().cards[0]!.title).toBeUndefined();
    await expect(dispatchOp("notes.update", { id })).rejects.toThrow("하나는 필요합니다");
  });

  it("notes.update x/y/width → 메모를 옮기고 정사각형으로 줄인다", async () => {
    const { id } = (await dispatchOp("notes.create", { content: "본문", width: 720 })) as { id: string };
    await dispatchOp("notes.update", { id, x: 300, y: 400, width: 240 });
    const card = useWorkspace.getState().cards[0]!;
    expect([card.x, card.y, card.width, card.height]).toEqual([300, 400, 240, 240]);
    expect(card.content).toBe("본문");
  });

  it("notes.delete → 카드 제거, 없으면 throw", async () => {
    const { id } = (await dispatchOp("notes.create", { content: "bye" })) as { id: string };
    await dispatchOp("notes.delete", { id });
    expect(useWorkspace.getState().cards).toHaveLength(0);
    await expect(dispatchOp("notes.delete", { id: "nope" })).rejects.toThrow("찾을 수 없습니다");
  });

  it("알 수 없는 op → throw", async () => {
    await expect(dispatchOp("notes.frobnicate")).rejects.toThrow("알 수 없는 op");
  });

  describe("ai.preview", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("in-page fetch로 /api/preview 호출(same-origin)", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify({ title: "예시" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const r = (await dispatchOp("ai.preview", { url: "https://example.com" })) as {
        title: string;
      };
      expect(r.title).toBe("예시");
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/preview?url=${encodeURIComponent("https://example.com")}`,
      );
    });

    it("url 없으면 throw", async () => {
      await expect(dispatchOp("ai.preview", {})).rejects.toThrow("url이 필요");
    });

    it("non-ok 응답 → throw", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("forbidden", { status: 403 })),
      );
      await expect(dispatchOp("ai.preview", { url: "https://x.com" })).rejects.toThrow("403");
    });
  });

  describe("ai.embed / ai.summarize / ai.connectionLabel (탭 로그인 세션)", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      configureAIClient({ fetcher: realFetch });
    });

    function stubFetch(body: unknown, status = 200) {
      const m = vi.fn(async (...args: [string, RequestInit?]) => (void args, new Response(JSON.stringify(body), { status })));
      vi.stubGlobal("fetch", m);
      configureAIClient({ fetcher: m as unknown as typeof fetch });
      return m;
    }
    function withSession() {
      vi.spyOn(useAuth.getState(), "ensureSession").mockResolvedValue({
        accessToken: "tok-1",
      } as never);
    }
    function authOf(m: ReturnType<typeof stubFetch>) {
      const init = m.mock.calls[0]![1] as RequestInit;
      return (init.headers as Record<string, string>).Authorization;
    }

    it("embed: Bearer를 달아 보내고 결과에 토큰이 없다", async () => {
      withSession();
      const m = stubFetch({ vectors: [[1]], tokensUsed: 1, mocked: false });
      const r = await dispatchOp("ai.embed", { texts: ["a"] });
      expect(m.mock.calls[0]![0]).toBe("/api/ai/embed");
      expect(authOf(m)).toBe("Bearer tok-1");
      expect(JSON.stringify(r)).not.toContain("tok-1");
    });

    it("summarize: Bearer를 달아 보낸다", async () => {
      withSession();
      const m = stubFetch({ text: "요약", tokensUsed: 1, mocked: false });
      const r = (await dispatchOp("ai.summarize", { texts: ["a"], kind: "flow" })) as { text: string };
      expect(r.text).toBe("요약");
      expect(m.mock.calls[0]![0]).toBe("/api/ai/summarize");
      expect(authOf(m)).toBe("Bearer tok-1");
    });

    it("connectionLabel: Bearer를 달아 보낸다", async () => {
      withSession();
      const m = stubFetch({ label: "관련", tokensUsed: 1, mocked: false });
      const r = (await dispatchOp("ai.connectionLabel", { textA: "x", textB: "y" })) as { label: string };
      expect(r.label).toBe("관련");
      expect(m.mock.calls[0]![0]).toBe("/api/ai/connection-label");
      expect(authOf(m)).toBe("Bearer tok-1");
    });

    it("로그인 세션이 없으면 토큰 없이 가고 서버 401이 오류로 올라온다", async () => {
      vi.spyOn(useAuth.getState(), "ensureSession").mockRejectedValue(new Error("no session"));
      const m = stubFetch({ error: "unauthorized" }, 401);
      await expect(dispatchOp("ai.embed", { texts: ["a"] })).rejects.toThrow("401");
      expect(authOf(m)).toBeUndefined();
    });

    it("잘못된 인자는 거부한다", async () => {
      await expect(dispatchOp("ai.embed", {})).rejects.toThrow("texts");
      await expect(dispatchOp("ai.summarize", { texts: ["a"], kind: "x" })).rejects.toThrow("kind");
      await expect(dispatchOp("ai.connectionLabel", { textA: "x" })).rejects.toThrow("textB");
    });
  });

  describe("boards (useWorkspace 액션 경유)", () => {
    it("boards.list → 사용자 보드 + current", async () => {
      useWorkspace.setState({
        boards: [
          { id: "b1", name: "아이디어" },
          { id: "b2", name: "초안" },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ] as any,
        currentBoardId: "b1",
      });
      const r = (await dispatchOp("boards.list")) as {
        boards: { id: string; name: string }[];
        current: string;
      };
      expect(r.boards).toEqual([
        { id: "b1", name: "아이디어", folderId: null },
        { id: "b2", name: "초안", folderId: null },
      ]);
      expect(r.current).toBe("b1");
    });

    it("boards.create → createBoard 호출 + id 반환", async () => {
      const createBoard = vi.fn(async () => {
        useWorkspace.setState({ currentBoardId: "b-new" });
        return "b-new";
      });
      useWorkspace.setState({ createBoard });
      const r = (await dispatchOp("boards.create", { name: "새 보드" })) as { id: string };
      expect(createBoard).toHaveBeenCalledWith("새 보드");
      expect(r.id).toBe("b-new");
    });

    it("boards.create folderId → 만든 캔버스를 그 폴더로 옮긴다", async () => {
      const createBoard = vi.fn(async () => {
        useWorkspace.setState({ currentBoardId: "b-in" });
        return "b-in";
      });
      const moveBoardToFolder = vi.fn(async () => {});
      const real = useWorkspace.getState().moveBoardToFolder;
      useWorkspace.setState({ createBoard, moveBoardToFolder });
      try {
        const r = (await dispatchOp("boards.create", { name: "안", folderId: "f-1" })) as {
          id: string;
          folderId: string | null;
        };
        expect(moveBoardToFolder).toHaveBeenCalledWith("b-in", "f-1");
        expect(r).toEqual({ id: "b-in", folderId: "f-1" });
      } finally {
        useWorkspace.setState({ moveBoardToFolder: real });
      }
    });

    it("boards.create folderId — 만들기가 거절돼 지금 보드 id 가 오면 그 보드를 옮기지 않는다", async () => {
      useWorkspace.setState({ boards: [{ id: "b-cur", name: "지금" }] as never, currentBoardId: "b-cur" });
      const createBoard = vi.fn(async () => "b-cur"); // 이전 중·한도 — 지금 보드 id 를 돌려준다
      const moveBoardToFolder = vi.fn(async () => {});
      const real = useWorkspace.getState().moveBoardToFolder;
      useWorkspace.setState({ createBoard, moveBoardToFolder });
      try {
        await expect(dispatchOp("boards.create", { name: "안", folderId: "f-1" })).rejects.toThrow(
          "만들지 못해",
        );
        expect(moveBoardToFolder).not.toHaveBeenCalled();
      } finally {
        useWorkspace.setState({ moveBoardToFolder: real });
      }
    });

    it("boards.create → 라우터 전환(보드 로딩)이 끝난 뒤에야 돌려준다", async () => {
      // 라우터 경유: createBoard는 URL만 바꾸고 먼저 돌아오고, 로딩은 나중에 끝난다.
      const createBoard = vi.fn(async () => {
        setTimeout(() => useWorkspace.setState({ currentBoardId: "b-late" }), 20);
        return "b-late";
      });
      useWorkspace.setState({ createBoard });
      await dispatchOp("boards.create", { name: "늦은 보드" });
      expect(useWorkspace.getState().currentBoardId).toBe("b-late");
    });

    it("boards.rename → renameBoard 호출, 인자 검증", async () => {
      const renameBoard = vi.fn(async () => {});
      useWorkspace.setState({ renameBoard });
      await dispatchOp("boards.rename", { id: "b1", name: "바뀐 이름" });
      expect(renameBoard).toHaveBeenCalledWith("b1", "바뀐 이름");
      await expect(dispatchOp("boards.rename", { id: "b1" })).rejects.toThrow("필요");
    });

    it("boards.delete → removeBoard 호출", async () => {
      const removeBoard = vi.fn(async () => {});
      useWorkspace.setState({ removeBoard });
      await dispatchOp("boards.delete", { id: "b1" });
      expect(removeBoard).toHaveBeenCalledWith("b1");
    });

    it("boards.delete 현재 보드 → 시스템 보드 전환이 끝난 뒤에야 돌려준다", async () => {
      useWorkspace.setState({ currentBoardId: "b-cur" });
      const removeBoard = vi.fn(async () => {
        setTimeout(() => useWorkspace.setState({ currentBoardId: SYSTEM_BOARD_ID }), 20);
      });
      useWorkspace.setState({ removeBoard });
      await dispatchOp("boards.delete", { id: "b-cur" });
      expect(useWorkspace.getState().currentBoardId).toBe(SYSTEM_BOARD_ID);
    });

    it("boards.switch → setCurrentBoard 호출 + 현재 보드 반환", async () => {
      const setCurrentBoard = vi.fn(async (id: string) => {
        useWorkspace.setState({ currentBoardId: id });
      });
      useWorkspace.setState({ setCurrentBoard });
      const r = (await dispatchOp("boards.switch", { id: "b2" })) as { currentBoardId: string };
      expect(setCurrentBoard).toHaveBeenCalledWith("b2");
      expect(r.currentBoardId).toBe("b2");
    });
  });

  describe("connections (storage 데이터 경로)", () => {
    it("connections.list → loadConnections(noteId 필터)", async () => {
      const conn = {
        id: "x1",
        sourceNoteId: "a",
        targetNoteId: "b",
        source: "manual" as const,
        status: "active" as const,
        createdAt: 0,
      };
      const loadConnections = vi.fn(async () => [conn]);
      useStorage.setState({ loadConnections });
      const r = await dispatchOp("connections.list", { noteId: "n1" });
      expect(loadConnections).toHaveBeenCalledWith(["n1"]);
      expect(r).toEqual([conn]);
      await dispatchOp("connections.list", {});
      expect(loadConnections).toHaveBeenLastCalledWith(undefined);
    });

    it("connections.create → saveConnection(source/target), id 생성", async () => {
      const saveConnection = vi.fn(async () => {});
      useStorage.setState({ saveConnection });
      const r = (await dispatchOp("connections.create", {
        sourceNoteId: "a",
        targetNoteId: "b",
        label: "관련",
      })) as { id: string };
      expect(r.id).toMatch(/^cx-/);
      expect(saveConnection).toHaveBeenCalledWith(
        expect.objectContaining({ sourceNoteId: "a", targetNoteId: "b", label: "관련" }),
        // cmd-z-undo n4: 브리지 쓰기는 기록 안 하는 origin으로 문서까지 간다.
        { origin: UNTRACKED_ORIGIN },
      );
      await expect(
        dispatchOp("connections.create", { sourceNoteId: "a" }),
      ).rejects.toThrow("필요");
    });

    it("connections.create 현재 보드 두 카드 → 화면 연결선, 변·라벨 반영, 선택은 비움", async () => {
      useStorage.setState({ saveConnection: vi.fn(async () => {}) });
      const { id: a } = (await dispatchOp("notes.create", { content: "A", x: 0, y: 0 })) as { id: string };
      const { id: b } = (await dispatchOp("notes.create", { content: "B", x: 600, y: 0 })) as { id: string };
      const { id } = (await dispatchOp("connections.create", {
        sourceNoteId: a,
        targetNoteId: b,
        label: "근거",
      })) as { id: string };
      const conn = useWorkspace.getState().connections.find((c) => c.id === id)!;
      expect([conn.sourceSide, conn.targetSide, conn.label]).toEqual(["right", "left", "근거"]);
      expect(useWorkspace.getState().selectedConnectionId).toBeNull();

      const { id: up } = (await dispatchOp("connections.create", {
        sourceNoteId: b,
        targetNoteId: a,
        sourceSide: "top",
        targetSide: "top",
      })) as { id: string };
      const c2 = useWorkspace.getState().connections.find((c) => c.id === up)!;
      expect([c2.sourceSide, c2.targetSide]).toEqual(["top", "top"]);
    });

    it("connections.delete → removeConnection 호출", async () => {
      const removeConnection = vi.fn(async () => {});
      useStorage.setState({ removeConnection });
      await dispatchOp("connections.delete", { id: "x1" });
      expect(removeConnection).toHaveBeenCalledWith("x1", { origin: UNTRACKED_ORIGIN });
    });
  });

  // 실제 fake-indexeddb로 현재 보드가 아닌 보드를 직접 타겟.
  describe("현재-보드 외 직접 타겟 (real DB)", () => {
    beforeEach(async () => {
      Object.defineProperty(navigator, "storage", {
        value: {
          persist: vi.fn(async () => true),
          persisted: vi.fn(async () => false),
          estimate: vi.fn(async () => ({ usage: 0, quota: 1000 })),
          getDirectory: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
      await useStorage.getState().init();
      useWorkspace.setState({ cards: [], currentBoardId: SYSTEM_BOARD_ID });
    });
    afterEach(async () => {
      // 300ms 디바운스에 걸린 저장이 DB를 닫은 뒤나 다음 테스트의 새 DB에서 터지지 않게 먼저 비운다.
      await flushAll();
      await resetDB();
      resetShareStore();
      resetAttachments();
      useStorage.setState({ initialized: false, settings: null, quota: null });
    });

    it("notes.create boardId → 그 보드 DB에 저장, 현재 store엔 없음", async () => {
      const r = (await dispatchOp("notes.create", {
        content: "딴 보드 카드",
        boardId: "b-other",
      })) as { id: string; boardId: string | null };
      expect(r.boardId).toBe("b-other");
      expect(useWorkspace.getState().cards).toHaveLength(0); // 현재(system) 화면 변화 없음
      const notes = await useStorage.getState().loadCards("b-other");
      expect(notes.map((n) => n.content)).toContain("딴 보드 카드");
    });

    it("notes.create title + boardId → 그 보드 DB에 제목 저장", async () => {
      await dispatchOp("notes.create", { content: "본문", title: "계약", boardId: "b-t" });
      const notes = await useStorage.getState().loadCards("b-t");
      expect(notes[0]!.title).toBe("계약");
    });

    it("notes.create blocks[link] + boardId → 그 보드에 text 카드 저장", async () => {
      const r = (await dispatchOp("notes.create", {
        content: "",
        blocks: [{ type: "link", url: "https://moss.app" }],
        boardId: "b-z",
      })) as { kind: string; boardId: string | null };
      expect(r.kind).toBe("text");
      const notes = await useStorage.getState().loadCards("b-z");
      expect(notes[0]!.kind).toBe("text");
      expect(notes[0]!.content).toContain('[https://moss.app](https://moss.app "moss-link")');
    });

    it("notes.list boardId → 그 보드만 반환, 현재 보드와 분리", async () => {
      await dispatchOp("notes.create", { content: "A", boardId: "b-x" });
      const other = (await dispatchOp("notes.list", { boardId: "b-x" })) as BridgeNote[];
      expect(other.map((n) => n.content)).toContain("A");
      const current = (await dispatchOp("notes.list")) as BridgeNote[];
      expect(current).toHaveLength(0);
    });

    it("notes.get/update/delete → id로 보드 무관 동작", async () => {
      const { id } = (await dispatchOp("notes.create", {
        content: "orig",
        boardId: "b-y",
      })) as { id: string };

      expect(((await dispatchOp("notes.get", { id })) as BridgeNote).content).toBe("orig");

      await dispatchOp("notes.update", { id, content: "changed" });
      expect(((await dispatchOp("notes.get", { id })) as BridgeNote).content).toBe("changed");

      await dispatchOp("notes.update", { id, title: "딴 보드 제목" });
      const got = (await dispatchOp("notes.get", { id })) as BridgeNote;
      expect(got.title).toBe("딴 보드 제목");
      expect(got.content).toBe("changed");

      await dispatchOp("notes.update", { id, x: 10, y: 20, width: 240 });
      const moved = (await dispatchOp("notes.get", { id })) as BridgeNote;
      expect([moved.x, moved.y, moved.width, moved.height]).toEqual([10, 20, 240, 240]);
      expect(moved.title).toBe("딴 보드 제목");

      await dispatchOp("notes.delete", { id });
      await expect(dispatchOp("notes.get", { id })).rejects.toThrow("찾을 수 없습니다");
    });

    it("notes.delete 타 보드 메모 → 휴지통 경로를 탄다 (AC-3)", async () => {
      const { id } = (await dispatchOp("notes.create", {
        content: "타보드",
        boardId: "b-trash",
      })) as { id: string };

      await dispatchOp("notes.delete", { id });

      const list = await useStorage.getState().listTrash();
      expect(list.map((e) => e.id)).toContain(id);
      expect(await useStorage.getState().loadCards("b-trash")).toHaveLength(0);
    });

    it("notes.delete 현재 보드 카드 → 휴지통 경로를 탄다 (AC-3)", async () => {
      const { id } = (await dispatchOp("notes.create", { content: "현재" })) as {
        id: string;
      };
      // setContent의 300ms 디바운스를 즉시 영속시킨다 — delete 뒤 늦은 저장이
      // note 행을 되살리는 경쟁을 막는다(테스트 결정성).
      await flushCard(id);
      await vi.waitFor(async () => {
        const notes = await useStorage.getState().loadCards(null);
        expect(notes.map((n) => n.id)).toContain(id);
      });

      await dispatchOp("notes.delete", { id });
      // ws.remove → trashNote(비동기)가 휴지통에 넣을 때까지 기다린다.
      await vi.waitFor(async () => {
        const list = await useStorage.getState().listTrash();
        expect(list.map((e) => e.id)).toContain(id);
      });
      expect(await useStorage.getState().loadCards(null)).toHaveLength(0);
    });

    // finder-folders N9: 파일함 카드 도구(notes.createBoard)는 없어졌다. 폴더·캔버스 도구가 대신한다.
    it("notes.createBoard 는 없는 op 다 — 파일함 카드를 만들지 않는다", async () => {
      await expect(dispatchOp("notes.createBoard", {})).rejects.toThrow("알 수 없는 op");
      expect(useWorkspace.getState().cards).toHaveLength(0);
    });

    it("folders.create·list·rename·move — 폴더 트리를 만들고 고친다", async () => {
      const a = (await dispatchOp("folders.create", { name: "웨딩" })) as { id: string };
      const b = (await dispatchOp("folders.create", { name: "청첩장", parentFolderId: a.id })) as {
        id: string;
        parentFolderId: string | null;
      };
      expect(b.parentFolderId).toBe(a.id);
      await dispatchOp("folders.rename", { id: b.id, name: "초대장" });
      await dispatchOp("folders.move", { id: b.id });
      const list = (await dispatchOp("folders.list")) as {
        folders: { id: string; name: string; parentFolderId: string | null }[];
      };
      expect(list.folders).toEqual(
        expect.arrayContaining([
          { id: a.id, name: "웨딩", parentFolderId: null },
          { id: b.id, name: "초대장", parentFolderId: null },
        ]),
      );
      // 폴더를 자기 아래로 옮기면 거부한다.
      await dispatchOp("folders.move", { id: b.id, parentFolderId: a.id });
      await expect(dispatchOp("folders.move", { id: a.id, parentFolderId: b.id })).rejects.toThrow();
    });

    it("boards.move — 캔버스를 폴더에 넣고 root 로 뺀다. boards.list 가 folderId 를 싣는다", async () => {
      await useStorage.getState().saveBoard({ id: "c-1", name: "식전영상", isSystem: false });
      useWorkspace.setState({ boards: await useStorage.getState().loadBoards() });
      const f = (await dispatchOp("folders.create", { name: "웨딩" })) as { id: string };

      await dispatchOp("boards.move", { id: "c-1", folderId: f.id });
      let list = (await dispatchOp("boards.list")) as { boards: { id: string; folderId: string | null }[] };
      expect(list.boards.find((b) => b.id === "c-1")?.folderId).toBe(f.id);

      await dispatchOp("boards.move", { id: "c-1" });
      list = (await dispatchOp("boards.list")) as { boards: { id: string; folderId: string | null }[] };
      expect(list.boards.find((b) => b.id === "c-1")?.folderId).toBeNull();
      // 기본 캔버스는 옮기지 못한다.
      await expect(dispatchOp("boards.move", { id: SYSTEM_BOARD_ID, folderId: f.id })).rejects.toThrow();
    });

    it("folders.delete — 폴더와 안의 캔버스를 함께 지운다", async () => {
      const f = (await dispatchOp("folders.create", { name: "지울 폴더" })) as { id: string };
      await useStorage.getState().saveBoard({ id: "c-in", name: "안", isSystem: false, folderId: f.id });

      await dispatchOp("folders.delete", { id: f.id });

      expect((await dispatchOp("folders.list")) as { folders: unknown[] }).toEqual({ folders: [] });
      expect((await useStorage.getState().loadBoards()).some((b) => b.id === "c-in")).toBe(false);
      useWorkspace.getState().clearFolderUndo();
    });

    it("boardId SYSTEM_BOARD_ID는 현재가 사용자 보드여도 시스템 보드를 타겟", async () => {
      useWorkspace.setState({ currentBoardId: "b-user" });
      await dispatchOp("notes.create", {
        content: "시스템행",
        boardId: SYSTEM_BOARD_ID,
      });
      const sys = await useStorage.getState().loadCards(SYSTEM_BOARD_ID);
      expect(sys.map((n) => n.content)).toContain("시스템행");
    });

    it("notes.update 존재하지 않는 id → throw(junk 생성 안 함)", async () => {
      await expect(dispatchOp("notes.update", { id: "ghost", content: "x" })).rejects.toThrow(
        "찾을 수 없습니다",
      );
      const all = await useStorage.getState().loadCards(null);
      expect(all).toHaveLength(0);
    });

    // n10w P1-1 — 첨부는 "현재 보드"가 아니라 op의 대상 보드로 올라가야 한다.
    it("notes.create boardId(공유 보드) blocks[image] → 대상 보드로 업로드", async () => {
      const upload = vi.fn<
        (boardId: string, file: Blob, filename: string, token: string) => Promise<BoardFile>
      >();
      upload.mockResolvedValue({ id: "f-1", name: "a.png", size: 3, contentType: "image/png" });
      configureAttachments({ files: { upload, download: vi.fn() } as unknown as FilesApi });
      const sessionSpy = vi
        .spyOn(useAuth.getState(), "ensureSession")
        .mockResolvedValue({ accessToken: "tok" } as never);
      useShare.setState({ byBoard: { "b-shared": { status: "shared", inviteToken: null } } });

      await dispatchOp("notes.create", {
        content: "",
        boardId: "b-shared",
        blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/png" }],
      });

      await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      expect(upload.mock.calls[0]![0]).toBe("b-shared");
      sessionSpy.mockRestore();
    });

    it("notes.create boardId(비공유) blocks[image] → 현재 보드가 공유여도 업로드하지 않는다", async () => {
      const upload = vi.fn<
        (boardId: string, file: Blob, filename: string, token: string) => Promise<BoardFile>
      >();
      upload.mockResolvedValue({ id: "f-1", name: "a.png", size: 3, contentType: "image/png" });
      configureAttachments({ files: { upload, download: vi.fn() } as unknown as FilesApi });
      const sessionSpy = vi
        .spyOn(useAuth.getState(), "ensureSession")
        .mockResolvedValue({ accessToken: "tok" } as never);
      useWorkspace.setState({ currentBoardId: "b-current" });
      // 현재 보드만 공유 상태 — 대상 비공유 보드의 첨부가 여기로 새면 안 된다.
      useShare.setState({ byBoard: { "b-current": { status: "shared", inviteToken: null } } });

      await dispatchOp("notes.create", {
        content: "",
        boardId: "b-target",
        blocks: [{ type: "image", dataBase64: PNG_B64, mimeType: "image/png" }],
      });

      expect(upload).not.toHaveBeenCalled();
      sessionSpy.mockRestore();
    });
  });
});
