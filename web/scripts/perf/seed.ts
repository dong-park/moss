/**
 * 측정용 보드를 만든다. 앱이 쓰는 문서 함수(putNote 등)로 Y.Doc 을 만들고, 브라우저가 바로 넣을 수 있는
 * JSON 으로 낸다. 같은 --seed 면 늘 같은 보드다.
 *
 *   bun scripts/perf/seed.ts --cards 30,200,500 --out scripts/perf/out/seed.json
 *
 * 가운데 1440×900 안의 18장(판 1, 판 안 메모 6, 끌 메모 1, 묶음 메모 10)은 장수와 상관없이 같다.
 * 그래서 끌기·크기 조절은 장수만 다른 같은 동작이다. 나머지는 바깥 격자에 비율대로 깐다.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as Y from "yjs";
import { serializeStrokes } from "@/state/cardContent";
import type { Board, Connection, Note, NoteKind, WallStroke } from "@/state/db/schema";
import { encodeFrameContent } from "@/state/frameContent";
import { MARKER_COLORS, MARKER_WIDTHS } from "@/state/marker/tokens";
import { applyStrokeChanges, putBoard, putConnection, putNote } from "@/state/ydoc/model";

// putNote 는 붙기 전 Y.Map 을 한 번 읽는다. 값에는 영향이 없고 메모마다 경고만 쏟아져 여기서만 끈다.
const warn = console.warn;
console.warn = (...a: unknown[]) => { if (!String(a[0]).startsWith("Invalid access")) warn(...a); };

const { values: args } = parseArgs({
  options: {
    cards: { type: "string", default: "30,200,500" },
    seed: { type: "string", default: "20261" },
    out: { type: "string", default: "scripts/perf/out/seed.json" },
  },
});

const NOW = Date.UTC(2026, 11, 1);
const CELL = 300;
/** 바깥 격자가 비워 둘 가운데 자리(월드 px). */
const CENTER = { left: -750, top: -450, right: 750, bottom: 450 };
/** 바깥 카드 구성 비율(합 1). 판 1개는 안쪽 메모 6장과 함께 들어간다. */
const MIX: [string, number][] = [
  ["memo", 0.56],
  ["memoThumb", 0.05],
  ["todo", 0.09],
  ["link", 0.07],
  ["textbox", 0.07],
  ["photo", 0.12],
  ["sticker", 0.04],
];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  "회의 정리 고객 인터뷰 다음 주 배포 일정 확인 디자인 시안 수정 요청 예산 검토 아이디어 메모 질문 답변 우선순위 실험 결과 전환율 온보딩 화면 문구 버튼 색 사진 자료 링크 모음 읽을 글 장보기 여행 계획 숙소 비교 책 추천".split(" ");

interface Photo {
  file: string;
  w: number;
  h: number;
  hue: number;
}

