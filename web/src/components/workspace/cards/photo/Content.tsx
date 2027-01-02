"use client";

import { useEffect, useRef, useState } from "react";
import {
  PHOTO_CAPTION_MAX,
  photoSize,
  runAsUserAction,
  useWorkspace,
} from "@/state/workspace";
import { IMAGE_ACCEPT, IMAGE_FORMAT_LABELS, MAX_IMAGE_BYTES } from "@/state/attachmentLimits";
import { storePhoto } from "../../canvasCapture";
import { BoardPhoto } from "./BoardPhoto";
import { usePhotoUrl } from "./usePhotoUrl";
import { useT } from "@/i18n/Provider";
import { useAutoFocusOnEdit } from "../_shared/useAutoFocusOnEdit";
import type { CardContentProps } from "../_shared/types";
import { isCommitEnter, useImeSafeBlur } from "../../ime";

/* ─────────────────────────────────────────────────────────────
 * FEAT-photo-card — 메모 종이 없이 사진 자체가 카드.
 *
 * attachmentRef의 blob을 resolveAttachment로 받아 그린다(ready/pending/missing).
 * 캡션(content 평문)이 있으면 사진 아래에 흰 여백 한 줄을 그린다 — 카드 상자
 * 밖으로 흘러넘친다(카드 높이·비율에 영향 없음). 캡션 입력칸은 editingId가 이
 * 카드일 때 사진 아래에 뜨고, Enter·바깥 클릭 저장 / Esc 원복.
 * ───────────────────────────────────────────────────────────── */

/** 캡션 정규화 — 줄바꿈 제거, trim, 200자 절단(spec 경계 조건). */
export function normalizeCaption(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim().slice(0, PHOTO_CAPTION_MAX);
}

