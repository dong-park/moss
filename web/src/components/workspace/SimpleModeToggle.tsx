"use client";

import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/state/workspace";
import { useT } from "@/i18n/Provider";
import { CollapseIcon, ExpandIcon } from "@/components/icons";
import { layout } from "@/design/tokens";
import { useCompactControls } from "./useCompactControls";
import { mobileBarCard, mobileBarHidden } from "./mobileCanvas";
import styles from "./canvasControls.module.css";

/** 좌하단 구석 감지 크기(px, 화면 기준). 이 안에 포인터가 오면 단추가 보인다. */
const CORNER_ZONE = 88;

/**
 * spec/simple-mode 성공 기준 5·6 — 간편모드 단추.
 *
 * 평소에는 숨고(불투명도 0, 클릭 통과) 왼쪽 아래 구석에 포인터가 들어올 때만 보인다.
 * 숨은 채로 Tab 포커스를 받으면 보인다 — 키보드만으로도 켜고 끌 수 있어야 한다.
 * 터치 기기에는 hover가 없어 CSS가 늘 보이게 한다(canvasControls.module.css).
 */
export function SimpleModeToggle() {
  const t = useT();
  const simpleMode = useWorkspace((s) => s.simpleMode);
  const toggleSimpleMode = useWorkspace((s) => s.toggleSimpleMode);
  const compact = useCompactControls();
  // 조작 바(MobileCardActions)가 뜨는 조건과 같다.
  const barShown = useWorkspace((s) => !!mobileBarCard(s) && !mobileBarHidden(s));
  const [inCorner, setInCorner] = useState(false);
  const [focused, setFocused] = useState(false);
  // 포인터로 눌렀는지 — 키보드(Enter·Space)로는 pointerdown이 오지 않는다.
  const pointerDown = useRef(false);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const nowIn = e.clientX <= CORNER_ZONE && e.clientY >= window.innerHeight - CORNER_ZONE;
      // 값이 바뀔 때만 다시 그린다 — 포인터가 움직일 때마다 재렌더하지 않는다.
      setInCorner((prev) => (prev === nowIn ? prev : nowIn));
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);

  const visible = inCorner || focused;
  // moss/190: 좁은 폭에서 카드를 고르면 아래 조작 바가 왼쪽 아래까지 넓어져 겹친다.
  // 확대 바처럼 바가 떠 있는 동안만 비킨다 — 빈 곳을 눌러 고르기를 풀면 돌아온다.
  if (compact && barShown) return null;
  // 폰에서는 간편모드를 계정 메뉴에서 켠다. 켜진 동안에는 계정 메뉴가 숨으므로 끄는 단추만 남긴다.
  if (compact && !simpleMode) return null;
  const label = simpleMode
    ? t("workspace.simpleMode.off")
    : t("workspace.simpleMode.on");

  return (
    <button
      type="button"
      data-simple-toggle=""
      data-visible={visible ? "true" : "false"}
      aria-pressed={simpleMode}
      aria-label={label}
      title={label}
      onClick={() => {
        toggleSimpleMode();
        // 포인터로 누른 뒤에는 포커스를 남기지 않는다 — 남기면 단추가 계속 보인다(AC-9).
        if (pointerDown.current) {
          pointerDown.current = false;
          setFocused(false);
        }
      }}
      onPointerDown={() => {
        pointerDown.current = true;
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className={`${styles.simpleToggle} fixed left-4 z-[var(--z-panel)] grid h-8 w-8 place-items-center rounded-full text-text-muted`}
      style={{
        bottom: compact
          ? `calc(${layout.dock.bottomMargin}px + env(safe-area-inset-bottom, 0px))`
          : "16px",
        background: "var(--gradient-paper)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      {simpleMode ? <ExpandIcon size={16} /> : <CollapseIcon size={16} />}
    </button>
  );
}
