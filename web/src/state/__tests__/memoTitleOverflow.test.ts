import { describe, expect, it } from "vitest";
import { plainToMarkdown, splitTitle } from "@/state/memoTitleOverflow";
import { renderedText } from "./renderedText";

describe("splitTitle", () => {
  it("줄바꿈·탭은 제목에서 공백 한 칸, 넘친 쪽에서는 그대로다", () => {
    const raw = `a\r\n\tb${"c".repeat(77)}\nd\n\ne`;
    expect(splitTitle(raw)).toEqual({ title: `a b${"c".repeat(77)}`, cut: raw.indexOf("\nd") });
  });
  it("80자 이하면 자르지 않는다", () => {
    expect(splitTitle("가".repeat(80))).toEqual({ title: "가".repeat(80), cut: 80 });
  });
});

describe("plainToMarkdown — 편집기로 열면 친 글자 그대로다", () => {
  const SAMPLES = [
    "# 제목 아님", "#태그", "- 목록", "* 별", "+ 더하기", "1. 첫째", "2) 둘째", "> 인용", "- [ ] 할 일", "---", "***", "===", "a\n===", "a\n---",
    "*기울임* **굵게** _밑줄_ __둘__ ~취소~ ~~둘~~ `코드` ```", "```js\ncode\n```", "~~~\nx\n~~~", "snake_case_name __init__.py",
    "<b>태그</b> <!-- 주석 --> <br />", "&amp; &copy; &#35; AT&T a&b;", "\\ 역슬래시 \\* C:\\temp\\", "끝\\\n다음",
    "[링크](https://a.com) ![그림](x.png) [참조] [^1] [[위키]]", "[참조]: https://a.com", "[^1]: 각주",
    "| a | b |\n| - | - |\n| 1 | 2 |", "a\n:-", "a | b\n:-- | --:", "a\n-", "a\n=",
    "https://a.com/x_y_z?a=1&b=*2*&copy=3#_h_ 끝", "(https://a.com/(x)_y~z~)", "www.a_b.com/x_y* www.a.com/한글_x", "http://한글.com/길_*a*",
    "메일 a_b@c.com _x_@d.com", "    들여쓰기\n      더\n\t탭", "끝 공백  \n다음 \n줄", "a  b   c", "빈 줄\n\n다음 문단\n\n\n셋째",
    "$x^2$ {중괄호} !느낌표! ![", "1986\\. 년", "1986. 년", "😀*🙂*_😀_", "a*b*c a**b** 가_나_다 _가_나",
  ];
  const visible = (s: string) => s.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n\n").trimEnd();

  it.each(SAMPLES)("%j", async (text) => {
    expect(await renderedText(plainToMarkdown(text))).toBe(visible(text));
    // 원래 본문 앞에 붙어도 서로 섞이지 않는다.
    expect(await renderedText(`${plainToMarkdown(text)}\n\n[참조]: https://x.com\n\n* 원래`)).toBe(`${visible(text)}\n\n원래`);
  });

  it("무작위로 섞은 기호도 잃지 않는다", async () => {
    const parts = ["*", "**", "_", "~", "`", "[", "]", "(", ")", "<", ">", "#", "-", "+", "=", "|", ":", "!", "&", "\\", "1.", " ", "  ", "\n", "\n\n", "a", "가", "https://a.com/_x", "www.b.com", "&lt;", "\t", "a@b.co", ".", "^", "🙂"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const bad: unknown[] = [];
    for (let i = 0; i < 400; i++) {
      const text = Array.from({ length: 14 }, () => parts[Math.floor(next() * parts.length)]).join("");
      if (!text.trim()) continue;
      const want = text.split("\n").map((l) => (l.trim() ? l : "")).join("\n").replace(/^\n+/, "").replace(/\n{2,}/g, "\n\n").trimEnd();
      const got = await renderedText(plainToMarkdown(text));
      if (got !== want) bad.push({ text, md: plainToMarkdown(text), got });
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it("평범한 글에는 역슬래시를 넣지 않는다", () => {
    const text = "회의 3.5시 (강남) - 준비물: 펜, 노트! snake_case https://a.com/x_y?a=1&b=2";
    expect(plainToMarkdown(text)).toBe(text);
  });
});
