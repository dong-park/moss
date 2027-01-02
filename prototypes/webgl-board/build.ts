// bun build.ts → dist/moss-webgl-board.html (그림, 글꼴, 코드를 한 장에 넣는다)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const at = (p: string) => new URL(p, import.meta.url).pathname, b64 = (p: string) => readFileSync(at(p)).toString("base64");
const js = await Bun.build({ entrypoints: [at("src/main.ts")], target: "browser", minify: true });
if (!js.success) throw new AggregateError(js.logs);
const pack: Record<string, string> = { "pen.woff2": b64("../../web/src/app/fonts/NanumPenScript-Regular.woff2"), "calendar.jpg": b64("assets/calendar.jpg") };
for (const c of ["ffe29a", "fbcdb9", "bed4e4", "c9d9ba", "d9cbe4"]) pack[`text-${c}.webp`] = b64(`../../web/public/cards/v2/text-${c}.webp`);
for (let i = 0; i < 30; i++) pack[`photo-${i}.jpg`] = b64(`assets/photo-${i}.jpg`);
const code = (await js.outputs[0].text()).replaceAll("</script", "<\\/script");
const html = readFileSync(at("src/index.html"), "utf8").replace("__PACK__", () => JSON.stringify(pack)).replace("__JS__", () => code);
mkdirSync(at("dist"), { recursive: true }); writeFileSync(at("dist/moss-webgl-board.html"), html);
console.log("dist/moss-webgl-board.html", (html.length / 1e6).toFixed(1) + "MB");
