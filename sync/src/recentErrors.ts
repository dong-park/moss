/** 최근 경고와 오류. 어드민이 내부 포트로 읽는다. 프로세스가 다시 뜨면 비워진다. */
export interface RecentError {
  at: number;
  level: "WARN" | "ERROR";
  source: string;
  what: string;
  where?: string;
}

const CAPACITY = 200;
const ring: RecentError[] = [];

export function listRecentErrors(): RecentError[] {
  return [...ring];
}

/** 오류 문장에는 회원 정보가 섞일 수 있어 종류와 코드만 남긴다. 고정 문구에 든 보드 id도 가린다. */
function describe(args: unknown[]): string {
  const [first, ...rest] = args;
  const text = typeof first === "string" ? first.replace(/board \S+/g, "board …").split(": ")[0]!.replace(/:$/, "").slice(0, 200) : "";
  const kinds = [first, ...rest]
    .filter((arg): arg is Error => arg instanceof Error)
    .map((error) => {
      const code = (error as { code?: unknown }).code;
      return typeof code === "string" ? `${error.name} ${code}` : error.name;
    });
  return [text, ...kinds].filter((part) => part !== "").join(" · ") || "자세한 내용은 컨테이너 로그에 있어요";
}

export function recordConsole(level: RecentError["level"], args: unknown[], at: number = Date.now()): void {
  // Hocuspocus가 접속 거절마다 찍는 줄. 만료나 정지 같은 정상 거절이 목록을 채우지 않게 둔다.
  if (typeof args[0] === "string" && args[0].startsWith("[onAuthenticate]")) return;
  ring.unshift({ at, level, source: "sync", what: describe(args) });
  if (ring.length > CAPACITY) ring.length = CAPACITY;
}

/** console.warn과 console.error를 그대로 찍으면서 목록에도 남긴다. */
export function installRecentErrors(target: Pick<Console, "warn" | "error"> = console): void {
  for (const [method, level] of [["warn", "WARN"], ["error", "ERROR"]] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      recordConsole(level, args);
      original(...args);
    };
  }
}
