/**
 * 제목 80자를 넘긴 글을 본문 첫머리로 넘기는 규칙. 스토어·화면에 기대지 않는 순수 모듈이다.
 *
 * 한 번의 제목 편집에서 넘긴 글은 본문 앞의 한 덩어리(`spill`)로 모은다. 이어 넘친 글은 새 문단이
 * 아니라 이 덩어리 안 제자리에 들어가서, 「제목 + 덩어리 + 원래 본문」이 늘 사용자가 쓴 순서다.
 */
import { blocksToMarkdown } from "./cardContent";
import { EMPTY_LINK_CONTENT } from "./linkContent";
import { MEMO_TITLE_MAX_LENGTH } from "./memoTitle";

/* ── 자르기 ─────────────────────────────────────────────────── */

const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });

/**
 * 원문을 제목 한 줄과 나머지로 가른다. `cut`은 원문에서 나머지가 시작하는 자리다.
 * 줄바꿈·탭 묶음은 제목에서만 공백 한 칸이 된다. 이모지처럼 여러 코드로 된 글자는 쪼개지 않는다.
 */
export function splitTitle(raw: string): { title: string; cut: number } {
  let title = "";
  let inBreak = false;
  for (const { segment, index } of graphemes.segment(raw)) {
    const isBreak = /^[\r\n\t]+$/.test(segment);
    const piece = isBreak ? (inBreak ? "" : " ") : segment;
    if (title.length + piece.length > MEMO_TITLE_MAX_LENGTH) return { title, cut: index };
    title += piece;
    inBreak = isBreak;
  }
  return { title, cut: raw.length };
}

/* ── 평문 → 마크다운 ─────────────────────────────────────────── */

