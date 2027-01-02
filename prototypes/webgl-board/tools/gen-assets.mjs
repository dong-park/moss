// 시험용 사진 30장과 달력 배경을 직접 그린다. node tools/gen-assets.mjs
import { writeFileSync } from "node:fs";
import { chromium } from "./pw.mjs";
const b = await chromium.launch(), p = await b.newPage();
const save = async (name, fn, arg, q) => writeFileSync(new URL("../assets/" + name, import.meta.url), Buffer.from((await p.evaluate(fn, { arg, q })).split(",")[1], "base64"));
const photo = ({ arg: n, q }) => {
  let s = n * 7919 + 13; const r = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  const c = document.createElement("canvas"); c.width = 1200; c.height = 900; const x = c.getContext("2d"), h = (n * 47) % 360;
  const g = x.createLinearGradient(0, 0, 0, 900); g.addColorStop(0, `hsl(${h} 60% 72%)`); g.addColorStop(1, `hsl(${h + 50} 70% 88%)`); x.fillStyle = g; x.fillRect(0, 0, 1200, 900);
  x.fillStyle = `hsl(${h + 180} 80% 85%)`; x.beginPath(); x.arc(200 + r() * 800, 140 + r() * 160, 60 + r() * 50, 0, 7); x.fill();
  for (let k = 0; k < 4; k++) { const y0 = 380 + k * 120; x.fillStyle = `hsl(${h + 90 + k * 14} ${35 + k * 6}% ${58 - k * 10}%)`; x.beginPath(); x.moveTo(0, 900); let y = y0; for (let i = 0; i <= 1200; i += 12) { y += (r() - 0.5) * 18 + (y0 - y) * 0.03; x.lineTo(i, y + Math.sin(i / (90 + k * 40) + n) * 40); } x.lineTo(1200, 900); x.fill(); }
  for (let k = 0; k < 900; k++) { x.fillStyle = `hsl(${h + r() * 120} 60% ${30 + r() * 50}% / .5)`; x.fillRect(r() * 1200, 600 + r() * 300, 3 + r() * 5, 8 + r() * 22); }
  x.fillStyle = "#fff"; x.font = "bold 90px sans-serif"; x.fillText("시험 사진 " + (n + 1), 50, 120);
  return c.toDataURL("image/jpeg", q);
};
for (let i = 0; i < 30; i++) await save(`photo-${i}.jpg`, photo, i, 0.7);
await save("calendar.jpg", ({ q }) => {
  const c = document.createElement("canvas"); c.width = 4096; c.height = 3072; const x = c.getContext("2d");
  x.fillStyle = "#fbfaf6"; x.fillRect(0, 0, 4096, 3072); x.fillStyle = "#2d3a4a"; x.font = "bold 190px sans-serif"; x.fillText("시험 달력", 120, 260);
  const X = 120, Y = 480, W = 3856 / 7, H = 2472 / 5; x.textAlign = "left";
  "일월화수목금토".split("").forEach((d, i) => { x.fillStyle = i ? (i === 6 ? "#2457b8" : "#444") : "#c43c35"; x.font = "bold 84px sans-serif"; x.fillText(d, X + i * W + 24, 440); });
  for (let k = 0; k < 35; k++) { const i = k % 7, j = Math.floor(k / 7); x.fillStyle = i === 0 ? "#fdf0ec" : i === 6 ? "#eef3fb" : "#fff"; x.fillRect(X + i * W, Y + j * H, W, H); x.strokeStyle = "#9aa3ad"; x.lineWidth = 4; x.strokeRect(X + i * W, Y + j * H, W, H);
    if (k > 1 && k < 33) { x.fillStyle = i ? "#333" : "#c43c35"; x.font = "600 92px sans-serif"; x.fillText(String(k - 1), X + i * W + 24, Y + j * H + 104); }
    x.strokeStyle = "#d5d9de"; x.lineWidth = 2; for (let l = 0; l < 4; l++) { x.beginPath(); x.moveTo(X + i * W + 24, Y + j * H + 190 + l * 80); x.lineTo(X + i * W + W - 24, Y + j * H + 190 + l * 80); x.stroke(); } }
  return c.toDataURL("image/jpeg", q);
}, 0, 0.82);
await b.close();
