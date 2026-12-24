"use client";

/* ─────────────────────────────────────────────────────────────
 * moss 측 데이터 브리지 클라이언트 (경로 A).
 *
 * 실행 중 moss 탭이 moss-mcp 서버가 호스팅하는 WS 릴레이에 *클라이언트로* 접속해,
 * 외부 에이전트가 보낸 데이터 op를 받아 처리하고 결과를 돌려준다.
 *
 *   mcp → moss : { type:"op", id, op, params }
 *   moss → mcp : { type:"result", id, ok, result|error }
 *
 * **UI/DOM을 시뮬레이션하지 않는다.** op를 useWorkspace 액션으로 디스패치해
 * 화면 반영(in-memory cards)과 Dexie 영속을 함께 일으킨다 — 단일 탭에서도
 * 즉시 렌더되도록(BroadcastChannel self-echo 없음) 반드시 store 경로를 탄다.
 *
 * 보안 게이트: NEXT_PUBLIC_MOSS_BRIDGE === "1" 일 때만 동작. 프로덕션 빌드에서
 * 이 환경변수 없이 빌드하면 Next가 상수 폴딩으로 본문을 죽은 코드로 제거한다.
 *
 * MVP 범위(T4): notes CRUD. 모든 op는 "현재 보드" 기준으로 동작한다.
 * ───────────────────────────────────────────────────────────── */

import {
  useWorkspace,
  type Card,
  cardCenter,
  isLegacyBoardNote,
  __internal,
} from "@/state/workspace";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { useStorage } from "@/state/storage";
import { getDB, type ConnectionSide } from "@/state/db/schema";
import { nearestSide } from "@/components/workspace/connectors/geometry";
import {
  deleteNoteRecord,
  writeNoteRecord,
} from "@/state/ydoc";
import { serializeBlock } from "@/state/blocks";
import { aiAuthHeaders } from "@/state/ai/authHeaders";
import { callAIConnectionLabel, callAISummarize } from "@/state/ai/client";
import { normalizeTitle } from "@/state/memoTitle";
import { isMemoColor } from "@/components/workspace/memoVariety";
import { makeAttachmentFilename } from "@/state/db/opfs";
import { storeAttachment } from "@/state/share/attachments";
import { UNTRACKED_ORIGIN, withWriteOrigin, type WriteOrigin } from "@/state/ydoc/origin";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
  SUPPORTED_IMAGE_TYPES,
} from "@/state/attachmentLimits";

/** 외부로 노출하는 카드 표현 — 내부 Card에서 렌더·영속에 필요한 필드만 추린다. */
export interface BridgeNote {
  id: string;
  kind: string;
  content: string;
  x: number;
  y: number;
  width: number;
  height?: number;
  attachmentRef?: string;
  mediaType?: string;
  title?: string;
}

/**
 * boardId 파라미터를 "현재 보드인가"로 해석한다. raw가 없으면 현재 보드를 대상으로
 * 본다. n1: 시스템 보드도 UUID id 그대로 저장 id가 된다(null 매핑 제거).
 */
function resolveBoard(raw: unknown): {
  storageId: string;
  isCurrent: boolean;
  target: string;
} {
  const current = useWorkspace.getState().currentBoardId;
  const target = typeof raw === "string" && raw ? raw : current;
  return {
    storageId: target,
    isCurrent: target === current,
    target,
  };
}

/**
 * 라우터를 거치는 보드 전환은 비동기다 — navigateToBoard가 URL만 바꾸고 돌아오면
 * 라우트 effect가 나중에 보드를 불러온다. 그 사이 다음 op가 들어오면 새 메모가 로딩에
 * 덮여 사라진다. 보드가 실제 현재 보드가 될 때까지 기다린 뒤 결과를 돌려준다.
 */
function waitForCurrentBoard(id: string, timeoutMs = 10_000): Promise<void> {
  if (useWorkspace.getState().currentBoardId === id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const unsub = useWorkspace.subscribe((s) => {
      if (s.currentBoardId !== id) return;
      clearTimeout(timer);
      unsub();
      resolve();
    });
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`보드 전환이 끝나지 않았습니다: ${id}`));
    }, timeoutMs);
  });
}

/** 폴더 id 파라미터. 없거나 빈 값이면 root(null)다. */
function optionalFolderId(raw: unknown): string | null {
  return typeof raw === "string" && raw ? raw : null;
}

