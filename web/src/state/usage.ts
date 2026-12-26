import type { Note } from "./db/schema";
import { presentMemo, plainTextRaw, type MemoType } from "./memoPresentation";

const DAY_MS = 24 * 60 * 60 * 1000;

interface UsageEvents {
  memo_create: { kind: MemoType };
  memo_reopen: { days: number };
  sign_up: { method: "email" | "google" };
  share_start: { target: "board" | "folder" };
}

/**
 * GA에 행동 한 번을 보낸다. 메모 내용, 이름, ID는 받지 않는다.
 * gtag는 GoogleAnalytics가 운영 웹에서만 만든다. 없으면(개발·데스크톱 앱·통계를 끈 기기) 아무 일도 없다.
 */
export function trackUsage<K extends keyof UsageEvents>(name: K, params: UsageEvents[K]): void {
  if (typeof window === "undefined") return;
  window.gtag?.("event", name, params);
}

type UsageCard = Pick<Note, "id" | "kind" | "content" | "title" | "overlay" | "attachmentRef">;

const waiting = new Set<string>();
const reopened = new Set<string>();

/** 방금 만든 메모를 기억한다. 빈 메모는 세지 않으려고 내용이 생길 때까지 기다린다. */
export function awaitFirstContent(id: string): void {
  waiting.add(id);
}

/** 기다리던 메모에 내용이 생겼으면 만든 것으로 한 번 센다. */
export function countFilledMemos(cards: readonly UsageCard[]): void {
  if (waiting.size === 0) return;
  for (const card of cards) {
    if (!waiting.has(card.id)) continue;
    const { type, empty } = presentMemo(card, plainTextRaw(card.content));
    if (empty) continue;
    waiting.delete(card.id);
    trackUsage("memo_create", { kind: type });
  }
}

/** 만든 지 하루가 지난 메모를 다시 열면 센다. 같은 메모는 하루에 한 번만 센다. */
export function countReopenedMemo(
  card: UsageCard | undefined,
  createdAt: number | undefined,
  now = Date.now(),
): void {
  if (!card || createdAt === undefined || card.kind === "frame" || card.kind === "sticker") return;
  const days = Math.floor((now - createdAt) / DAY_MS);
  if (days < 1) return;
  const key = `${card.id}:${new Date(now).toDateString()}`;
  if (reopened.has(key)) return;
  reopened.add(key);
  trackUsage("memo_reopen", { days });
}

export function resetUsageForTest(): void {
  waiting.clear();
  reopened.clear();
}
