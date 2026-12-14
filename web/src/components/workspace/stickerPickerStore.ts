import { create } from "zustand";

/** spec 210 — 스티커 고르기 창 열림 상태. 도크 스티커 버튼과 글자 키 S가 같은 길로 연다. */
interface StickerPickerState {
  open: boolean;
  toggle: () => void;
  close: () => void;
}

export const useStickerPicker = create<StickerPickerState>((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false }),
}));
