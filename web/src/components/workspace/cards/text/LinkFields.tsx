"use client";

import { useEffect, useRef, useState } from "react";
import type { FocusEvent } from "react";
import { useT } from "@/i18n/Provider";
import { isImeEnter, useImeSafeBlur } from "../../ime";

/**
 * 링크 메모의 주소·제목 칸 — 빈 링크 카드(LinkInputFace)와 링크 앞면 고치기(LinkFace)가 같이 쓴다.
 * Enter나 저장 단추로 `onSave`를 부른다. 저장이 false면(허용 밖 주소) 안내만 띄우고 칸은 남는다.
 * 포커스가 칸 밖으로 나가거나 Esc면 저장 없이 `onLeave`.
 */
export function LinkFields({
  initialUrl = "",
  initialTitle = "",
  autoFocus,
  onSave,
  onLeave,
}: {
  initialUrl?: string;
  initialTitle?: string;
  autoFocus: boolean;
  onSave: (url: string, title: string) => boolean;
  onLeave: () => void;
}) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(initialUrl);
  const [title, setTitle] = useState(initialTitle);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!autoFocus) return;
    urlRef.current?.focus();
    urlRef.current?.select();
  }, [autoFocus]);

  // 한글 조합 중 blur면 조합이 끝난 뒤 판단한다. 주소 칸 ↔ 제목 칸 이동은 나가는 것이 아니다.
  const onBlur = useImeSafeBlur<HTMLInputElement>((e: FocusEvent<HTMLInputElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && formRef.current?.contains(next)) return;
    onLeave();
  });

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeEnter(e)) e.preventDefault();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    }
  };

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <>
      <form
        ref={formRef}
        noValidate
        data-link-input
        className="link-fields"
        onMouseDown={stop}
        onPointerDown={stop}
        onClick={stop}
        onDoubleClick={stop}
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() === "") return;
          if (!onSave(url, title)) setInvalid(true);
        }}
      >
        <input
          ref={urlRef}
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          value={url}
          placeholder={t("workspace.tool.linkPlaceholder")}
          aria-label={t("workspace.tool.link")}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            setUrl(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        />
        <input
          type="text"
          className="title"
          value={title}
          placeholder={t("workspace.tool.linkTitlePlaceholder")}
          aria-label={t("workspace.tool.linkTitle")}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        />
        {/* 누르는 동안 칸의 포커스를 잃지 않게 — Safari는 단추에 포커스를 주지 않아 blur가 먼저 닫는다. */}
        <button type="submit" onMouseDown={(e) => e.preventDefault()}>
          {t("workspace.tool.linkSave")}
        </button>
      </form>
      {invalid && <small role="alert">{t("workspace.tool.linkInvalid")}</small>}
    </>
  );
}
