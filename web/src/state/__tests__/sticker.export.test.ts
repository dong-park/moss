import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import type { Note } from "@/state/db/schema";
import { buildJsonCanvas } from "@/state/export/jsonCanvasExport";
import { exportMarkdownZip } from "@/state/export/markdownExport";
import { partitionImportNotes } from "@/state/export/partitionImportNotes";

/* spec 210 — 스티커는 내보내기 글(Markdown·JSON Canvas)에 오르지 않고 moss 번들 가져오기는 받는다. */

const base = { boardId: null, x: 0, y: 0, width: 96, height: 96, aiOptOut: false, createdAt: 1, updatedAt: 1, lastVisitedAt: 1 };
const memo: Note = { ...base, id: "m1", kind: "text", rotation: 0, content: "메모 본문" };
const sticker: Note = { ...base, id: "s1", kind: "sticker", rotation: 12, content: "😀" };

describe("스티커 내보내기", () => {
  it("JSON Canvas에 스티커 노드가 없다", () => {
    const doc = buildJsonCanvas([memo, sticker], []);
    expect(doc.nodes.map((n) => n.id)).toEqual(["m1"]);
  });

  it("Markdown zip 어디에도 스티커 글자가 없다", async () => {
    const zip = await JSZip.loadAsync(await exportMarkdownZip([memo, sticker], []));
    const texts = await Promise.all(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.async("string")));
    expect(texts.join("\n")).toContain("메모 본문");
    expect(texts.join("\n")).not.toContain("😀");
  });

  it("moss 번들 가져오기는 스티커 행을 받는다", () => {
    const { accepted, skipped } = partitionImportNotes([memo, sticker]);
    expect(accepted.map((n) => n.id)).toEqual(["m1", "s1"]);
    expect(skipped).toEqual([]);
  });
});
