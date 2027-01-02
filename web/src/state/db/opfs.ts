/**
 * OPFS 어댑터 — 큰 첨부(이미지·음성·파일)는 IndexedDB가 아니라
 * Origin Private File System에 보관한다.
 *
 * - 단일 파일 ≤ 500MB
 * - 전체 ≤ 5GB 권장
 * - 환경에 OPFS가 없을 경우 (서버 SSR·구브라우저) 함수들이 명확한 에러를 던진다.
 */

import { PREVIEW_SIZES, type PreviewSize } from "@/state/photoPreview/format";

export interface QuotaInfo {
  usage: number;
  quota: number;
  pct: number;
}

const DIR_NAME = "moss-attachments";
/** 사진 미리보기 캐시. 첨부 목록·내보내기·이사가 사용자 파일로 읽지 않게 따로 둔다. */
const PREVIEW_DIR_NAME = "moss-photo-previews";

/**
 * FEAT-sticky-redesign n3: v5 upgrade가 DB를 비운 뒤 OPFS 첨부도 한 번 비워야 한다.
 * upgrade 콜백 안에서는 비동기 OPFS 호출을 하지 않고(Dexie 트랜잭션 밖 작업 금지),
 * 대신 이 플래그를 localStorage에 남긴다. `storage.ts`의 `init()`이 DB open 성공 뒤
 * 플래그를 보고 실제 삭제를 실행하고, 성공했을 때만 플래그를 지운다 — 실패하면
 * 다음 실행에서 다시 시도한다.
 */
const OPFS_PURGE_PENDING_KEY = "moss:opfsPurgePending";

function safeLocalStorage(): Storage | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

export function markOpfsPurgePending(): void {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(OPFS_PURGE_PENDING_KEY, "1");
  } catch {
    /* noop — 다음 세션에서도 플래그 못 남기면 첨부는 지연될 뿐 데이터 손상 아님 */
  }
}