export function PhotoCardContent({
  card,
  editing,
  onChange,
  onCommitEdit,
}: CardContentProps) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);

  const res = usePhotoUrl(card.attachmentRef);

  useAutoFocusOnEdit(inputRef, editing);

  const fitPhoto = useWorkspace((s) => s.fitPhoto);
  const [natural, setNatural] = useState<{ url: string; w: number; h: number } | null>(null);
  useEffect(() => {
    if (natural && natural.url === res.url) fitPhoto(card.id, natural.w, natural.h);
  }, [natural, res.url, fitPhoto, card.id, card.width, card.height]);

  const caption = card.content;

  const commit = (value: string) => {
    const next = normalizeCaption(value);
    if (next !== card.content) onChange(next);
    onCommitEdit();
  };
  // 한글 조합 중 blur면 확정된 글자로 캡션을 저장한다(T11).
  const onCaptionBlur = useImeSafeBlur<HTMLInputElement>((e) => commit(e.currentTarget.value));

  if (!card.attachmentRef) return <EmptyPhoto cardId={card.id} width={card.width} />;

  return (
    <div className="relative h-full w-full" data-photo-root>
      <div className="h-full w-full overflow-hidden rounded-[6px] bg-panel" data-photo-image>
        {res.state === "ready" && res.url ? (
          <BoardPhoto
            key={res.url}
            url={res.url}
            storedRef={res.storedRef}
            width={card.width}
            height={card.height ?? card.width}
            alt={caption || t("cards.photo.lightboxLabel")}
            onNatural={(w, h) => setNatural({ url: res.url!, w, h })}
          />
        ) : (
          <div
            data-photo-placeholder={res.state}
            className="flex h-full w-full items-center justify-center px-2 text-center text-xs text-text-soft"
          >
            {res.state === "pending" ? t("cards.photo.pending") : null}
            {res.state === "failed" ? t("cards.photo.failed") : null}
            {res.state === "missing" ? t("cards.photo.missing") : null}
          </div>
        )}
      </div>

      {(caption || editing) && (
        <div
          data-photo-caption
          className="absolute left-0 right-0 top-full z-10 rounded-b-[4px] bg-white shadow-card"
        >
          {editing ? (
            <input
              ref={inputRef}
              data-photo-caption-input
              defaultValue={caption}
              maxLength={PHOTO_CAPTION_MAX}
              placeholder={t("cards.photo.caption.placeholder")}
              aria-label={t("cards.photo.caption.edit")}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (isCommitEnter(e)) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
                if (e.key === "Escape") {
                  e.currentTarget.value = caption;
                  e.currentTarget.blur();
                }
              }}
              onBlur={onCaptionBlur}
              className="block w-full truncate border-none bg-transparent px-1.5 py-1 text-center text-xs text-text outline-none"
            />
          ) : (
            <div
              data-photo-caption-text
              className="truncate px-1.5 py-1 text-center text-xs text-text"
              title={caption}
            >
              {caption}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


/**
 * 빈 사진 카드 (spec/card-faces.md) — 도크 사진 버튼이 만든다. 가운데 사진 그림을 누르면 파일 창이 뜨고,
 * 고른 사진을 이 카드에 붙인 뒤 높이를 사진 비율로 맞춘다. 취소면 빈 카드로 남는다.
 * 버튼 밖 자리는 카드 선택·드래그다.
 */
function EmptyPhoto({ cardId, width }: { cardId: string; width: number }) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const picking = useRef(false);
  const setAttachment = useWorkspace((s) => s.setAttachment);
  const resizeCard = useWorkspace((s) => s.resizeCard);

  const onPicked = async (file: File | undefined) => {
    if (!file || picking.current) return;
    picking.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const photo = await storePhoto(file);
      if (!photo) { setFailed(true); return; } // 형식·크기 거부는 storePhoto가 토스트로 알린다.
      // cmd-z-undo 웨이브 3: 사진 고르기 한 번 — 첨부와 비율 맞추기가 기록 1단계.
      runAsUserAction(() => {
        setAttachment(cardId, photo.ref, { mediaType: photo.mediaType });
        if (photo.naturalW && photo.naturalH) {
          resizeCard(cardId, photoSize(width, photo.naturalW / photo.naturalH));
        }
      });
    } catch { setFailed(true); }
    finally { picking.current = false; setSaving(false); }
  };

  return (
    <div
      className="relative flex h-full w-full flex-col items-center justify-center gap-2 rounded-[6px] border border-dashed border-border bg-panel p-3 text-center"
      data-photo-root
      data-photo-empty
    >
      <button
        type="button"
        aria-label={t("cards.photo.pick")}
        title={t("reviewGuidance.attachment.image", { formats: IMAGE_FORMAT_LABELS, mb: MAX_IMAGE_BYTES / (1024 * 1024) })}
        disabled={saving}
        data-photo-pick
        onClick={() => fileRef.current?.click()}
        className="flex h-16 w-16 cursor-pointer items-center justify-center rounded-2xl text-text-faint transition-colors hover:bg-black/5 hover:text-text-soft disabled:cursor-default disabled:opacity-50"
      >
        <PhotoGlyph />
      </button>
      {saving && <p role="status" className="text-xs text-text-soft">{t("reviewGuidance.attachment.saving")}</p>}
      {failed && <p role="alert" className="text-xs text-text-soft">{t("reviewGuidance.attachment.failed")}</p>}
      <input
        ref={fileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // 같은 파일을 다시 골라도 change가 오게.
          void onPicked(file);
        }}
      />
    </div>
  );
}

/** 빈 사진 카드 가운데의 사진 그림. 독 드래그 미리보기도 같은 그림을 쓴다. */
export function PhotoGlyph({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="9" cy="9.5" r="1.6" fill="currentColor" />
      <path d="M4 17.5l4.6-4.6a1.2 1.2 0 0 1 1.7 0L14 16.6l2.1-2.1a1.2 1.2 0 0 1 1.7 0L20.5 17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
