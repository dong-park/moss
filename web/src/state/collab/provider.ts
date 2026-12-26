import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import type * as Y from "yjs";

/**
 * FEAT-collab-auth n7 — Hocuspocus provider 얇은 래퍼.
 *
 * 스토어는 이 인터페이스만 알고, 테스트는 가짜 팩토리를 주입한다. 실제
 * `@hocuspocus/provider` import는 이 파일에만 있다 — 나머지 코드는 provider
 * 없이도 로드된다.
 */

/** provider 연결 상태. store의 status와 같은 어휘를 쓴다. */
export type CollabStatus = "connecting" | "connected" | "disconnected";

/**
 * Awareness 최소 인터페이스(y-protocols Awareness). 스토어가 쓰는 것만 노출한다.
 * 직접 y-protocols에 의존하지 않으려고 여기서 좁게 선언한다.
 */
export interface CollabAwareness {
  /** 이 클라이언트의 Yjs clientID. 자기 자신을 원격 목록에서 걸러내는 데 쓴다. */
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  setLocalStateField(field: string, value: unknown): void;
  on(event: "change", handler: () => void): void;
  off(event: "change", handler: () => void): void;
}

export interface CollabProviderConfig {
  url: string;
  /** 문서 이름 = boardId (n5 계약). */
  name: string;
  document: Y.Doc;
  /**
   * (재)연결 때마다 불린다. 액세스 토큰이 만료 임박이면 조용히 갱신하고
   * 보드 토큰을 새로 받는다 — AC-11에서 사용자 개입 없이 재연결되는 근거.
   */
  token: () => Promise<string>;
  onStatus(status: CollabStatus): void;
  onAuthenticationFailed(reason: string): void;
  /** 서버가 연결을 끊은 close code. 4403이면 해제·내보내기. */
  onClose(code: number): void;
  /**
   * 첫 핸드셰이크가 끝났을 때. 업로드용 일회 연결이 이 신호로 끝을 잡는다.
   * 활성 세션은 쓰지 않는다.
   */
  onSynced?(): void;
  /**
   * 서버가 이 클라이언트의 로컬 변경을 모두 받아 적용했다고 답했을 때(SyncStatus).
   * `onSynced`는 서버의 step2를 받는 순간 올라서 "서버가 내 내용을 받았다"는 뜻이
   * 아니다 — 올린 내용을 확인해야 하는 호출자는 이 신호를 쓴다.
   */
  onAcknowledged?(): void;
}

export interface CollabProviderHandle {
  awareness: CollabAwareness | null;
  connect(): void;
  disconnect(): void;
  destroy(): void;
}

export interface CollabProviderFactory {
  create(config: CollabProviderConfig): CollabProviderHandle;
}

function mapStatus(status: WebSocketStatus): CollabStatus {
  if (status === WebSocketStatus.Connected) return "connected";
  if (status === WebSocketStatus.Connecting) return "connecting";
  return "disconnected";
}

/** 서버가 내보내기·해제로 끊을 때 쓰는 close code (n5 server.ts). */
export const CLOSE_FORBIDDEN = 4403;
/** 동기화 문서가 한도(10MB)를 넘어 서버가 끊을 때 쓰는 close code (sync/server.ts). */
export const CLOSE_DOCUMENT_TOO_LARGE = 4413;
/** 보드의 동시 연결 한도에 닿아 서버가 끊을 때 쓰는 close code (sync/server.ts). */
export const CLOSE_BOARD_FULL = 4429;

/**
 * 서버가 이 연결을 받지 않겠다고 끊은 close code인가. 그 밖의 끊김(1006 등 네트워크·재시작)은
 * 일시적이다 — provider 가 스스로 다시 붙으므로 실패로 치지 않는다.
 */
export function isRejectingClose(code: number): boolean {
  return (
    code === CLOSE_FORBIDDEN || code === CLOSE_DOCUMENT_TOO_LARGE || code === CLOSE_BOARD_FULL
  );
}

/** spec §7: 재연결은 1초에서 시작해 최대 3초, 무작위 지연을 섞는다. */
const RECONNECT_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 3000;

/** destroy() 뒤에도 남는 재연결 타이머가 새 소켓을 열지 못하게 막는다. */
class BoundedWebsocket extends HocuspocusProviderWebsocket {
  private destroyed = false;

  override connect(): Promise<unknown> {
    if (this.destroyed) return Promise.resolve();
    return super.connect();
  }

  override destroy(): void {
    this.destroyed = true;
    super.destroy();
  }
}

export const realProviderFactory: CollabProviderFactory = {
  create(config) {
    // url만 주면 지연 옵션을 못 주고 provider.destroy()가 소켓을 함께 정리하지 않는다.
    const websocket = new BoundedWebsocket({
      url: config.url,
      delay: RECONNECT_DELAY_MS,
      minDelay: RECONNECT_DELAY_MS,
      maxDelay: RECONNECT_MAX_DELAY_MS,
      factor: 2,
      jitter: true,
      autoConnect: false,
    });
    const provider = new HocuspocusProvider({
      websocketProvider: websocket,
      name: config.name,
      document: config.document,
      token: config.token,
      onStatus: ({ status }) => config.onStatus(mapStatus(status)),
      onAuthenticationFailed: ({ reason }) => config.onAuthenticationFailed(reason),
      onClose: ({ event }) => config.onClose(event.code),
      onSynced: () => config.onSynced?.(),
      onUnsyncedChanges: ({ number }) => {
        if (number === 0) config.onAcknowledged?.();
      },
    });
    provider.attach();
    return {
      awareness: (provider.awareness as unknown as CollabAwareness | null) ?? null,
      connect: () => {
        void websocket.connect();
      },
      disconnect: () => websocket.disconnect(),
      destroy: () => {
        provider.destroy();
        websocket.destroy();
      },
    };
  },
};