function buildBoard(total: number, seed: number) {
  const r = rng(seed + total);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const boardId = `00000000-0000-4000-9000-${String(total).padStart(12, "0")}`;
  const notes: Note[] = [];
  const connections: Connection[] = [];
  const strokes: WallStroke[] = [];
  const photos: Photo[] = [];
  const counts: Record<string, number> = {};
  const count = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);

  const words = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
  const body = () => {
    const p = r();
    if (p < 0.25) return "";
    if (p < 0.7) return words(10 + Math.floor(r() * 40));
    const paras = p < 0.92 ? 3 + Math.floor(r() * 4) : 12 + Math.floor(r() * 10);
    return Array.from({ length: paras }, (_, i) =>
      i % 3 === 1 ? `- ${words(6)}\n- ${words(8)}` : words(25 + Math.floor(r() * 25)),
    ).join("\n\n");
  };
  const scribble = (x: number, y: number, w: number, h: number, n: number) => {
    const phase = r() * 6;
    return Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1);
      return {
        x: Math.round((x + w * t) * 10) / 10,
        y: Math.round((y + h * (0.5 + 0.45 * Math.sin(phase + t * 14))) * 10) / 10,
      };
    });
  };
  const note = (id: string, kind: NoteKind, x: number, y: number, width: number, extra: Partial<Note> = {}) => {
    notes.push({
      id, boardId, kind, x: Math.round(x), y: Math.round(y), width, rotation: 0, content: "",
      aiOptOut: true, createdAt: NOW + notes.length, updatedAt: NOW, lastVisitedAt: NOW, ...extra,
    });
  };
  const photo = (landscape: boolean) => {
    // 셋 중 하나는 폰 원본 크기(12MP), 나머지는 메신저로 받은 크기다.
    const big = photos.length % 3 === 0;
    const [a, b] = big ? [4032, 3024] : [1600, 1200];
    const p = { file: `perf-${total}-${photos.length}.jpg`, w: landscape ? a : b, h: landscape ? b : a, hue: Math.floor(r() * 360) };
    photos.push(p);
    return p;
  };
  const memo = (id: string, x: number, y: number, w: number, extra: Partial<Note> = {}) => {
    const overlay = r() < 0.12
      ? serializeStrokes(Array.from({ length: 2 + Math.floor(r() * 4) }, (_, i) => ({
          id: `${id}-s${i}`, points: scribble(w * 0.1, w * 0.4, w * 0.8, w * 0.4, 50),
          color: pick(MARKER_COLORS), width: pick(MARKER_WIDTHS),
        })))
      : undefined;
    if (overlay) count("메모 위 획이 있는 메모");
    note(id, "text", x, y, w, {
      height: w, title: words(2 + Math.floor(r() * 9)).slice(0, 80), content: body(),
      color: pick([undefined, undefined, "pink", "blue", "green"]), overlay, ...extra,
    });
  };
  const frame = (id: string, x: number, y: number, w: number, h: number, cell: number, size: number) => {
    note(id, "frame", x, y, w, { height: h, content: encodeFrameContent(words(2)) });
    count("메모판");
    for (let i = 0; i < 6; i++) {
      memo(`${id}-m${i}`, x + 20 + (i % 3) * cell, y + 40 + Math.floor(i / 3) * cell, size, { frameId: id });
      count("메모");
    }
  };

  // 가운데: 동작 대상.
  frame("t-frame", -690, -330, 560, 400, 180, 160);
  memo("t-memo", -80, -330, 200, { content: words(30), overlay: undefined, title: "끌어 볼 메모" });
  count("메모");
  for (let i = 0; i < 10; i++) {
    memo(`t-group-${i}`, 160 + (i % 4) * 140, -330 + Math.floor(i / 4) * 140, 130, { overlay: undefined });
    count("메모");
  }

  // 바깥: 가운데에서 가까운 칸부터 채운다(가로:세로 = 1.6:1).
  const cells: { x: number; y: number; d: number }[] = [];
  for (let cx = -40; cx < 40; cx++) for (let cy = -30; cy < 30; cy++) {
    const x = cx * CELL, y = cy * CELL;
    if (x < CENTER.right && x + CELL > CENTER.left && y < CENTER.bottom && y + CELL > CENTER.top) continue;
    cells.push({ x, y, d: Math.max(Math.abs(x + CELL / 2) / 1.6, Math.abs(y + CELL / 2)) + r() * 10 });
  }
  cells.sort((a, b) => a.d - b.d);
  const taken = new Set<string>();
  const key = (x: number, y: number) => `${x},${y}`;
  const free = new Set(cells.map((c) => key(c.x, c.y)));
  let frames = Math.round((total - 18) * 0.02);
  let seq = 0;
  for (const c of cells) {
    if (notes.length >= total) break;
    if (taken.has(key(c.x, c.y))) continue;
    const id = `c${total}-${seq++}`;
    const spots = [0, 1, 2].flatMap((i) => [0, 1].map((j) => key(c.x + i * CELL, c.y + j * CELL)));
    if (frames > 0 && seq % 9 === 0 && total - notes.length >= 7 && spots.every((s) => free.has(s) && !taken.has(s))) {
      spots.forEach((s) => taken.add(s));
      frame(id, c.x + 10, c.y + 10, 860, 580, 275, 240);
      frames--;
      continue;
    }
    taken.add(key(c.x, c.y));
    const x = c.x + 10 + r() * 30, y = c.y + 10 + r() * 30;
    let p = r();
    const kind = MIX.find(([, w]) => (p -= w) < 0)?.[0] ?? "memo";
    if (kind === "memo") { memo(id, x, y, pick([160, 200, 240, 240, 250])); count("메모"); }
    else if (kind === "memoThumb") {
      const ph = photo(true);
      memo(id, x, y, 240, { content: `![](opfs://${ph.file})\n\n${words(12)}` });
      count("사진이 붙은 메모");
    } else if (kind === "todo") {
      note(id, "text", x, y, 250, { title: words(2), content: Array.from({ length: 3 + Math.floor(r() * 4) }, () => `- [${r() < 0.4 ? "x" : " "}] ${words(3)}`).join("\n") });
      count("할 일");
    } else if (kind === "link") {
      note(id, "text", x, y, 250, { content: `[${words(4)}](https://example.com/${id} "moss-link")` });
      count("링크");
    } else if (kind === "textbox") {
      note(id, "textbox", x, y, 220, { content: words(6 + Math.floor(r() * 20)), textSizePx: pick([16, 20, 32]), autoWidth: false });
      count("텍스트");
    } else if (kind === "photo") {
      const landscape = r() < 0.6;
      const ph = photo(landscape);
      const w = landscape ? 250 : 190;
      note(id, "photo", x, y, w, { height: Math.round((w * ph.h) / ph.w), attachmentRef: `opfs:${ph.file}`, mediaType: "image/jpeg", content: r() < 0.3 ? words(3) : "" });
      count("사진");
    } else {
      note(id, "sticker", x + 60, y + 60, 96, { height: 96, rotation: Math.round(r() * 16 - 8), content: pick(["😊", "😎", "🥳", "moss:heart", "moss:star-stamp"]) });
      count("스티커");
    }
  }

  // 연결선 = 카드의 15%. 가까운 카드끼리 잇는다.
  const linkable = notes.filter((n) => n.kind === "text" || n.kind === "photo");
  for (let i = 0; i < Math.round(total * 0.15); i++) {
    const a = linkable[Math.floor(r() * linkable.length)];
    const near = linkable
      .filter((n) => n !== a)
      .sort((m, n) => Math.hypot(m.x - a.x, m.y - a.y) - Math.hypot(n.x - a.x, n.y - a.y));
    const b = near[Math.floor(r() * Math.min(5, near.length))];
    connections.push({
      id: `conn-${total}-${i}`, sourceNoteId: a.id, targetNoteId: b.id, source: "manual", status: "active",
      ...(r() < 0.3 ? { label: words(2) } : {}), createdAt: NOW + i,
    });
  }
  // 벽 획 = 카드의 20%, 획마다 점 60개.
  const xs = notes.map((n) => n.x), ys = notes.map((n) => n.y);
  const box = { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
  for (let i = 0; i < Math.round(total * 0.2); i++) {
    strokes.push({
      id: `stroke-${total}-${i}`, boardId,
      points: scribble(box.l + r() * (box.r - box.l), box.t + r() * (box.b - box.t), 120 + r() * 300, 60 + r() * 120, 60),
      color: pick(MARKER_COLORS), width: pick(MARKER_WIDTHS), createdAt: NOW + i, updatedAt: NOW,
    });
  }

  const board: Board = { id: boardId, name: `측정판 ${total}장`, isSystem: false, createdAt: NOW, updatedAt: NOW, lastOpenedAt: NOW };
  const doc = new Y.Doc();
  doc.clientID = 1;
  putBoard(doc, board);
  doc.transact(() => {
    for (const n of notes) putNote(doc, n);
    for (const c of connections) putConnection(doc, c);
    applyStrokeChanges(doc, { put: strokes });
  });
  return {
    total, board, notes, connections, photos,
    counts: { ...counts, 연결선: connections.length, "벽 획": strokes.length, "사진 파일": photos.length },
    update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"),
  };
}

const boards = (args.cards as string).split(",").map((n) => buildBoard(Number(n), Number(args.seed)));
const out = resolve(args.out as string);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ boards }));
for (const b of boards) console.log(`${b.total}장 ${b.board.id}`, JSON.stringify(b.counts));
