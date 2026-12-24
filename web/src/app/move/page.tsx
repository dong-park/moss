import type { Metadata } from "next";
import { MovePage } from "@/components/move/MovePage";

export const metadata: Metadata = { title: "자료 옮기기 · 두다 메모", robots: { index: false } };

export default function Page() {
  return <MovePage />;
}
