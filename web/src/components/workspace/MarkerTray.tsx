"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { motion, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { layout } from "@/design/tokens";
import { useWorkspace } from "@/state/workspace";
import { isClothHeld, isPhoneViewport } from "@/state/marker/heldTool";
import { useT } from "@/i18n/Provider";
import { MARKER_COLOR_VALUE } from "@/state/marker/tokens";
import { MarkerPanel } from "./MarkerPanel";
import { CLOTH_FRAME_COLOR, CLOTH_GLYPH, penGlyph } from "./markerGlyph";
import { useTouchControls } from "./useTouchControls";
import { useCoarsePointer } from "./useCoarsePointer";

/** 그림은 확대 최대 크기(72px)로 그려 줄인다 — 테두리도 같은 좌표에 그린다. */
const FRAME_RATIO = layout.dock.iconHover / layout.dock.iconBase;
const FRAME_SIZE = 44 * FRAME_RATIO;

const subscribeResize = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};

/** 아이패드(터치, 폰이 아닌 크기)는 지우개가 펜 메뉴 밖, 독에 나와 있다. */
export function useEraserOnDock(): boolean {
  // useTouchControls 는 좁은 마우스 창도 터치로 본다. 여기서는 실제 손가락 화면만 센다.
  const touch = useCoarsePointer();
  const phone = useSyncExternalStore(subscribeResize, isPhoneViewport, () => false);
  return touch && !phone;
}

const BUTTON_CLASS =
  "relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus,#2f6be0)]";

/** 마카·지우개 단추의 속: 든 표시 테두리와 그림. */
function ToolGlyph({ glyph, frameColor, size }: { glyph: string; frameColor: string | null; size?: MotionValue<number> }) {
  // 독 밖(테스트)에서는 size가 없다 — 훅 순서를 지키려고 고정값을 대신 넣는다.
  const restSize = useMotionValue<number>(layout.dock.iconBase);
  const scaleValue = useTransform(size ?? restSize, (v) => v / layout.dock.iconHover);
  const scale = size ? scaleValue : null;
  const frameStyle = frameColor
    ? ({
        borderStyle: "solid",
        borderColor: frameColor,
        background: `color-mix(in srgb, ${frameColor} 16%, #fff)`,
      } as const)
    : null;
  return (
    <>
      {/* 든 표시: 40px 그림에 44px 테두리. 확대 중에는 그림과 같은 배율로 커진다. */}
      {frameStyle && (scale ? (
        <motion.span
          aria-hidden
          data-marker-frame=""
          className="pointer-events-none absolute left-1/2 top-1/2"
          style={{
            ...frameStyle,
            width: FRAME_SIZE,
            height: FRAME_SIZE,
            marginLeft: -FRAME_SIZE / 2,
            marginTop: -FRAME_SIZE / 2,
            borderWidth: 2.5 * FRAME_RATIO,
            borderRadius: 12 * FRAME_RATIO,
            scale,
          }}
        />
      ) : (
        <span
          aria-hidden
          data-marker-frame=""
          className="pointer-events-none absolute left-1/2 top-1/2 h-[44px] w-[44px] -translate-x-1/2 -translate-y-1/2 rounded-[12px]"
          style={{ ...frameStyle, borderWidth: 2.5 }}
        />
      ))}
      {scale ? (
        <motion.img
          src={glyph}
          alt=""
          width={layout.dock.iconHover}
          height={layout.dock.iconHover}
          draggable={false}
          className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none object-contain"
          style={{
            width: layout.dock.iconHover,
            height: layout.dock.iconHover,
            marginLeft: -layout.dock.iconHover / 2,
            marginTop: -layout.dock.iconHover / 2,
            scale,
            willChange: "transform",
          }}
        />
      ) : (
        <img src={glyph} alt="" width={40} height={40} draggable={false} className="relative h-full w-full select-none object-contain" />
      )}
    </>
  );
}

