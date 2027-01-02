"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FRAME_DEFAULT_HEIGHT, useWorkspace } from "@/state/workspace";
import type { Card } from "@/state/workspace";
import { decodeFrameConfig } from "@/state/frameContent";
import { BoardPhoto } from "../photo/BoardPhoto";
import { usePhotoUrl } from "../photo/usePhotoUrl";
import { useT } from "@/i18n/Provider";
import { isCommitEnter } from "../../ime";

/* ─────────────────────────────────────────────────────────────
 * FEAT-sticky-redesign n7 — 메모판(frame) 렌더.
 * 메모보다 아래층(DraggableCard의 zIndex 분기)에 그려지는 이름 붙은 틀이다.
 * 빈 곳 드래그 = 이동, 모서리 = 리사이즈(둘 다 DraggableCard/ResizeHandles가
 * kind==="frame" 분기로 처리) — 이 컴포넌트는 이름표 렌더 + 인라인 이름 편집만 맡는다.
 * ───────────────────────────────────────────────────────────── */

export function FrameCardContent({ card }: { card: Card }) {
  const t = useT();
  const renameFrame = useWorkspace((s) => s.renameFrame);
  // 드래그 중에도 판은 다시 렌더된다 — content가 같으면 다시 파싱하지 않는다.
  const config = useMemo(() => decodeFrameConfig(card.content), [card.content]);
  const name = config.name;
  const selected = useWorkspace((s) => s.selectedIds.includes(card.id));
  // spec/simple-mode AC-2: 간편모드에서는 판 이름표만 감춘다(판 선·면은 그대로).
  const simpleMode = useWorkspace((s) => s.simpleMode);
  const bg = usePhotoUrl(card.attachmentRef);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    const id = requestAnimationFrame(() => inputRef.current?.select());
    return () => cancelAnimationFrame(id);
  }, [editing]);

  const startEditing = () => {
    setDraft(name);
    setEditing(true);
  };

  const commit = () => {
    setEditing(false);
    renameFrame(card.id, draft);
  };

  return (
    <div
      className="relative h-full w-full"
      data-frame-line="true"
      style={{
        // 그룹 선: 화면 기준 1px 실선(PZ-3, --zoom-inv로 줌을 거슬러 곱한다). 고르면 선택 파랑.
        border:
          "calc(1px * var(--zoom-inv, 1)) solid " +
          (selected ? "var(--color-accent-blue)" : "var(--color-frame-line)"),
        borderRadius: 10,
        background: "var(--frame-fill)",
      }}
    >
      {/* FEAT-frame-image-template: 배경 이미지. 판 높이가 이미지 비율을 따르므로 꽉 채운다(D2 A, 원본 진하기 D3 A). */}
      {card.attachmentRef && bg.state !== "loading" && (
        <div
          data-frame-bg={bg.state}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ borderRadius: 9 }}
        >
          {bg.state === "ready" && bg.url ? (
            <BoardPhoto
              key={bg.url}
              use="background"
              url={bg.url}
              storedRef={bg.storedRef}
              width={card.width}
              height={card.height ?? FRAME_DEFAULT_HEIGHT}
              alt=""
            />
          ) : bg.state === "missing" ? (
            <div className="flex h-full w-full items-center justify-center px-2 text-center text-xs text-text-soft">
              {t("cards.photo.missing")}
            </div>
          ) : null}
        </div>
      )}
      {/* spec/simple-mode AC-2: 간편모드에서는 이름표를 그리지 않는다. */}
      {!simpleMode && (
        <div
          role={editing ? undefined : "button"}
          tabIndex={editing ? undefined : -1}
          onDoubleClick={(e) => {
            e.stopPropagation();
            startEditing();
          }}
          onMouseDown={(e) => {
            // 이름표를 끌면 판이 움직인다(카드가 받는다). 이름을 고치는 중에는 입력칸 몫이다.
            if (editing) e.stopPropagation();
          }}
          // n10 브라우저 결함8: 판 위쪽에 멤버 메모가 붙으면 이름표가 가려졌다 —
          // 판의 DraggableCard 루트가 z-index:1~2(스택 컨텍스트)라 이름표에 아무리
          // 높은 z-index를 줘도 그 컨텍스트 밖의 메모(z:10~40)를 못 넘어선다.
          // DraggableCard가 frame에는 z-index를 아예 안 주도록 바꿔(auto — 새
          // 컨텍스트를 안 만듦) 이름표의 z-index가 world-layer 레벨에서 메모와
          // 직접 비교되게 한다(15 > 미선택 메모 10).
          // 이름표는 판 바깥 왼쪽 위에 둔다 — DraggableCard가 frame은 overflow visible로 둔다.
          // PZ-3: 이름표는 화면 기준 15px — 판 윗변에 아랫변을 붙이고 줌을 거슬러 키운다.
          // 최대 폭도 같은 배율로 나눠 화면에서 판 폭의 80%를 넘지 않게 한다.
          data-frame-label=""
          style={{
            zIndex: 15,
            bottom: "100%",
            left: -1,
            paddingBottom: 4,
            maxWidth: "calc(80% / var(--zoom-inv, 1))",
            transform: "scale(var(--zoom-inv, 1))",
            transformOrigin: "left bottom",
            color: selected ? "var(--color-accent-blue)" : undefined,
          }}
          className="absolute text-[15px] font-semibold leading-5 text-text"
        >
          {editing ? (
            <input
              ref={inputRef}
              value={draft}
              maxLength={40}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (isCommitEnter(e)) {
                  e.preventDefault();
                  commit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(false);
                }
              }}
              className="w-full min-w-[80px] bg-transparent outline-none"
            />
          ) : (
            <span className="block truncate">{name}</span>
          )}
        </div>
      )}
    </div>
  );
}