function newNoteId(): string {
  return `c-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
}

/** 파일 블록 라벨을 안 주었을 때 쓰는 기본 이름. 빈 대괄호를 만들지 않는다(AC-3). */
const DEFAULT_FILE_LABEL = "파일";

/**
 * 블록 입력 하나를 마크다운 한 줄로 만든다. 첨부(image/audio/file)는 OPFS에 blob을
 * 올린 뒤 `serializeBlock`으로 문법화하고, link는 직렬화만 한다. 한도·형식 검사는
 * `attachmentLimits.ts`를 유일한 출처로 쓰고, 실패는 op 에러로 던진다(§6).
 *
 * 카드를 만들기 전에 모든 블록을 여기서 처리하므로, 하나라도 던지면 카드는 생기지
 * 않는다(AC-6). 앞서 올린 blob은 고아로 남을 수 있다(§4 실패 모드 — 용량 경고가 받음).
 */
function isFenceDelim(line: string): boolean {
  return /^\s*```/.test(line);
}

/** 펜스 밖 본문에 토큰이 있는지 — 코드 블록 안 placeholder는 치환하지 않는다. */
function contentIncludesTokenOutsideFences(content: string, token: string): boolean {
  const lines = content.split("\n");
  let inFence = false;
  for (const line of lines) {
    if (isFenceDelim(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && line.includes(token)) return true;
  }
  return false;
}

/** 원문 기준 1패스 치환 — 누적 out을 다시 스캔하지 않아 삽입 md가 다음 토큰에 재매칭되지 않는다. */
function replacePlaceholdersOutsideFences(
  content: string,
  replacements: ReadonlyArray<{ token: string; md: string }>,
): string {
  if (replacements.length === 0) return content;
  const lines = content.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isFenceDelim(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    let next = line;
    for (const { token, md } of replacements) {
      if (next.includes(token)) next = next.split(token).join(`\n\n${md}\n\n`);
    }
    lines[i] = next;
  }
  return lines.join("\n");
}

async function blockToMarkdown(
  raw: unknown,
  boardId: string | null,
): Promise<{ md: string; placeholder: string }> {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const placeholder = typeof b.placeholder === "string" ? b.placeholder : "";
  if (placeholder && !/^[a-zA-Z0-9_-]+$/.test(placeholder)) {
    throw new Error(`placeholder는 영문·숫자·_- 만 허용합니다: ${placeholder}`);
  }
  const type = typeof b.type === "string" ? b.type : "";
  const dataBase64 = typeof b.dataBase64 === "string" ? b.dataBase64 : "";
  const mimeType = typeof b.mimeType === "string" ? b.mimeType : "";

  switch (type) {
    case "image": {
      if (!dataBase64 || !mimeType) {
        throw new Error("image 블록에는 dataBase64와 mimeType이 필요합니다");
      }
      if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) {
        throw new Error(`지원하지 않는 이미지 형식입니다: ${mimeType}`);
      }
      const blob = base64ToBlob(dataBase64, mimeType);
      if (blob.size > MAX_IMAGE_BYTES) {
        throw new Error(`이미지가 너무 큽니다(${blob.size} bytes > ${MAX_IMAGE_BYTES}).`);
      }
      const ref = await storeAttachment(
        boardId,
        makeAttachmentFilename(mimeType),
        blob,
      );
      return { md: serializeBlock({ type: "image", ref }), placeholder };
    }
    case "audio": {
      if (!dataBase64 || !mimeType) {
        throw new Error("audio 블록에는 dataBase64와 mimeType이 필요합니다");
      }
      const blob = base64ToBlob(dataBase64, mimeType);
      if (blob.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`녹음이 너무 큽니다(${blob.size} bytes > ${MAX_ATTACHMENT_BYTES}).`);
      }
      const ref = await storeAttachment(
        boardId,
        makeAttachmentFilename(mimeType),
        blob,
      );
      return { md: serializeBlock({ type: "audio", ref }), placeholder };
    }
    case "file": {
      if (!dataBase64) throw new Error("file 블록에는 dataBase64가 필요합니다");
      const blob = base64ToBlob(dataBase64, mimeType || "application/octet-stream");
      if (blob.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`파일이 너무 큽니다(${blob.size} bytes > ${MAX_ATTACHMENT_BYTES}).`);
      }
      const ref = await storeAttachment(
        boardId,
        makeAttachmentFilename(mimeType || undefined),
        blob,
      );
      const filename =
        typeof b.filename === "string" && b.filename.trim() ? b.filename : DEFAULT_FILE_LABEL;
      return { md: serializeBlock({ type: "file", ref, filename }), placeholder };
    }
    case "link": {
      const url = typeof b.url === "string" ? b.url : "";
      const title = typeof b.title === "string" ? b.title : undefined;
      const md = serializeBlock({ type: "link", url, title });
      if (!md) throw new Error(`허용하지 않는 링크입니다: ${url}`);
      return { md, placeholder };
    }
    default:
      throw new Error(`지원하지 않는 block type: ${type}`);
  }
}

