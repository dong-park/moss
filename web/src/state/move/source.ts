"use client";

/** 옛 주소 쪽: 이 브라우저의 자료를 읽어 내준다. 아무것도 지우거나 바꾸지 않는다. */
import * as Y from "yjs";
import { useAuth } from "@/state/auth";
import { SYSTEM_BOARD_ID } from "@/state/boardIds";
import { flushAll } from "@/state/cardPersist";
import { getDB, type Board } from "@/state/db/schema";
import { getBlob, listBlobs } from "@/state/db/opfs";
import { runEditFlush } from "@/state/editFlush";
import { syncMyBoards } from "@/state/membership";
import { getActiveBoardDoc } from "@/state/ydoc/activeDoc";
import { markMoved } from "./moved";
import { FILE_CHUNK_BYTES, type MoveManifest, type MoveOp, type MoveOps } from "./protocol";
import { coversUpdate, readStoredBoardUpdate } from "./storedDoc";

async function readManifest(): Promise<MoveManifest> {
  const db = getDB();
  const settings = await db.settings.get("singleton");
  const boards = await db.boards.toArray();
  // 기본 캔버스는 행이 없어도 문서가 있을 수 있다.
  if (!boards.some((b) => b.id === SYSTEM_BOARD_ID)) {
    const now = Date.now();
    boards.push({
      id: SYSTEM_BOARD_ID, name: "", isSystem: true, createdAt: now, updatedAt: now, lastOpenedAt: 0,
    });
  }
  return {
    account: settings?.ownerUserId || useAuth.getState().user?.id || null,
    boards,
    folders: await db.folders.toArray(),
    trash: await db.trash.toArray(),
    trashConnections: await db.trashConnections.toArray(),
    files: await listBlobs(),
    aiOptOutGlobal: settings?.aiOptOutGlobal === true,
    brokenBoards: Object.keys(settings?.migrationFailures ?? {}),
  };
}

/** 저장된 문서에, 열려 있는 보드면 화면의 문서까지 합친다. */
async function readBoard(id: string): Promise<Uint8Array | null> {
  const stored = await readStoredBoardUpdate(id);
  const active = getActiveBoardDoc();
  if (active?.boardId !== id) return stored;
  const live = Y.encodeStateAsUpdate(active.doc);
  return stored ? Y.mergeUpdates([stored, live]) : live;
}

/** 옮기는 동안 바뀌었는지 볼 때 쓰는 값. 여는 시각처럼 저절로 바뀌는 칸은 뺀다. */
function manifestKey(m: MoveManifest): string {
  const board = (b: Board) => [b.id, b.name, b.folderId ?? null, b.wallMaterial ?? null];
  return JSON.stringify([
    m.boards.map(board),
    m.folders.map((f) => [f.id, f.name, f.parentFolderId]),
    m.trash.map((e) => [e.id, e.deletedAt]),
    m.trashConnections.map((c) => c.id),
    m.files,
  ]);
}

export type MoveStatus = "moving" | "done" | "incomplete";

export function createMoveSource(onStatus: (status: MoveStatus) => void) {
  let sentManifest = "";
  const sentBoards = new Map<string, Uint8Array | null>();

  const changedSince = async (): Promise<boolean> => {
    const now = await readManifest();
    if (manifestKey(now) !== sentManifest) return true;
    for (const board of now.boards) {
      const update = await readBoard(board.id);
      if (update && !coversUpdate(sentBoards.get(board.id) ?? null, update)) return true;
    }
    return false;
  };

  const ops: { [K in MoveOp]: (args: MoveOps[K]["args"]) => Promise<MoveOps[K]["result"]> } = {
    manifest: async () => {
      onStatus("moving");
      runEditFlush();
      await flushAll();
      await syncMyBoards();
      sentBoards.clear();
      const manifest = await readManifest();
      sentManifest = manifestKey(manifest);
      return manifest;
    },
    board: async ({ id }) => {
      const update = await readBoard(id);
      sentBoards.set(id, update);
      return update;
    },
    file: async ({ name, offset }) => {
      const blob = await getBlob(`opfs:${name}`);
      if (!blob) throw new Error(`없는 파일: ${name}`);
      return blob.slice(offset, offset + FILE_CHUNK_BYTES).arrayBuffer();
    },
    finish: async ({ complete }) => {
      runEditFlush();
      await flushAll();
      const changed = await changedSince();
      const done = complete && !changed;
      if (done) markMoved();
      if (!changed) onStatus(done ? "done" : "incomplete");
      return { changed };
    },
  };
  return {
    handle: (op: MoveOp, args: unknown): Promise<unknown> => {
      if (!Object.hasOwn(ops, op)) return Promise.reject(new Error("모르는 요청"));
      return (ops[op] as (a: unknown) => Promise<unknown>)(args);
    },
  };
}
