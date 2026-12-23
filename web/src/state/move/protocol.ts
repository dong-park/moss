/**
 * 옛 주소의 브라우저 자료를 새 주소로 옮기는 창 사이 약속.
 *
 * 브라우저 저장소는 출처마다 따로라 서버를 거치지 않고는 읽을 수 없다. 옛 주소가 새 주소 창을 열고,
 * 새 주소가 하나씩 달라고 하면 옛 주소가 답한다. 받는 쪽이 끌어가므로 끊겨도 다시 누르면 이어진다.
 * 로그인 토큰은 보내지 않는다.
 */
import type { Board, Connection, Folder, TrashEntry } from "@/state/db/schema";

export const MOVE_TAG = "moss-move";
/** 첨부는 이 크기로 잘라 보낸다. */
export const FILE_CHUNK_BYTES = 4 * 1024 * 1024;

export interface MoveManifest {
  /** 이 기기 자료의 주인 계정. 로그인한 적이 없으면 null. */
  account: string | null;
  boards: Board[];
  folders: Folder[];
  trash: TrashEntry[];
  trashConnections: Connection[];
  files: { name: string; size: number }[];
  aiOptOutGlobal: boolean;
  /** 옛 형식에서 문서로 바꾸지 못한 보드. 옮길 수 없어 빠진 것으로 센다. */
  brokenBoards: string[];
}

export interface MoveOps {
  manifest: { args: null; result: MoveManifest };
  board: { args: { id: string }; result: Uint8Array | null };
  file: { args: { name: string; offset: number }; result: ArrayBuffer };
  /** 받기를 마쳤다. 그사이 옛 주소의 자료가 바뀌었으면 changed 다. */
  finish: { args: { complete: boolean }; result: { changed: boolean } };
}

export type MoveOp = keyof MoveOps;
export type MoveRequest = <K extends MoveOp>(op: K, args: MoveOps[K]["args"]) => Promise<MoveOps[K]["result"]>;

export interface MoveRequestMessage {
  tag: typeof MOVE_TAG;
  type: "request";
  id: number;
  op: MoveOp;
  args: unknown;
}

export interface MoveReplyMessage {
  tag: typeof MOVE_TAG;
  type: "reply";
  id: number;
  ok: boolean;
  value?: unknown;
}

function tagged(data: unknown): data is { tag: string; type: unknown; id: unknown } {
  return !!data && typeof data === "object" && (data as { tag?: unknown }).tag === MOVE_TAG;
}

export function isMoveRequest(data: unknown): data is MoveRequestMessage {
  return tagged(data) && data.type === "request" && typeof data.id === "number";
}

export function isMoveReply(data: unknown): data is MoveReplyMessage {
  return tagged(data) && data.type === "reply" && typeof data.id === "number";
}

export class MoveDisconnectedError extends Error {
  constructor() {
    super("옛 주소의 창과 연결이 끊겼어요");
    this.name = "MoveDisconnectedError";
  }
}

/** 옛 주소 쪽: 정한 출처의 정한 창이 보낸 요청에만 답한다. */
export function serveMove(
  peer: Window,
  peerOrigin: string,
  handle: (op: MoveOp, args: unknown) => Promise<unknown>,
): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== peerOrigin || event.source !== peer || !isMoveRequest(event.data)) return;
    const { id, op, args } = event.data;
    const reply = (ok: boolean, value?: unknown) =>
      peer.postMessage({ tag: MOVE_TAG, type: "reply", id, ok, value } satisfies MoveReplyMessage, {
        targetOrigin: peerOrigin,
      });
    void handle(op, args).then(
      (value) => reply(true, value),
      (err: unknown) => {
        console.warn("[moss] 자료 보내기 실패", op, err);
        reply(false);
      },
    );
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/** 새 주소 쪽: 자기를 연 창에 요청한다. 정한 출처의 그 창이 보낸 답만 받는다. */
export function connectMove(
  peer: Window,
  peerOrigin: string,
  timeoutMs = 60_000,
): { request: MoveRequest; close: () => void } {
  let nextId = 1;
  const waiting = new Map<number, (reply: MoveReplyMessage) => void>();
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== peerOrigin || event.source !== peer || !isMoveReply(event.data)) return;
    waiting.get(event.data.id)?.(event.data);
  };
  window.addEventListener("message", onMessage);
  const request = <K extends MoveOp>(op: K, args: MoveOps[K]["args"]) =>
    new Promise<MoveOps[K]["result"]>((resolve, reject) => {
      if (peer.closed) {
        reject(new MoveDisconnectedError());
        return;
      }
      const id = nextId++;
      const settle = () => {
        clearTimeout(timer);
        waiting.delete(id);
      };
      const timer = setTimeout(() => {
        settle();
        reject(new MoveDisconnectedError());
      }, timeoutMs);
      waiting.set(id, (reply) => {
        settle();
        if (reply.ok) resolve(reply.value as MoveOps[K]["result"]);
        else reject(new Error(`옛 주소에서 읽지 못했어요: ${op}`));
      });
      peer.postMessage({ tag: MOVE_TAG, type: "request", id, op, args } satisfies MoveRequestMessage, {
        targetOrigin: peerOrigin,
      });
    });
  return { request, close: () => window.removeEventListener("message", onMessage) };
}