export function isOpfsPurgePending(): boolean {
  const ls = safeLocalStorage();
  if (!ls) return false;
  try {
    return ls.getItem(OPFS_PURGE_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearOpfsPurgePending(): void {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.removeItem(OPFS_PURGE_PENDING_KEY);
  } catch {
    /* noop */
  }
}

/** 첨부와 미리보기 디렉터리 전체 삭제(재귀). 없으면 no-op. */
export async function clearAttachmentsDir(): Promise<void> {
  const storage = getStorage();
  if (typeof storage.getDirectory !== "function") return;
  const root = await storage.getDirectory();
  await root.removeEntry(PREVIEW_DIR_NAME, { recursive: true }).catch(() => {});
  try {
    await root.removeEntry(DIR_NAME, { recursive: true });
  } catch (err) {
    if ((err as DOMException)?.name === "NotFoundError") return;
    throw err;
  }
}

function getStorage(): StorageManager {
  if (typeof navigator === "undefined" || !navigator.storage) {
    throw new Error("OPFS unavailable: navigator.storage missing");
  }
  return navigator.storage;
}

export async function getDir(): Promise<FileSystemDirectoryHandle> {
  const storage = getStorage();
  if (typeof storage.getDirectory !== "function") {
    throw new Error("OPFS unavailable: navigator.storage.getDirectory missing");
  }
  const root = await storage.getDirectory();
  return root.getDirectoryHandle(DIR_NAME, { create: true });
}

/**
 * filename은 단일 세그먼트만 허용 (디렉터리 분리 금지).
 * 반환값 = `opfs:<filename>` 형태의 reference. Note.attachmentRef에 보관.
 */
export async function putBlob(filename: string, blob: Blob): Promise<string> {
  if (!filename || filename.includes("/") || filename.includes("\\")) {
    throw new Error(`invalid OPFS filename: ${filename}`);
  }
  await writeFile(await getDir(), filename, blob);
  // 같은 이름에 다른 원본이 올 수 있다(가져오기·이사).
  await deletePreviewFile(`opfs:${filename}`);
  return `opfs:${filename}`;
}

async function writeFile(dir: FileSystemDirectoryHandle, filename: string, blob: Blob): Promise<void> {
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
}

function parseRef(ref: string): string {
  if (!ref.startsWith("opfs:")) {
    throw new Error(`not an OPFS ref: ${ref}`);
  }
  return ref.slice("opfs:".length);
}

export async function getBlob(ref: string): Promise<Blob | null> {
  const filename = parseRef(ref);
  const dir = await getDir();
  try {
    const handle = await dir.getFileHandle(filename, { create: false });
    return await handle.getFile();
  } catch (err) {
    if ((err as DOMException)?.name === "NotFoundError") return null;
    throw err;
  }
}

/** 보관 중인 첨부의 이름과 크기. */
export async function listBlobs(): Promise<{ name: string; size: number }[]> {
  const dir = (await getDir()) as FileSystemDirectoryHandle & {
    values(): AsyncIterable<FileSystemFileHandle>;
  };
  const out: { name: string; size: number }[] = [];
  for await (const handle of dir.values()) {
    if (handle.kind === "file") out.push({ name: handle.name, size: (await handle.getFile()).size });
  }
  return out;
}

export async function deleteBlob(ref: string): Promise<void> {
  const filename = parseRef(ref);
  const dir = await getDir();
  try {
    await dir.removeEntry(filename);
  } catch (err) {
    if ((err as DOMException)?.name !== "NotFoundError") throw err;
  }
  // 원본 다음에 지운다. 마침 만들던 미리보기는 원본이 없는 것을 보고 스스로 지운다.
  await deletePreviewFile(ref);
}

/* ── 사진 미리보기 (state/photoPreview만 쓴다) ─────────────────── */

/** 사진용은 폴더 바로 아래, 다른 크기는 긴 변을 이름으로 한 하위 폴더에 둔다. */
async function previewDir(size: PreviewSize, create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await getStorage().getDirectory();
  const dir = await root.getDirectoryHandle(PREVIEW_DIR_NAME, { create });
  return size === "photo" ? dir : dir.getDirectoryHandle(String(PREVIEW_SIZES[size].side), { create });
}

/** 원본 ref의 미리보기 파일. 없으면 null. */
export async function getPreviewFile(ref: string, size: PreviewSize = "photo"): Promise<Blob | null> {
  try {
    const handle = await (await previewDir(size, false)).getFileHandle(parseRef(ref), { create: false });
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function putPreviewFile(ref: string, blob: Blob, size: PreviewSize = "photo"): Promise<void> {
  await writeFile(await previewDir(size, true), parseRef(ref), blob);
}

/** size가 없으면 모든 크기를 지운다. 캐시라 실패해도 던지지 않는다 — 원본 저장과 삭제를 막으면 안 된다. */
export async function deletePreviewFile(ref: string, size?: PreviewSize): Promise<void> {
  for (const each of size ? [size] : (Object.keys(PREVIEW_SIZES) as PreviewSize[])) {
    try {
      await (await previewDir(each, false)).removeEntry(parseRef(ref));
    } catch {
      /* 없거나 못 지움 */
    }
  }
}

/**
 * OPFS 파일을 object URL로 노출. 브라우저는 URL.revokeObjectURL을 호출해 메모리 해제 필요.
 * 호출자가 useEffect cleanup 등에서 직접 revoke해야 한다.
 */
export async function getBlobUrl(ref: string): Promise<string | null> {
  const blob = await getBlob(ref);
  if (!blob) return null;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  return URL.createObjectURL(blob);
}

/**
 * 안전한 OPFS 파일명 생성. crypto.randomUUID 우선, fallback은 Math.random.
 * mimeType이 있으면 확장자 자동 부여.
 */
export function makeAttachmentFilename(mimeType?: string): string {
  let uid: string;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    uid = crypto.randomUUID();
  } else {
    uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const ext = mimeType ? mimeTypeToExt(mimeType) : "";
  return ext ? `${uid}.${ext}` : uid;
}

function mimeTypeToExt(mime: string): string {
  const m = mime.toLowerCase().split(";")[0].trim();
  switch (m) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/svg+xml":
      return "svg";
    case "audio/webm":
      return "webm";
    case "audio/mp4":
    case "audio/aac":
      return "m4a";
    case "audio/mpeg":
      return "mp3";
    case "audio/ogg":
      return "ogg";
    case "audio/wav":
      return "wav";
    case "application/pdf":
      return "pdf";
    default: {
      const slash = m.indexOf("/");
      if (slash === -1) return "";
      const sub = m.slice(slash + 1);
      // 슬래시 뒷부분이 영문/숫자만 있으면 그대로 쓰기 (예: "plain" → "plain")
      return /^[a-z0-9]+$/.test(sub) ? sub : "";
    }
  }
}

export async function quotaUsage(): Promise<QuotaInfo> {
  const storage = getStorage();
  if (typeof storage.estimate !== "function") {
    return { usage: 0, quota: 0, pct: 0 };
  }
  const est = await storage.estimate();
  const usage = est.usage ?? 0;
  const quota = est.quota ?? 0;
  const pct = quota > 0 ? usage / quota : 0;
  return { usage, quota, pct };
}