/**
 * blocks[]를 본문에 박는다. 각 블록은 `serializeBlock` 결과를 빈 줄로 둘러싼
 * 단독 문단으로 넣는다 — `{{이름}}` 자리가 있으면 치환, 없으면 본문 끝에 덧붙인다.
 * 블록은 "자기 문단에 단독"일 때만 블록이므로(`blocks.ts:isolatedBlockLines`)
 * 치환·append 모두 `\n\n…\n\n` 경계를 지킨다(§12 /hate).
 */
async function embedInlineBlocks(
  content: string,
  blocks: unknown,
  boardId: string | null,
): Promise<string> {
  if (!Array.isArray(blocks) || blocks.length === 0) return content;

  const replacements: { token: string; md: string }[] = [];
  const append: string[] = [];

  for (const raw of blocks) {
    const { md, placeholder } = await blockToMarkdown(raw, boardId);
    const token = placeholder ? `{{${placeholder}}}` : "";
    if (token && contentIncludesTokenOutsideFences(content, token)) {
      // 같은 토큰은 blocks[] 순서상 첫 블록만 치환한다.
      if (!replacements.some((r) => r.token === token)) {
        replacements.push({ token, md });
      } else {
        append.push(md);
      }
    } else {
      append.push(md);
    }
  }

  let out = replacePlaceholdersOutsideFences(content, replacements);
  for (const md of append) {
    out += (out ? "\n\n" : "") + md;
  }
  return out.replace(/\n{3,}/g, "\n\n");
}

function toBridgeNote(card: Card): BridgeNote {
  return {
    id: card.id,
    kind: card.kind,
    content: card.content,
    x: card.x,
    y: card.y,
    width: card.width,
    height: card.height,
    attachmentRef: card.attachmentRef,
    mediaType: card.mediaType,
    title: card.title,
  };
}

/** base64 → Blob (브라우저). 첨부를 OPFS에 넣기 위한 디코딩. */
function base64ToBlob(dataBase64: string, mimeType: string): Blob {
  const bin = atob(dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

/**
 * 데이터 op를 useWorkspace 액션으로 디스패치한다. 순수하게 store만 만지므로
 * 테스트에서 store를 갈아끼워 단위 검증할 수 있다(WS 전송 계층과 분리).
 */
/**
 * cmd-z-undo n4: 브리지 쓰기는 사람의 cmd+z 기록에 들어가지 않는다. 스토어 액션은 모두
 * 기록 안 하는 origin 문맥에서 부른다 — 액션이 단계를 열지 않고, 동기 쓰기와 액션이 넘기는
 * await 뒤 쓰기(connectCards·setConnectionLabel의 saveConnection 등)가 그 origin을 쓴다.
 */
function untrackedActions<T extends object>(state: T): T {
  return new Proxy(state, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        withWriteOrigin(UNTRACKED_ORIGIN, () => (value as (...a: unknown[]) => unknown)(...args));
    },
  });
}

/** 브리지가 storage·writeThrough에 직접 넘기는 문서 쓰기 origin. */
const BRIDGE_ORIGIN: WriteOrigin = UNTRACKED_ORIGIN;

