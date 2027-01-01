import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from "@milkdown/core";
import { commonmark } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";

/** 본문 마크다운을 메모 창과 같은 편집기로 열었을 때 보이는 글. 문단은 빈 줄, 줄바꿈은 \n 이다. */
export async function renderedText(markdown: string): Promise<string> {
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, document.createElement("div"));
      ctx.set(defaultValueCtx, markdown);
    })
    .use(commonmark)
    .use(gfm)
    .create();
  const { doc } = editor.ctx.get(editorViewCtx).state;
  const text = doc.textBetween(0, doc.content.size, "\n\n", (leaf) => (leaf.type.name === "hardbreak" ? "\n" : ""));
  await editor.destroy();
  return text;
}
