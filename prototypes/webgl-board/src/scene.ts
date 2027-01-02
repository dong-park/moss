// 시험 자료. 실제 메모는 없다. 두 방식이 같은 배열을 읽는다.
export const FONT = "MossPen";
export const TEXT_COLOR = "#393536";
export const PAPERS = ["ffe29a", "fbcdb9", "bed4e4", "c9d9ba", "d9cbe4"];
export const CAL = { w: 1600, h: 1200, natW: 4096, natH: 3072 };
export const PHOTO_NAT = { w: 1200, h: 900 };

export type Item = {
  id: number; kind: "memo" | "photo"; x: number; y: number; w: number; h: number; rot: number; // rot: 라디안
  paper: number; photo: number; title: string; px: number; lines: string[]; pad: number;
};
export type Stroke = { pts: number[]; width: number; color: string; box: [number, number, number, number] };
export type Scene = { items: Item[]; strokes: Stroke[]; cal: { x: number; y: number; w: number; h: number }; bounds: [number, number, number, number] };

const WORDS = ["회의 준비", "장보기", "우유 두 개", "화분에 물 주기", "책 반납하는 날", "산책 30분", "새 아이디어", "주말 계획", "빨래 널기", "저녁은 카레",
  "사진 정리", "창문 닦기", "자전거 바람 넣기", "도서관 가기", "봄 여행 짐 싸기", "운동화 세탁", "발표 자료 고치기", "편지 쓰기", "택배 보내기", "방 온도 확인",
  "색연필 사기", "커피 원두", "영화 보기 좋은 날", "오늘 한 일 세 가지", "내일 아침 일찍 일어나기", "서랍 정리", "버스 시간표", "고양이 간식", "비 오면 우산", "노래 목록 만들기"];

function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const mctx = document.createElement("canvas").getContext("2d")!;
function wrap(text: string, px: number, width: number): string[] {
  mctx.font = `${px}px ${FONT}`;
  const fits = (s: string) => mctx.measureText(s).width <= width;
  const out: string[] = []; let line = "";
  for (const word of text.split(" ")) {
    const next = line ? line + " " + word : word;
    if (fits(next)) { line = next; continue; }
    if (line) out.push(line);
    line = word;
    while (!fits(line)) { let k = line.length - 1; while (k > 1 && !fits(line.slice(0, k))) k--; out.push(line.slice(0, k)); line = line.slice(k); }
  }
  if (line) out.push(line);
  return out;
}
// memoTitleFit.ts 와 같은 규칙: 폭의 22%에서 시작해 네 줄 안에 들어갈 때까지 줄인다.
function fitTitle(title: string, avail: number) {
  let px = Math.floor(Math.min(140, Math.max(18, avail * 0.22)));
  for (; px > 12; px--) { const l = wrap(title, px, avail); if (l.length <= 4 && l.length * 1.15 * px <= avail + 1) return { px, lines: l }; }
  return { px: 12, lines: wrap(title, 12, avail).slice(0, 4) };
}

export function makeScene(n: number): Scene {
  const r = rng(7), total = n + 30;
  const pitch = 300, cols = Math.ceil(Math.sqrt(total * 1.55)), rows = Math.ceil((total * 1.12) / cols) + 1;
  const W = cols * pitch, H = rows * pitch;
  const cal = { x: W / 2 - CAL.w / 2, y: H / 2 - CAL.h / 2, w: CAL.w, h: CAL.h };
  const slots: [number, number][] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) slots.push([i * pitch + 30, j * pitch + 30]);
  const inCal = ([x, y]: [number, number]) => x + 120 > cal.x && x + 120 < cal.x + cal.w && y + 120 > cal.y && y + 120 < cal.y + cal.h;
  // 달력 칸은 조금 비워 배경이 보이게 한다.
  const order = slots.map((s) => ({ s, k: (inCal(s) ? 0.55 : 0) + r() })).sort((a, b) => a.k - b.k).slice(0, total);
  const items: Item[] = order.map(({ s: [x, y] }, i) => {
    const photo = i % Math.floor(total / 30) === 0 && i / Math.floor(total / 30) < 30;
    const w = photo ? 240 : [240, 240, 240, 210, 280][Math.floor(r() * 5)], h = photo ? 180 : w;
    const pad = Math.round(w * 0.09);
    const a = WORDS[Math.floor(r() * WORDS.length)], b = WORDS[Math.floor(r() * WORDS.length)];
    const title = photo ? "" : r() < 0.45 ? `${a} ${i}` : `${a}, ${b} ${i}`;
    return { id: i, kind: photo ? "photo" : "memo", x: x + (r() - 0.5) * 50, y: y + (r() - 0.5) * 50, w, h, rot: photo ? 0 : ((r() * 2 - 1) * 2 * Math.PI) / 180,
      paper: Math.floor(r() * 5), photo: photo ? i / Math.floor(total / 30) : -1, title, pad, ...(photo ? { px: 0, lines: [] } : fitTitle(title, w - pad * 2)) };
  });
  const colors = ["#1f2430", "#2457b8", "#d0453c", "#2f8a57"];
  const strokes: Stroke[] = Array.from({ length: 200 }, () => {
    let x = -200 + r() * (W + 400), y = -200 + r() * (H + 400), dir = r() * 6.28; const turn = (r() - 0.5) * 0.3, loops = 30 + Math.floor(r() * 40);
    const pts: number[] = []; let x0 = x, y0 = y, x1 = x, y1 = y;
    for (let k = 0; k < loops; k++) { pts.push(x, y); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); dir += turn + Math.sin(k * 0.5) * 0.35; x += Math.cos(dir) * 11; y += Math.sin(dir) * 11; }
    const width = [2, 4, 8][Math.floor(r() * 3)];
    return { pts, width, color: colors[Math.floor(r() * 4)], box: [x0 - 8, y0 - 8, x1 + 8, y1 + 8] };
  });
  return { items, strokes, cal, bounds: [-60, -60, W + 60, H + 60] };
}

export type Cam = { x: number; y: number; s: number };
export interface Board {
  /** moving: 지금 밀거나 확대하는 중인지 */
  render(cam: Cam, moving: "pan" | "zoom" | "idle"): void;
  /** 아직 올릴 그림이 남았는지 */
  pending(): boolean;
  moveItem(it: Item, lifted: boolean): void;
  textureMB(): number | null;
  ready(): Promise<void>;
  destroy(): void;
}
