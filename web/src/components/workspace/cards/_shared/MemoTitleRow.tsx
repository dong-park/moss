"use client";

/* ─────────────────────────────────────────────────────────────
 * FEAT-memo-title — 메모 제목 줄. 앞면(읽기 전용)과 창(편집 가능)이 같은
 * 컴포넌트로 그린다(AC-5). 높이는 [[MEMO_TITLE_ROW_HEIGHT]] 상수로 고정,
 * white-space:nowrap + ellipsis라 제목 길이가 높이를 바꾸지 않는다(AC-6).
 *
 * 펜 1:1: 이 줄은 본문 컬럼(relative, 펜 overlay 기준 박스) 바깥 위에 붙는다.
 * 제목을 달거나 지워도 본문 컬럼의 className·style은 하나도 바꾸지 않는다(AC-4).
 * 폭·좌우 여백은 본문 컬럼과 같은 720px·padding 9px로 왼쪽 끝이 맞는다(§7).
 *
 * 앞면은 읽기 전용일 때 제목이 없으면 이 줄을 아예 그리지 않는다(AC-2).
 * 편집 모드(앞면·창)에서는 제목이 비어도 항상 입력 줄을 그려 앞면에서 새 제목을
 * 만들 수 있게 한다 — placeholder는 편집 가능할 때만 보인다(AC-1·AC-3).
 * ───────────────────────────────────────────────────────────── */

import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import styles from "./memoMobile.module.css";
import { fitTitlePx, maxTitleCss, stepTitlePx, TITLE_LINE_HEIGHT, TITLE_SIZE_SCALE } from "./memoTitleFit";
import type { MemoTitleAlign, TextSize } from "@/state/db/schema";
import { t } from "@/i18n";
import { isCommitEnter, useImeSafeBlur } from "../../ime";
import {
  MEMO_CONTENT_WIDTH,
  MEMO_TITLE_ROW_HEIGHT,
} from "./memoLayout";

type TitleField = HTMLInputElement | HTMLTextAreaElement;

// .moss-md 가 글자 크기를 정하므로 인라인으로 이긴다.
const MEMO_TITLE_FONT_PX = 24;

// 앞면 제목이 메모 안에 다 들어가는 글자 크기를 잰다. 재지 못하면 null(CSS 최대 크기).
function useFrontTitleFit(
  ref: React.RefObject<HTMLElement | null>,
  text: string,
  maxLines: number,
  enabled: boolean,
  scale: number,
): number | null {
  const [px, setPx] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.parentElement;
    if (!enabled || !box || !text) {
      setPx(null);
      return;
    }
    const measure = () => {
      const cs = getComputedStyle(box);
      const w = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      if (!(w > 0 && h > 0)) return setPx(null);
      const probe = document.createElement("div");
      probe.className = "moss-md break-keep [overflow-wrap:anywhere]";
      Object.assign(probe.style, {
        position: "absolute",
        visibility: "hidden",
        left: "0",
        top: "0",
        width: `${w}px`,
        fontFamily: "var(--font-memo-hand), var(--font-sans)",
        lineHeight: String(TITLE_LINE_HEIGHT),
      });
      probe.textContent = text;
      box.appendChild(probe);
      const heightAt = (p: number) => {
        probe.style.fontSize = `${p}px`;
        return probe.offsetHeight;
      };
      const fitM = fitTitlePx(heightAt, w, h, maxLines);
      const next = stepTitlePx(fitM, scale === 1 ? fitM : fitTitlePx(heightAt, w, h, maxLines, scale), scale);
      probe.remove();
      setPx(next);
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(box);
    let alive = true;
    document.fonts?.ready.then(() => alive && measure());
    return () => {
      alive = false;
      ro?.disconnect();
    };
  }, [ref, text, maxLines, enabled, scale]);
  return px;
}

