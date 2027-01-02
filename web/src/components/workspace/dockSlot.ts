import { create } from "zustand";

/** 지금 화면 아래에 떠 있는 독바(도구 독·카드 도구). 터치 화면의 배율 숫자가 그 옆에 붙는다. */
export const useDockSlot = create<{ el: HTMLElement | null }>(() => ({ el: null }));

/** 독바 뿌리에 단다. 콜백 ref 라 참조가 바뀌지 않는다. */
export const dockSlotRef = (el: HTMLElement | null) => useDockSlot.setState({ el });
