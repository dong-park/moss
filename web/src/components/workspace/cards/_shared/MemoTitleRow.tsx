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

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import styles from "./memoMobile.module.css";
import { fitTitlePx, maxTitleCss, stepTitlePx, TITLE_LINE_HEIGHT, TITLE_SIZE_SCALE } from "./memoTitleFit";
import type { MemoTitleAlign, TextSize } from "@/state/db/schema";
import { t } from "@/i18n";
import { registerEditFlush } from "@/state/editFlush";
import { isCommitEnter, isComposingIn, useImeSafeBlur } from "../../ime";
import { isUndoZKey } from "../../undoKeys";
import type { TitleSpill } from "./useTitleSpill";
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

const HANGUL_END = /[\u3131-\u318e\uac00-\ud7a3]$/;

/** 입력기가 아직 이 글자를 만드는 중인가. 조합 이벤트가 없는 사파리 한글은 입력 종류로 본다(ime.ts). */
function isComposingInput(el: HTMLElement, input: InputEvent): boolean {
  if (isComposingIn(el) || input.isComposing) return true;
  if (input.inputType === "insertReplacementText") return true;
  return input.inputType === "insertText" && input.data?.length === 1 && HANGUL_END.test(input.data);
}

/** 사파리처럼 조합 끝을 알리지 않는 입력에서, 이만큼 쉬면 글자가 정해진 것으로 본다. */
const COMPOSE_IDLE_MS = 600;

/**
 * 제목 칸의 입력을 스토어로 보낸다. 넘칠 글을 한글로 조합하는 동안에는 칸에만 두고(`held`), 조합이
 * 끝나면 보낸다. 도중에 값을 자르면 입력기가 만들던 글자가 깨진다.
 */