export function MemoTitleRow({
  title,
  editable = false,
  variant = "column",
  frontLines = 4,
  align = "topLeft",
  size = "m",
  placeholder,
  inputRef,
  autoFocus,
  onCommit,
  onEnter,
  onArrowDown,
  onBlur,
}: {
  title: string;
  editable?: boolean;
  autoFocus?: boolean;
  /**
   * `column`은 창에서 쓰는 720px 고정 컬럼 왼쪽 정렬이다.
   * `front`는 앞면 메모지용 — 카드 폭에 맞춘 손글씨를 왼쪽 위부터 쓴다(2026-12-05 사용자 결정).
   */
  variant?: "column" | "front";
  /** front 읽기에서 감쌀 최대 줄 수. 기본 4, 앞면 썸네일이 있으면 2(moss/090). */
  frontLines?: number;
  /** moss/250: front 제목 자리. 줄 맞춤도 따라간다(왼쪽 위 left, 한가운데 center, 오른쪽 위 right). */
  align?: MemoTitleAlign;
  /** moss/250: front 제목 크기 단계. M 이 지금 크기다. */
  size?: TextSize;
  /** front 변형에서 제목이 비었을 때 보여줄 흐린 글씨. */
  placeholder?: string;
  /** 앞면은 편집 진입 시 이 입력에 포커스를 박는다(FEAT-memo-front-title-only). */
  inputRef?: React.Ref<TitleField>;
  onCommit?: (title: string) => void;
  /** Enter — 커서를 본문 맨 앞으로 보낸다(AC-5). */
  onEnter?: () => void;
  /** ArrowDown — 본문 맨 앞으로 내려간다(Enter와 같은 목적지). */
  onArrowDown?: () => void;
  /** blur 시 새 포커스 대상(relatedTarget) 전달 — 카드 스코프 blur 가드용(AC-3). */
  onBlur?: (relatedTarget: EventTarget | null) => void;
}) {
  // 한글 조합 중 blur면 조합이 끝난 뒤 알린다 — 제목이 확정된 글자로 저장된다(T11).
  const handleBlur = useImeSafeBlur<TitleField>((e) => onBlur?.(e.relatedTarget));
  const front = variant === "front";
  const frontRef = useRef<HTMLElement>(null);
  const scale = TITLE_SIZE_SCALE[size] ?? 1;
  const fitPx = useFrontTitleFit(frontRef, title, frontLines, front, scale);
  useImperativeHandle(
    inputRef,
    () =>
      (frontRef.current instanceof HTMLInputElement || frontRef.current instanceof HTMLTextAreaElement
        ? frontRef.current
        : null) as TitleField,
    [editable],
  );
  // 앞면 제목은 카드 폭(cqw)에 맞춰 커지되 글이 메모 안에 다 들어가게 줄인다.
  // 멀리 줌에서는 화면 기준 하한(--memo-title-floor × 역배율)보다 작아지지 않는다.
  // 손글씨는 같은 크기의 고딕보다 작아 보여 폭 비율을 크게 잡는다.
  const frontFontSize = `max(${fitPx == null ? maxTitleCss(scale) : `${fitPx}px`}, calc(var(--memo-title-floor, 0px) * var(--zoom-inv, 1)))`;
  const frontFont: React.CSSProperties = {
    fontFamily: "var(--font-memo-hand), var(--font-sans)",
    fontSize: frontFontSize,
    lineHeight: 1.15,
    textAlign: align === "center" ? "center" : align === "topRight" ? "right" : "left",
  };
  const style: React.CSSProperties = front
    ? // globals.css 의 `*:focus-visible` 링이 층 밖이라 focus-visible:outline-none 보다 이긴다.
      // 한가운데는 입력 칸도 글 높이만큼만 차지해야 세로 가운데에 선다.
      align === "center"
      ? { ...frontFont, width: "100%", height: "auto", maxHeight: "100%", fieldSizing: "content", padding: 0, outline: "none" } as React.CSSProperties
      : { ...frontFont, width: "100%", height: "100%", padding: 0, outline: "none" }
    : // 창의 제목 줄도 포커스 링을 끈다 — 본문 위에 테두리 상자처럼 보였다(2026-12-14 사용자 결정).
      { width: MEMO_CONTENT_WIDTH, height: MEMO_TITLE_ROW_HEIGHT, padding: "0 9px", outline: "none", fontSize: MEMO_TITLE_FONT_PX };

  // AC-2: 컬럼 변형(창)은 빈 제목 줄을 그리지 않는다. 가운데 변형(앞면)은 빈
  // 메모도 흐린 안내 글씨를 보여준다 — 누를 자리가 있어야 제목을 만들 수 있다.
  if (!editable && !title && !front) return null;

  if (!editable) {
    if (front) {
      // 앞면 읽기: 왼쪽 위부터 네 줄까지 감싼다.
      return (
        <div
          ref={frontRef as React.Ref<HTMLDivElement>}
          className={[
            // break-keep은 낱말 사이에서 줄을 바꾸고, 카드보다 긴 낱말("2,600,000원")은 잘라 넘긴다.
            "moss-md select-none overflow-hidden break-keep [overflow-wrap:anywhere]",
            title ? "text-text" : "text-text-faint",
          ].join(" ")}
          style={{
            ...frontFont,
            width: "100%",
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: frontLines,
          }}
        >
          {title || placeholder}
        </div>
      );
    }
    return (
      <div
        className={[
          `moss-md select-none overflow-hidden whitespace-nowrap text-ellipsis font-bold ${styles.title}`,
          title ? "text-text" : "text-text-faint",
        ].join(" ")}
        style={style}
      >
        {title || placeholder}
      </div>
    );
  }

  const fieldProps = {
    autoFocus,
    "data-memo-title-input": "",
    style,
    value: title,
    // 앞면(front)은 읽기 상태와 같은 안내 글씨를 쓴다 — 고치기로 들어가도
    // 줄이 바뀌지 않고 깜빡이는 커서만 생긴다(2026-09-22 사용자 결정).
    placeholder: placeholder ?? t("workspace.memo.title.placeholder"),
    "aria-label": t("workspace.memo.title.label"),
    onBlur: handleBlur,
    onKeyDown: (e: React.KeyboardEvent<TitleField>) => {
      if (isCommitEnter(e)) {
        e.preventDefault();
        onEnter?.();
      } else if (e.key === "ArrowDown" && !front) {
        e.preventDefault();
        onArrowDown?.();
      }
    },
  };

  if (front) {
    // 앞면 고치기는 읽기와 같은 크기로 줄바꿈한다 — 한 줄 입력처럼 옆으로 밀리지 않는다.
    // 제목은 한 줄 값이라 붙여 넣은 줄바꿈은 input 처럼 지운다.
    return (
      <textarea
        {...fieldProps}
        ref={frontRef as React.Ref<HTMLTextAreaElement>}
        rows={1}
        className={[
          "moss-md w-full resize-none overflow-hidden break-keep border-none bg-transparent text-text outline-none placeholder:text-text-faint [overflow-wrap:anywhere]",
          // 앞면은 포커스 링을 끈다 — globals.css의 `*:focus-visible` 라임 outline이
          // 카드 폭을 꽉 채운 줄 위아래로 초록 선 두 개로 보인다(2026-09-22 사용자 결정).
          "focus-visible:outline-none",
        ].join(" ")}
        onChange={(e) => onCommit?.(e.target.value.replace(/[\r\n]/g, ""))}
      />
    );
  }

  return (
    <input
      {...fieldProps}
      ref={frontRef as React.Ref<HTMLInputElement>}
      type="text"
      className={`moss-md w-full border-none bg-transparent text-text outline-none placeholder:text-text-faint font-bold ${styles.title}`}
      onChange={(e) => onCommit?.(e.target.value)}
    />
  );
}