/** 그대로 두어도 통째로 링크가 되는 주소. 안의 `_`를 이스케이프하면 주소가 깨진다. */
const PLAIN_URL = /(?<=^|[\s(])(?:https?:\/\/|www\.)[\w\-./:?=%#@,+&]+(?=\s|$)/g;

function escapeInline(s: string): string {
  return s
    .replace(/[\\`*[\]<>|~]/g, "\\$&")
    // 낱말 가운데 밑줄(snake_case)은 강조가 되지 않는다.
    .replace(/(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, (m) => "\\_".repeat(m.length))
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/(https?):(?=\/\/)/gi, "$1\\:")
    .replace(/(www)\./gi, "$1\\.");
}

const charRef = (c: string) => `&#x${c.charCodeAt(0).toString(16).toUpperCase()};`;

function escapeLine(line: string): string {
  let out = "";
  let last = 0;
  for (const m of line.matchAll(PLAIN_URL)) {
    out += escapeInline(line.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  out += escapeInline(line.slice(last));
  return (
    out
      // 줄 머리에서만 뜻이 있는 기호 — 제목·목록·밑줄 제목·표 정렬 줄.
      .replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=[\s-]|$)|=+\s*$|:(?=-))/, "$1\\$2")
      .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, "$1\\$2")
      // 줄 끝·머리의 공백은 마크다운이 지우므로 문자 참조로 적는다.
      .replace(/^[ \t]/, charRef)
      .replace(/[ \t]$/, charRef)
  );
}

/**
 * 평문을 「편집기로 열면 친 글자 그대로 보이는」 마크다운으로 바꾼다. 줄바꿈은 줄바꿈으로, 빈 줄은
 * 문단 경계로 남는다. 맨 앞 빈 줄, 맨 끝 공백, 이어진 빈 줄의 개수만 버린다.
 */
export function plainToMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd()
    .split(/\n(?:[ \t]*\n)+/)
    .map((block) =>
      block
        .split("\n")
        .map(escapeLine)
        // 공백 두 칸 줄바꿈 — 검색·표의 평문에 역슬래시가 섞이지 않는다.
        .join("  \n"),
    )
    .join("\n\n");
}

/* ── 편집 한 번의 상태 ───────────────────────────────────────── */

export interface SpillState {
  title: string;
  content: string;
  /** 넘치기 전의 본문. 되돌리면 바이트 그대로 돌아온다. */
  base: string;
  /** 본문 첫머리로 넘긴 평문. */
  spill: string;
  /** 커서가 `spill` 안에 있으면 그 자리. 제목 칸에서는 커서가 끝에 멈춰 보인다. */
  at: number;
  /** 제목 칸에 둘 커서. */
  caret: number;
}

export interface SpillSession {
  cardId: string;
  state: SpillState;
  undo: { before: SpillState; after: SpillState; typed: boolean }[];
  redo: { before: SpillState; after: SpillState; typed: boolean }[];
}

type TitledCard = { id: string; title?: string; content: string };

const same = (card: TitledCard, s: SpillState) => (card.title ?? "") === s.title && card.content === s.content;

/** 덩어리를 본문 앞에 붙인다. 빈 줄로 갈라 원래 본문과 한 줄이 되지 않는다. */
function withSpill(spill: string, base: string): string {
  // 낱말 사이에서 잘렸으면 그 공백은 제목과 본문의 경계가 대신한다. 새 줄의 들여쓰기는 남긴다.
  const head = plainToMarkdown(/^[ \t]*[\r\n]/.test(spill) ? spill : spill.trimStart());
  if (!head) return base;
  const body = base === EMPTY_LINK_CONTENT ? "" : blocksToMarkdown(base);
  return body.trim() ? `${head}\n\n${body}` : head;
}

/** 제목 칸에 `raw`가 들어왔을 때 넘칠 글이 있으면 다음 상태를, 없으면 null 을 준다. */
function nextState(card: TitledCard, session: SpillSession | null, raw: string, caret: number): SpillState | null {
  const title = card.title ?? "";
  const cur: SpillState =
    session?.cardId === card.id && session.state.content === card.content
      ? session.state
      : { title, content: card.content, base: card.content, spill: "", at: 0, caret: title.length };
  const done = (next: Pick<SpillState, "title" | "spill" | "at" | "caret">): SpillState => ({
    ...next,
    base: cur.base,
    content: withSpill(next.spill, cur.base),
  });

  // 커서가 이미 넘친 글 안이면 제목 끝에 친 글은 그 자리에 이어진다.
  const appended = raw.length > title.length && raw.startsWith(title) && caret === raw.length;
  if (appended && cur.at > 0 && cur.title === title) {
    const added = raw.slice(title.length);
    return done({
      title,
      spill: cur.spill.slice(0, cur.at) + added + cur.spill.slice(cur.at),
      at: cur.at + added.length,
      caret: title.length,
    });
  }
  const split = splitTitle(raw);
  if (split.cut === raw.length) return null;
  return done({
    title: split.title,
    spill: raw.slice(split.cut) + cur.spill,
    at: Math.max(0, caret - split.cut),
    caret: Math.min(splitTitle(raw.slice(0, caret)).title.length, split.title.length),
  });
}

export const overflows = (card: TitledCard, session: SpillSession | null, raw: string, caret: number): boolean =>
  nextState(card, session, raw, caret) !== null;

/** 넘친 입력 하나를 적용한다. `notify`면 사용자에게 알릴 차례다 — 편집마다 처음 한 번과 붙여넣을 때마다. */
export function applySpill(
  card: TitledCard,
  prev: SpillSession | null,
  raw: string,
  caret: number,
  bulk: boolean,
): { session: SpillSession; notify: boolean } | null {
  const state = nextState(card, prev, raw, caret);
  if (!state) return null;
  const live = prev?.cardId === card.id && prev.state.content === card.content ? prev : null;
  const title = card.title ?? "";
  const before: SpillState = {
    ...(live?.state ?? { base: card.content, spill: "", at: 0 }),
    title,
    content: card.content,
    caret: live && same(card, live.state) ? live.state.caret : Math.max(0, Math.min(title.length, caret - (raw.length - title.length))),
  };
  const last = live?.undo.at(-1);
  const merge = !bulk && !!last?.typed && same(card, last.after);
  const undo = merge
    ? [...live!.undo.slice(0, -1), { ...last!, after: state }]
    : [...(live?.undo ?? []), { before, after: state, typed: !bulk }];
  const shown = (s: SpillState) => s.content !== s.base;
  return {
    session: { cardId: card.id, state, undo, redo: [] },
    notify: shown(state) && (bulk || !shown(before)),
  };
}

/** 제목 칸의 ⌘Z·⇧⌘Z. 카드가 그 단계 직후 그대로일 때만 답하고, 아니면 null — 브라우저 되돌리기가 받는다. */
export function stepSpill(card: TitledCard, session: SpillSession | null, redo: boolean): SpillSession | null {
  if (!session || session.cardId !== card.id) return null;
  const from = redo ? session.redo : session.undo;
  const entry = from.at(-1);
  if (!entry || !same(card, redo ? entry.before : entry.after)) return null;
  const rest = from.slice(0, -1);
  return redo
    ? { ...session, state: entry.after, redo: rest, undo: [...session.undo, entry] }
    : { ...session, state: entry.before, undo: rest, redo: [...session.redo, entry] };
}