function useTitleInput(
  ref: React.RefObject<HTMLElement | null>,
  editable: boolean,
  front: boolean,
  spill: TitleSpill | undefined,
  onCommit: ((title: string) => void) | undefined,
) {
  const [held, setHeld] = useState<string | null>(null);
  const [caret, setCaret] = useState<{ at: number } | null>(null);
  const pending = useRef<{ raw: string; caret: number; timer?: ReturnType<typeof setTimeout> } | null>(null);

  // 칸의 값이 바뀌면 브라우저가 커서를 끝으로 보낸다 — 값이 그려진 뒤 제자리에 둔다.
  useLayoutEffect(() => {
    if (caret) (ref.current as TitleField | null)?.setSelectionRange?.(caret.at, caret.at);
  }, [ref, caret]);

  const drop = () => {
    clearTimeout(pending.current?.timer);
    pending.current = null;
    setHeld(null);
  };
  const submit = (raw: string, at: number, bulk: boolean) => {
    drop();
    const next = spill?.type(raw, at, bulk) ?? null;
    if (next !== null) setCaret({ at: next });
    else onCommit?.(front ? raw.replace(/[\r\n]/g, "") : raw);
  };
  const flushHeld = () => {
    const p = pending.current;
    if (p) submit(p.raw, p.caret, false);
  };
  const latest = useRef(flushHeld);
  useLayoutEffect(() => {
    latest.current = flushHeld;
  });
  const hold = (el: TitleField, at: number) => {
    clearTimeout(pending.current?.timer);
    pending.current = { raw: el.value, caret: at };
    setHeld(el.value);
    if (!isComposingIn(el)) pending.current.timer = setTimeout(() => latest.current(), COMPOSE_IDLE_MS);
  };

  // 조합이 끝나도 바로 다음 글자 조합이 이어질 수 있다 — 한 틱 뒤에도 조합 중이 아니면 넘긴다.
  const onCompositionEnd = useCallback(() => {
    setTimeout(() => {
      if (pending.current && !isComposingIn(ref.current)) latest.current();
    }, 0);
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!editable || !el) return;
    el.addEventListener("compositionend", onCompositionEnd);
    return () => el.removeEventListener("compositionend", onCompositionEnd);
  }, [ref, editable, onCompositionEnd]);

  // 편집 묶음이 닫히거나 칸이 사라지기 전에 남은 글을 넘긴다.
  useEffect(() => {
    if (!editable) return;
    return registerEditFlush(() => latest.current());
  }, [editable]);
  useLayoutEffect(() => () => latest.current(), []);

  return { held, setCaret, submit, hold, flushHeld };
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
  spill,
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
  /** 80자를 넘긴 글을 본문으로 넘기는 길. 없으면 onCommit 만 부른다. */
  spill?: TitleSpill;
  /** Enter — 커서를 본문 맨 앞으로 보낸다(AC-5). */
  onEnter?: () => void;
  /** ArrowDown — 본문 맨 앞으로 내려간다(Enter와 같은 목적지). */
  onArrowDown?: () => void;
  /** blur 시 새 포커스 대상(relatedTarget) 전달 — 카드 스코프 blur 가드용(AC-3). */
  onBlur?: (relatedTarget: EventTarget | null) => void;
}) {
  const front = variant === "front";
  const frontRef = useRef<HTMLElement>(null);
  const { held, setCaret, submit, hold, flushHeld } = useTitleInput(frontRef, editable, front, spill, onCommit);
  // 한글 조합 중 blur면 조합이 끝난 뒤 알린다 — 제목이 확정된 글자로 저장된다(T11).
  const handleBlur = useImeSafeBlur<TitleField>((e) => {
    flushHeld();
    onBlur?.(e.relatedTarget);
  });
  const scale = TITLE_SIZE_SCALE[size] ?? 1;
  const fitPx = useFrontTitleFit(frontRef, held ?? title, frontLines, front, scale);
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
    value: held ?? title,
    // 앞면(front)은 읽기 상태와 같은 안내 글씨를 쓴다 — 고치기로 들어가도
    // 줄이 바뀌지 않고 깜빡이는 커서만 생긴다(2026-09-22 사용자 결정).
    placeholder: placeholder ?? t("workspace.memo.title.placeholder"),
    "aria-label": t("workspace.memo.title.label"),
    onBlur: handleBlur,
    onChange: (e: React.ChangeEvent<TitleField>) => {
      const el = e.target;
      const input = e.nativeEvent as InputEvent;
      const caret = el.selectionEnd ?? el.value.length;
      if (spill && isComposingInput(el, input) && (held !== null || spill.overflows(el.value, caret))) {
        hold(el, caret);
        return;
      }
      // 줄바꿈 글쇠는 제목에 줄을 만들지 않는다. 붙여넣은 줄바꿈은 넘친 글에서 살린다.
      const value = input.inputType === "insertLineBreak" ? el.value.replace(/[\r\n]/g, "") : el.value;
      submit(value, caret, value.length - title.length > 1 && held === null);
    },
    onPaste: (e: React.ClipboardEvent<TitleField>) => {
      // 한 줄 칸은 브라우저가 줄바꿈을 지우고 넣는다. 넘칠 글이면 원문을 직접 받는다.
      const text = spill && e.clipboardData.getData("text/plain");
      if (!text) return;
      const el = e.currentTarget;
      const from = el.selectionStart ?? el.value.length;
      const raw = el.value.slice(0, from) + text + el.value.slice(el.selectionEnd ?? from);
      if (!spill.overflows(raw, from + text.length)) return;
      e.preventDefault();
      submit(raw, from + text.length, true);
    },
    onKeyDown: (e: React.KeyboardEvent<TitleField>) => {
      if (spill && (e.metaKey || e.ctrlKey) && isUndoZKey(e.nativeEvent)) {
        flushHeld();
        const at = spill.step(e.shiftKey);
        if (at === null) return;
        e.preventDefault();
        setCaret({ at });
      } else if (e.key === "Escape") {
        flushHeld(); // 편집을 끝내는 부모의 Esc 처리보다 먼저 넘긴다.
      } else if (isCommitEnter(e)) {
        e.preventDefault();
        flushHeld();
        onEnter?.();
      } else if (e.key === "ArrowDown" && !front) {
        e.preventDefault();
        onArrowDown?.();
      }
    },
  };

  if (front) {
    // 앞면 고치기는 읽기와 같은 크기로 줄바꿈한다 — 한 줄 입력처럼 옆으로 밀리지 않는다.
    // 제목은 한 줄 값이라 붙여 넣은 줄바꿈은 input 처럼 지운다(useTitleInput).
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
      />
    );
  }

  return (
    <input
      {...fieldProps}
      ref={frontRef as React.Ref<HTMLInputElement>}
      type="text"
      className={`moss-md w-full border-none bg-transparent text-text outline-none placeholder:text-text-faint font-bold ${styles.title}`}
    />
  );
}
