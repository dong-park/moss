import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as about from "../about/page";
import * as invite from "../j/[token]/page";
import * as board from "../b/[boardId]/page";
import manifest from "../manifest";
import { SITE_URL } from "../site";

const file = (p: string) => existsSync(path.join(process.cwd(), "public", p));

describe("공유 미리보기", () => {
  it("보드·초대 페이지는 자기 제목이나 설명을 내지 않는다", () => {
    for (const page of [invite, board] as Record<string, unknown>[]) {
      expect(page.metadata).toBeUndefined();
      expect(page.generateMetadata).toBeUndefined();
    }
    expect(about.metadata.openGraph).toBeUndefined();
  });

  it("미리보기 그림과 설치 아이콘 파일이 실제로 있다", () => {
    expect(SITE_URL).toMatch(/^https:\/\//);
    expect(file("/brand/og.png")).toBe(true);
    for (const icon of manifest().icons ?? []) expect(file(icon.src)).toBe(true);
  });
});