function ToolLabel({ children }: { children: string }) {
  return (
    <span data-dock-label="true" className="pointer-events-none absolute -top-6 whitespace-nowrap rounded bg-bg/95 px-1.5 py-1 text-[11px] leading-none text-text">
      {children}
    </span>
  );
}

/** 아이패드 독의 지우개. 톡 치면 들고, 다시 톡 치면 들기 전으로 돌아간다. */
export function EraserButton({ size, showLabel = false }: { size?: MotionValue<number>; showLabel?: boolean }) {
  const t = useT();
  const held = useWorkspace((s) => isClothHeld(s.heldTool));
  const toggleCloth = useWorkspace((s) => s.toggleCloth);
  return (
    <div data-dock-eraser="true" className="relative flex h-full items-center">
      <motion.button
        type="button"
        data-dock-id="eraser"
        aria-label={t("workspace.marker.cloth")}
        aria-pressed={held}
        onClick={toggleCloth}
        className={BUTTON_CLASS}
        style={size ? { width: size, height: size } : undefined}
      >
        <ToolGlyph glyph={CLOTH_GLYPH} frameColor={held ? CLOTH_FRAME_COLOR : null} size={size} />
        {showLabel && <ToolLabel>{t("workspace.marker.cloth")}</ToolLabel>}
      </motion.button>
    </div>
  );
}

/**
 * 독의 마카 버튼 하나.
 * 마우스: 누르면 마지막 색 마카를 들고, 든 채 누르면 내려놓는다. 색·굵기·천은 캤버스 오른쪽 클릭 팔레트에 있다.
 * 터치: 오른쪽 클릭이 없으니 누르면 메뉴가 열린다. 아이패드는 지우개가 옆의 [[EraserButton]]으로 나와 있다. 메뉴 밖을 누르면 메뉴만 닫히고, 집어 든 도구는 그대로다.
 */
export function MarkerTray({ size, showLabel = false }: { size?: MotionValue<number>; showLabel?: boolean } = {}) {
  const t = useT();
  const heldTool = useWorkspace((s) => s.heldTool);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastColor = useWorkspace((s) => s.lastMarkerColor);
  const touch = useTouchControls();
  const eraserOnDock = useEraserOnDock();
  // 지우개가 독에 나와 있으면 이 단추는 지우개를 든 동안에도 펜이다.
  const cloth = !eraserOnDock && heldTool?.kind === "cloth";
  const held = heldTool?.kind === "marker" || cloth;
  // 띠와 펜촉은 늘 지금 색이다. 내려놓았으면 다음에 쓸 색이다.
  const color = heldTool?.kind === "marker" ? heldTool.color : lastColor;
  const glyph = cloth ? CLOTH_GLYPH : penGlyph(MARKER_COLOR_VALUE[color]);
  const frameColor = cloth ? CLOTH_FRAME_COLOR : MARKER_COLOR_VALUE[color];
  const onClick = () => {
    if (touch) {
      setOpen((v) => !v);
      return;
    }
    const ws = useWorkspace.getState();
    if (ws.heldTool) ws.releaseTool();
    else ws.holdMarker(ws.lastMarkerColor);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex h-full items-center">
      <motion.button
        type="button"
        data-dock-id="marker"
        aria-label={t("workspace.marker.panel.title")}
        aria-pressed={held}
        aria-description={cloth ? t("workspace.marker.cloth") : held ? t(`workspace.marker.color.${color}`) : undefined}
        aria-expanded={touch ? open : undefined}
        data-marker-tray="true"
        onClick={onClick}
        className={BUTTON_CLASS}
        // 독이 주는 확대 크기. 독 밖(테스트)에서는 40px 그대로다.
        style={size ? { width: size, height: size } : undefined}
      >
        <ToolGlyph glyph={glyph} frameColor={held ? frameColor : null} size={size} />
        {showLabel && !open && <ToolLabel>{t("workspace.marker.panel.title")}</ToolLabel>}
      </motion.button>
      {touch && open && <MarkerPanel showEraser={!eraserOnDock} />}
    </div>
  );
}

