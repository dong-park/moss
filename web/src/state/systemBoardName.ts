import { t as defaultT, type Translator } from "@/i18n";
import { useAuth } from "./auth/store";
import { SYSTEM_BOARD_ID } from "./boardIds";
import type { Board } from "./db/schema";

type BoardNames = readonly Pick<Board, "id" | "name">[] | ReadonlyMap<string, Pick<Board, "id" | "name">>;

/**
 * 컴포넌트용: 로그인한 계정 이름을 구독한다. systemBoardName의 세 번째 인자로 넘기면
 * 로그인·로그아웃 직후 기본 캔버스 이름이 바로 다시 그려진다.
 */
export function useAccountName(): string | undefined {
  return useAuth((s) => s.user?.name);
}

/** 로그인한 계정 이름. 로그인하지 않았으면 undefined. */
function currentAccountName(): string | undefined {
  return useAuth.getState().user?.name;
}

/**
 * 기본 캔버스(시스템 보드)의 표시 이름 (spec/finder-folders.md "root와 시스템 보드").
 * 사용자가 바꾼 이름 → 로그인한 계정 이름 → "기본 캔버스" 순이다. "내 벽"이라는 말은 쓰지 않는다.
 * 탭 줄·경로·휴지통·메모 표·검색 결과가 모두 이 함수를 거친다 — 이름을
 * 바꾸면 어디서나 같은 글자가 나와야 하기 때문이다. `t`는 컴포넌트의 useT 결과를
 * 넘기면 언어 변경을 따라가고, 생략하면 모듈 번역기를 쓴다. `accountName`을 생략하면
 * 로그인 상태에서 읽는다(컴포넌트는 useAuth를 구독해 넘기면 로그인 변화를 따라간다).
 */
export function systemBoardName(
  boards: BoardNames,
  t: Translator = defaultT,
  accountName: string | null | undefined = currentAccountName(),
): string {
  const row = Array.isArray(boards)
    ? (boards as readonly Pick<Board, "id" | "name">[]).find((b) => b.id === SYSTEM_BOARD_ID)
    : (boards as ReadonlyMap<string, Pick<Board, "id" | "name">>).get(SYSTEM_BOARD_ID);
  const stored = row?.name?.trim() ?? "";
  if (stored !== "") return stored;
  const account = accountName?.trim() ?? "";
  if (account !== "") return account;
  return t("workspace.boardPicker.system");
}