export async function dispatchOp(
  op: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  const ws = untrackedActions(useWorkspace.getState());
  switch (op) {
    case "ping":
      return { connected: true, boardId: ws.currentBoardId, cards: ws.cards.length };

    // boardId를 주면 현재 보드가 아니어도 그 보드를 직접 타겟한다.
    // - 현재 보드: store 경유(즉시 렌더 + 영속)
    // - 다른 보드: storage(Dexie) 직접(화면 밖이라 렌더 불필요, 전환 시 로드됨)
    case "notes.list": {
      const { storageId, isCurrent } = resolveBoard(params.boardId);
      if (isCurrent) return ws.cards.map(toBridgeNote);
      const notes = await useStorage.getState().loadCards(storageId);
      return notes
        .filter((n) => !isLegacyBoardNote(n))
        .map((n) => toBridgeNote(__internal.decodeNoteToCard(n)));
    }

    // get/update/delete는 id로 보드 무관하게 동작한다(현재 보드면 store 경유로 렌더).
    case "notes.get": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      const inStore = ws.cards.find((c) => c.id === id);
      if (inStore) return toBridgeNote(inStore);
      const note = await getDB().notes.get(id);
      if (!note || isLegacyBoardNote(note)) throw new Error(`카드를 찾을 수 없습니다: ${id}`);
      return toBridgeNote(__internal.decodeNoteToCard(note));
    }

    // 브리지가 만드는 카드는 text 하나다. 옛 독립 kind(link·mindmap·image·audio·file)는
    // 없앴다 — 이미지·녹음·파일·링크는 blocks[]로 본문에 넣는다(AC-1~5).
    case "notes.create": {
      const kind = typeof params.kind === "string" && params.kind ? params.kind : "text";
      if (kind !== "text") {
        throw new Error(
          `지원하지 않는 kind: ${kind}. 브리지는 text 메모만 만든다 — 이미지·녹음·파일·링크는 blocks[]로 넣는다.`,
        );
      }
      const raw = typeof params.content === "string" ? params.content : "";
      const title = typeof params.title === "string" ? normalizeTitle(params.title) : "";
      if (params.color !== undefined && !isMemoColor(params.color)) {
        throw new Error(`지원하지 않는 메모 색: ${String(params.color)} (blue·lime·purple·pink)`);
      }
      const color = isMemoColor(params.color) ? params.color : undefined;
      const rotation =
        typeof params.rotation === "number" && Number.isFinite(params.rotation) ? params.rotation : undefined;
      const x = typeof params.x === "number" ? params.x : 40;
      const y = typeof params.y === "number" ? params.y : 40;
      // 메모 본문은 고정 폭(MEMO_CONTENT_WIDTH=720) 컬럼이라, 카드가 그보다 좁으면
      // 우측이 잘린다. 블록이 있으면 width 미지정이어도 720을 기본으로 넓힌다.
      const width = typeof params.width === "number" ? params.width : undefined;
      const blocks = Array.isArray(params.blocks) ? params.blocks : [];
      // 대상 보드를 먼저 정한다 — 첨부 저장/업로드가 "현재 보드"가 아니라 이 보드
      // 기준이어야 한다(신뢰 경계: 다른 보드 op가 현재 보드 저장소로 새지 않게).
      const { storageId, isCurrent } = resolveBoard(params.boardId);
      // 블록을 먼저 전부 처리한다 — 하나라도 실패하면 throw로 빠져 카드를 만들지 않는다.
      const finalContent = await embedInlineBlocks(raw, blocks, storageId);
      const effWidth = width !== undefined ? width : blocks.length > 0 ? 720 : undefined;
      // 메모는 항상 정사각형 — 브리지가 넘긴 height는 무시하고 폭에 맞춘다.
      const square = effWidth;
      if (isCurrent) {
        const id = ws.addCardAt("text", x, y);
        if (square !== undefined) {
          useWorkspace.setState((s) => ({
            cards: s.cards.map((c) =>
              c.id === id ? { ...c, width: square, height: square } : c,
            ),
          }));
        }
        // width/height 패치 후 영속되도록 setContent를 항상 호출(빈 본문도 OK).
        ws.setContent(id, finalContent);
        if (title) ws.setTitle(id, title);
        if (color) ws.setMemoColor([id], color);
        if (rotation) ws.setCardRotation(id, rotation);
        ws.setEditing(null);
        ws.clearSelection();
        return { id, kind: "text" };
      }
      const id = newNoteId();
      const note = {
        id,
        boardId: storageId,
        kind: "text" as const,
        x,
        y,
        ...(square !== undefined ? { width: square, height: square } : {}),
        content: finalContent,
        ...(title ? { title } : {}),
        ...(color ? { color } : {}),
        aiOptOut: false,
        rotation: rotation ?? 0,
      };
      // 새 메모는 그 캔버스에서도 맨 위다.
      const top = Math.max(0, ...(await getDB().notes.where("boardId").equals(storageId ?? "").toArray())
        .filter((n) => n.kind !== "frame")
        .map((n) => n.z ?? 0));
      if (top > 0) Object.assign(note, { z: top });
      const storage = useStorage.getState();
      // n23 P1-5: saveNote가 정규화된 Note를 돌려준다 — Dexie read-back이 비어
      // Y.Doc 쓰기를 조용히 건너뛰던 경로가 없다.
      const saved = await storage.saveNote(note);
      await writeNoteRecord(saved, BRIDGE_ORIGIN);
      return { id, kind: "text", boardId: storageId };
    }

    case "notes.update": {
      const id = String(params.id ?? "");
      const content = typeof params.content === "string" ? params.content : undefined;
      // 제목은 웹과 같은 규칙(한 줄, 80자)으로 정규화한다. 빈 문자열은 제목 지우기.
      const title = typeof params.title === "string" ? normalizeTitle(params.title) : undefined;
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      const x = num(params.x);
      const y = num(params.y);
      const width = num(params.width);
      const height = num(params.height);
      const moves = x !== undefined || y !== undefined || width !== undefined || height !== undefined;
      if (!id) throw new Error("id가 필요합니다");
      if (content === undefined && title === undefined && !moves) {
        throw new Error("content·title·x·y·width·height 중 하나는 필요합니다");
      }
      const inStore = ws.cards.find((c) => c.id === id);
      if (inStore) {
        if (content !== undefined) ws.setContent(id, content);
        if (title !== undefined) ws.setTitle(id, title);
        if (width !== undefined || height !== undefined) {
          // resizeCard가 크기를 클램프하고 메모(text)는 정사각형으로 맞춘다.
          ws.resizeCard(id, {
            width: width ?? inStore.width,
            height: height ?? width ?? inStore.height ?? inStore.width,
            x,
            y,
          });
        } else if (x !== undefined || y !== undefined) {
          ws.moveCard(id, x ?? inStore.x, y ?? inStore.y);
        }
        return { id };
      }
      // 다른 보드 카드 — 존재 확인 후 준 필드만 병합 저장(없으면 junk 생성 방지).
      const note = await getDB().notes.get(id);
      if (!note) throw new Error(`카드를 찾을 수 없습니다: ${id}`);
      if (content !== undefined) {
        // n23 P1-5: saveNote가 정규화된 Note를 돌려준다.
        const saved = await useStorage.getState().saveNote({ id, content });
        await writeNoteRecord(saved, BRIDGE_ORIGIN);
      }
      if (title !== undefined) {
        await useStorage.getState().updateNoteTitle(id, title, { origin: BRIDGE_ORIGIN });
      }
      if (moves) {
        const w = width ?? note.width;
        // 메모(text)는 정사각형 — 폭을 바꾸면 높이도 같이 맞춘다. 높이를 정한 메모(fixedHeight)는 그대로 둔다.
        const h = note.kind === "text" && width !== undefined && !note.fixedHeight ? width : (height ?? note.height);
        const saved = await useStorage.getState().saveNote({
          id,
          ...(x !== undefined ? { x } : {}),
          ...(y !== undefined ? { y } : {}),
          ...(w !== undefined ? { width: w } : {}),
          ...(h !== undefined ? { height: h } : {}),
        });
        await writeNoteRecord(saved, BRIDGE_ORIGIN);
      }
      return { id };
    }

    case "notes.delete": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      if (ws.cards.some((c) => c.id === id)) {
        ws.remove(id);
        return { id };
      }
      const note = await getDB().notes.get(id);
      if (!note) throw new Error(`카드를 찾을 수 없습니다: ${id}`);
      // 판은 휴지통 대상이 아니다(spec §2) — 지금처럼 즉시 삭제.
      if (note.kind === "frame") await useStorage.getState().removeNote(id);
      else await useStorage.getState().trashNote(id);
      await deleteNoteRecord(id, note.boardId ?? null, BRIDGE_ORIGIN);
      void ws.refreshTrashCount();
      return { id };
    }

    // 사진 카드(photo): 사진 자체가 카드다. 현재 보드에만 만든다. 판 안에 놓으면
    // addPhotoAt의 소속 판정으로 판에 들어간다. naturalW/H로 원본 비율을 지킨다.
    case "photos.create": {
      const { isCurrent } = resolveBoard(params.boardId);
      if (!isCurrent) throw new Error("사진 카드는 현재 보드에만 만들 수 있습니다. boards_switch로 먼저 전환하세요");
      const dataBase64 = typeof params.dataBase64 === "string" ? params.dataBase64 : "";
      const mimeType = typeof params.mimeType === "string" ? params.mimeType : "";
      if (!dataBase64 || !mimeType) throw new Error("사진에는 dataBase64와 mimeType이 필요합니다");
      if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) throw new Error(`지원하지 않는 이미지 형식입니다: ${mimeType}`);
      const blob = base64ToBlob(dataBase64, mimeType);
      if (blob.size > MAX_IMAGE_BYTES) {
        throw new Error(`이미지가 너무 큽니다(${blob.size} bytes > ${MAX_IMAGE_BYTES}).`);
      }
      const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      const naturalW = num(params.naturalW, 0);
      const naturalH = num(params.naturalH, 0);
      const ref = await storeAttachment(ws.currentBoardId, makeAttachmentFilename(mimeType), blob);
      const id = ws.addPhotoAt(num(params.x, 40), num(params.y, 40), { ref, mediaType: mimeType, naturalW, naturalH });
      if (typeof params.width === "number" && Number.isFinite(params.width)) {
        const ratio = naturalW > 0 && naturalH > 0 ? naturalH / naturalW : 1;
        ws.resizeCard(id, { width: params.width, height: params.width * ratio });
      }
      if (typeof params.caption === "string" && params.caption.trim()) ws.setContent(id, params.caption.trim());
      if (typeof params.rotation === "number") ws.setCardRotation(id, params.rotation);
      ws.clearSelection();
      return { id, kind: "photo" };
    }

    // 메모판(frame): 현재 보드에만 만든다. 판을 먼저 만든 뒤 그 안에 만든 메모는
    // addCardAt의 소속 판정으로 판에 들어간다(판을 옮기면 같이 움직인다).
    case "frames.create": {
      const { isCurrent } = resolveBoard(params.boardId);
      if (!isCurrent) throw new Error("메모판은 현재 보드에만 만들 수 있습니다. boards_switch로 먼저 전환하세요");
      const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      const id = ws.addFrameAt(num(params.x, 40), num(params.y, 40));
      if (typeof params.width === "number" || typeof params.height === "number") {
        const frame = useWorkspace.getState().cards.find((c) => c.id === id)!;
        ws.resizeFrame(id, {
          width: num(params.width, frame.width),
          height: num(params.height, frame.height ?? 220),
        });
      }
      if (typeof params.name === "string") ws.renameFrame(id, params.name);
      ws.clearSelection();
      return { id, kind: "frame" };
    }

    case "ai.preview": {
      // /api/preview는 same-origin만 허용한다(SSRF 가드). in-page fetch는 정당하게 통과.
      const url = String(params.url ?? "");
      if (!url) throw new Error("url이 필요합니다");
      const res = await fetch(`/api/preview?url=${encodeURIComponent(url)}`);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`/api/preview 실패 ${res.status}: ${detail}`);
      }
      return res.json();
    }

    /* ── AI: 이 탭의 로그인 세션으로 호출한다. 토큰은 탭 안에서만 쓰고 결과에 싣지 않는다 ── */
    case "ai.embed": {
      const texts = params.texts;
      if (!Array.isArray(texts) || texts.length === 0 || !texts.every((t) => typeof t === "string" && t))
        throw new Error("texts가 필요합니다");
      // 라우트 문자열을 변수로 받는 fetcher 호출. embeddingQueue와 같은 단일 통로 규칙이다.
      const fetcher: typeof fetch = (...a) => fetch(...a);
      const res = await fetcher("/api/ai/embed", {
        method: "POST",
        headers: await aiAuthHeaders(),
        body: JSON.stringify({ texts }),
      });
      if (!res.ok) throw new Error(`embed ${res.status}`);
      return res.json();
    }

    case "ai.summarize": {
      const texts = params.texts;
      const kind = params.kind;
      if (!Array.isArray(texts) || texts.length === 0 || !texts.every((t) => typeof t === "string" && t))
        throw new Error("texts가 필요합니다");
      if (kind !== "flow" && kind !== "cluster" && kind !== "rhythm")
        throw new Error("kind는 flow|cluster|rhythm 이어야 합니다");
      return callAISummarize(texts as string[], kind);
    }

    case "ai.connectionLabel": {
      if (typeof params.textA !== "string" || typeof params.textB !== "string" || !params.textA || !params.textB)
        throw new Error("textA와 textB가 필요합니다");
      return callAIConnectionLabel(params.textA, params.textB);
    }

    /* ── boards(캔버스): useWorkspace 액션 경유(보드 목록·UI 라이브 반영) ── */
    case "boards.list":
      return {
        boards: ws.boards.map((b) => ({ id: b.id, name: b.name, folderId: b.folderId ?? null })),
        current: ws.currentBoardId,
      };

    case "boards.create": {
      const name = typeof params.name === "string" ? params.name : "";
      const folderId = optionalFolderId(params.folderId);
      const existing = new Set(useWorkspace.getState().boards.map((b) => b.id));
      const id = await ws.createBoard(name); // 새 보드로 전환됨
      await waitForCurrentBoard(id);
      if (folderId) {
        // 이전 중·저장 한도로 만들기가 거절되면 지금 보드 id 가 돌아온다 — 그 보드를 옮기지 않는다.
        if (existing.has(id)) throw new Error("캔버스를 만들지 못해 폴더에 넣지 않았습니다");
        await ws.moveBoardToFolder(id, folderId);
      }
      return { id, folderId };
    }

    // finder-folders N9: 캔버스를 폴더로 옮긴다. folderId가 없으면 root다.
    case "boards.move": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      const folderId = optionalFolderId(params.folderId);
      await ws.moveBoardToFolder(id, folderId);
      return { id, folderId };
    }

    /* ── folders: Finder 폴더. 폴더 안에는 폴더와 캔버스만 든다 ── */
    case "folders.list":
      return {
        folders: ws.folders.map((f) => ({
          id: f.id,
          name: f.name,
          parentFolderId: f.parentFolderId ?? null,
        })),
      };

    case "folders.create": {
      const name = typeof params.name === "string" ? params.name : "";
      const parentFolderId = optionalFolderId(params.parentFolderId);
      const id = await ws.createFolder(name, parentFolderId);
      return { id, parentFolderId };
    }

    case "folders.rename": {
      const id = String(params.id ?? "");
      const name = String(params.name ?? "");
      if (!id || !name) throw new Error("id와 name이 필요합니다");
      await ws.renameFolder(id, name);
      return { id, name };
    }

    case "folders.move": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      const parentFolderId = optionalFolderId(params.parentFolderId);
      await ws.moveFolder(id, parentFolderId);
      return { id, parentFolderId };
    }

    // 폴더와 안의 폴더·캔버스를 함께 지운다. 화면에는 5초 되돌리기가 뜬다.
    case "folders.delete": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      await ws.removeFolderWithUndo(id);
      return { id };
    }

    case "boards.rename": {
      const id = String(params.id ?? "");
      const name = String(params.name ?? "");
      if (!id || !name) throw new Error("id와 name이 필요합니다");
      await ws.renameBoard(id, name);
      return { id, name };
    }

    case "boards.delete": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      const wasCurrent = ws.currentBoardId === id;
      await ws.removeBoard(id);
      // 현재 보드를 지우면 시스템 보드로 돌아간다. 그 전환이 끝나기 전에 다음 op가
      // 들어오면 늦게 끝난 전환이 새 보드를 덮는다.
      if (wasCurrent) await waitForCurrentBoard(SYSTEM_BOARD_ID);
      return { id };
    }

    case "boards.switch": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      await ws.navigateToBoard(id);
      // n3 D8: URL이 원본 — 라우터가 있으면 push하고, 상태 반영은 라우트 effect가 한다.
      // 그 반영(보드 로딩)이 끝날 때까지 기다려야 다음 op가 새 보드에 안전하게 들어간다.
      if (id !== "system") await waitForCurrentBoard(id);
      return { currentBoardId: id };
    }

    /* ── connections: 두 카드가 현재 보드에 있으면 화면 연결선(connectCards)으로, 아니면 storage 경로 ── */
    case "connections.list": {
      const storage = useStorage.getState();
      const noteId = typeof params.noteId === "string" ? params.noteId : undefined;
      return storage.loadConnections(noteId ? [noteId] : undefined);
    }

    case "connections.create": {
      const sourceNoteId = String(params.sourceNoteId ?? "");
      const targetNoteId = String(params.targetNoteId ?? "");
      if (!sourceNoteId || !targetNoteId) {
        throw new Error("sourceNoteId와 targetNoteId가 필요합니다");
      }
      const label = typeof params.label === "string" ? params.label : undefined;
      const side = (v: unknown): ConnectionSide | undefined =>
        v === "top" || v === "right" || v === "bottom" || v === "left" ? v : undefined;
      const sourceSide = side(params.sourceSide);
      const targetSide = side(params.targetSide);
      const source = ws.cards.find((c) => c.id === sourceNoteId);
      const target = ws.cards.find((c) => c.id === targetNoteId);
      if (source && target) {
        // 현재 보드: 사용자가 끈 선과 같은 경로라 즉시 그려진다. 변을 안 주면 마주 보는 변.
        const id = ws.connectCards(
          sourceNoteId,
          sourceSide ?? nearestSide(source, cardCenter(target)),
          targetNoteId,
          targetSide ?? nearestSide(target, cardCenter(source)),
        );
        if (!id) throw new Error("자기 자신과는 연결할 수 없습니다");
        if (label) ws.setConnectionLabel(id, label);
        // connectCards가 새 선을 선택하므로 사용자 선택 상태를 되돌린다.
        useWorkspace.setState({ selectedConnectionId: null });
        return { id };
      }
      const id = `cx-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
      // mergeConnection이 source="manual"/status="active"/createdAt을 채운다.
      // n23 재심사 2R-6: Dexie 미러와 소유 문서 쓰기는 saveConnection 한 액션이 함께 한다.
      await useStorage.getState().saveConnection(
        {
          id,
          sourceNoteId,
          targetNoteId,
          label,
          ...(sourceSide ? { sourceSide } : {}),
          ...(targetSide ? { targetSide } : {}),
        },
        { origin: BRIDGE_ORIGIN },
      );
      return { id };
    }

    case "connections.delete": {
      const id = String(params.id ?? "");
      if (!id) throw new Error("id가 필요합니다");
      // n23 재심사 2R-6: 미러 삭제와 소유 문서 삭제를 한 액션이 함께 한다.
      await useStorage.getState().removeConnection(id, { origin: BRIDGE_ORIGIN });
      return { id };
    }

    default:
      throw new Error(`알 수 없는 op: ${op}`);
  }
}

const DEFAULT_URL = "ws://127.0.0.1:7333";
const RECONNECT_MS = 3000;

let started = false;
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

/** 브리지 활성 여부 — 빌드 타임 상수 게이트. */
function bridgeEnabled(): boolean {
  return process.env.NEXT_PUBLIC_MOSS_BRIDGE === "1";
}

function connect(url: string): void {
  socket = new WebSocket(url);

  socket.onmessage = (ev: MessageEvent) => {
    let msg: { type?: string; id?: string; op?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type !== "op" || typeof msg.id !== "string" || typeof msg.op !== "string") {
      return;
    }
    const { id, op, params } = msg;
    void dispatchOp(op, params ?? {})
      .then((result) => send({ type: "result", id, ok: true, result }))
      .catch((err: unknown) =>
        send({
          type: "result",
          id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
  };

  socket.onclose = () => {
    socket = null;
    scheduleReconnect(url);
  };

  // onerror 직후 보통 onclose가 따라오지만, 안전하게 명시적으로 닫는다.
  socket.onerror = () => socket?.close();
}

function send(payload: Record<string, unknown>): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function scheduleReconnect(url: string): void {
  if (reconnectTimer !== null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect(url);
  }, RECONNECT_MS);
}

/**
 * 브리지 클라이언트를 시작한다(멱등). 게이트가 꺼져 있거나 SSR이면 no-op.
 * 앱 부팅 시 [[StorageBootstrap]]에서 한 번 호출한다.
 */
export function startMossBridge(): void {
  if (started) return;
  if (!bridgeEnabled()) return;
  if (typeof window === "undefined" || typeof WebSocket === "undefined") return;
  started = true;
  const url = process.env.NEXT_PUBLIC_MOSS_BRIDGE_URL ?? DEFAULT_URL;
  connect(url);
}
