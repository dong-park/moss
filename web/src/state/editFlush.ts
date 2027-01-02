/**
 * cmd-z-undo n4 — 편집기 flush 훅.
 *
 * 편집기는 마지막 입력을 0.2초 디바운스 뒤에 문서에 쓴다. 편집 묶음을 닫기 직전에
 * 스토어가 runEditFlush를 불러 남은 본문을 먼저 내보낸다. 그래야 마지막 0.2초 안의
 * 글이 묶음 밖 새 단계가 되거나, 창을 닫으며 버려지지 않는다.
 * 편집 가능한 편집기가 마운트될 때 registerEditFlush로 등록하고 언마운트 때 푼다.
 */

type Flush = () => void;

/** 보드를 떠나기 직전에 끝낼 손짓(그리던 획, 끌던 카드). */
const leavers = new Set<Flush>();

const flushers = new Set<Flush>();

/** flush 훅 등록. 해제 함수를 돌려준다. */
export function registerEditFlush(fn: Flush): () => void {
  flushers.add(fn);
  return () => {
    flushers.delete(fn);
  };
}

/** 등록된 편집기의 남은 본문을 모두 내보낸다. 훅 오류는 삼킨다. */
export function runEditFlush(): void {
  for (const fn of [...flushers]) {
    try {
      fn();
    } catch {
      /* 편집기가 이미 destroy됐으면 내보낼 것이 없다 */
    }
  }
}

/**
 * 손짓이 진행 중인 동안 건다. 떼기 전에 보드가 바뀌면 여기서 손짓을 끝내 떠나는 보드에 저장한다 —
 * 새 보드에 쓰거나 잃지 않는다. 해제 함수를 돌려준다.
 */
export function registerBoardLeave(fn: Flush): () => void {
  leavers.add(fn);
  return () => {
    leavers.delete(fn);
  };
}

/** 진행 중인 손짓과 편집기의 남은 글을 지금 보드에 쓴다. 보드를 바꾸기 직전에 부른다. */
export function runBoardLeave(): void {
  for (const fn of [...leavers]) {
    try {
      fn();
    } catch (err) {
      console.warn("[moss] 보드를 떠나며 손짓을 끝내지 못했다", err);
    }
  }
  runEditFlush();
}
