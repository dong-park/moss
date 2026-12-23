import { afterEach, describe, expect, it, vi } from "vitest";
import { connectMove, MOVE_TAG, MoveDisconnectedError, serveMove } from "../protocol";
import { MOVED_REDIRECT_SCRIPT } from "../moved";

const PEER = "https://peer.example";
const fakeWindow = () => ({ closed: false, postMessage: vi.fn() }) as unknown as Window & { postMessage: ReturnType<typeof vi.fn> };
const send = (data: unknown, origin: string, source: Window) =>
  window.dispatchEvent(withSource(data, origin, source));

function withSource(data: unknown, origin: string, source: Window): MessageEvent {
  const event = new MessageEvent("message", { data, origin });
  Object.defineProperty(event, "source", { value: source });
  return event;
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((fn) => fn()));

describe("두 창 사이 약속", () => {
  it("보내는 쪽은 정한 출처의 정한 창에만 답한다", async () => {
    const peer = fakeWindow();
    const handle = vi.fn(async () => "답");
    cleanups.push(serveMove(peer, PEER, handle));
    const ask = { tag: MOVE_TAG, type: "request", id: 1, op: "manifest", args: null };
    send(ask, "https://evil.example", peer);
    send(ask, PEER, fakeWindow());
    send({ hello: 1 }, PEER, peer);
    expect(handle).not.toHaveBeenCalled();
    send(ask, PEER, peer);
    await vi.waitFor(() => expect(peer.postMessage).toHaveBeenCalledOnce());
    expect(peer.postMessage).toHaveBeenCalledWith(
      { tag: MOVE_TAG, type: "reply", id: 1, ok: true, value: "답" }, { targetOrigin: PEER },
    );
  });

  it("받는 쪽은 다른 출처나 다른 창이 보낸 자료를 버린다", async () => {
    const peer = fakeWindow();
    const link = connectMove(peer, PEER, 200);
    cleanups.push(link.close);
    const pending = link.request("manifest", null);
    const reply = (value: string) => ({ tag: MOVE_TAG, type: "reply", id: 1, ok: true, value });
    send(reply("가짜"), "https://evil.example", peer);
    send(reply("가짜"), PEER, fakeWindow());
    send(reply("진짜"), PEER, peer);
    await expect(pending).resolves.toBe("진짜");
  });

  it("답이 없거나 창이 닫히면 끊긴 것으로 알린다", async () => {
    const peer = fakeWindow();
    const link = connectMove(peer, PEER, 10);
    cleanups.push(link.close);
    await expect(link.request("manifest", null)).rejects.toBeInstanceOf(MoveDisconnectedError);
    Object.assign(peer, { closed: true });
    await expect(link.request("manifest", null)).rejects.toBeInstanceOf(MoveDisconnectedError);
  });
});

describe("옛 주소 넘기기", () => {
  const OLD = "https://moss.dongpark.dev";
  const run = (url: string, opts: { moved?: string | null; win?: object } = {}) => {
    const u = new URL(url);
    const replace = vi.fn();
    const win = {
      ...opts.win,
      location: { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, replace },
    };
    const store = { getItem: () => (opts.moved === undefined ? "https://memo.dooda.space" : opts.moved) };
    new Function("window", "localStorage", MOVED_REDIRECT_SCRIPT)(win, store);
    return replace.mock.calls[0]?.[0] as string | undefined;
  };

  it("옮긴 브라우저는 같은 경로로 간다", () => {
    expect(run(`${OLD}/j/tok%20en?a=1#h`)).toBe("https://memo.dooda.space/j/tok%20en?a=1#h");
    expect(run(`${OLD}/b/123`)).toBe("https://memo.dooda.space/b/123");
  });

  it("옮기지 않은 브라우저, 맥 앱, 앱 로그인, 새 주소는 그대로 둔다", () => {
    expect(run(`${OLD}/b/123`, { moved: null })).toBeUndefined();
    expect(run(`${OLD}/b/123`, { win: { __MOSS_DESKTOP_HOST__: true } })).toBeUndefined();
    expect(run(`${OLD}/b/123?simple=1&desktop=1`)).toBeUndefined();
    expect(run(`${OLD}/desktop-auth?port=1`)).toBeUndefined();
    expect(run(`${OLD}/?stay=1`)).toBeUndefined();
    expect(run("https://memo.dooda.space/b/123")).toBeUndefined();
  });
});
