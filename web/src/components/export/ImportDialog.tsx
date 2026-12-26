"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import { useT } from "@/i18n/Provider";
import {
  ImportRejectedError,
  useExportStore,
} from "@/state/exportStore";
import { peekMossManifest } from "@/state/export/mossBundleImport";
import type { ImportReport } from "@/state/export/types";
import { useWorkspace } from "@/state/workspace";
import { CURRENT_SCHEMA_VERSION } from "@/state/export/legacyKinds";

function formatSkipped(report: ImportReport): string {
  return report.skippedLegacyKind
    .map((s) => `${s.kind}×${s.count}`)
    .join(", ");
}

/**
 * .moss 번들 가져오기 — 병합만 한다. ImportReport 요약을 보여 준다.
 * 덮어쓰기는 모든 보드를 비우고 그 삭제가 서버와 다른 기기로 퍼진다. 막을 방법이 생길 때까지 고를 수 없다.
 */
export function ImportDialog() {
  const t = useT();
  const open = useExportStore((s) => s.importDialogOpen);
  const close = useExportStore((s) => s.closeImportDialog);
  const importBundle = useExportStore((s) => s.importMossBundle);
  const importing = useExportStore((s) => s.importing);
  const loadFromStorage = useWorkspace((s) => s.loadFromStorage);

  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);

  const reset = () => {
    setFile(null);
    setError(null);
    setReport(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleClose = () => {
    reset();
    close();
  };

  const handleFileChange = async (f: File | null) => {
    setFile(f);
    setError(null);
    setReport(null);
    if (!f) return;
    const peek = await peekMossManifest(f);
    if (!peek.ok) {
      if (peek.reason === "schema_too_old") {
        setError(
          t("import.error.schemaOld", {
            bundle: String(CURRENT_SCHEMA_VERSION - 1),
            current: String(CURRENT_SCHEMA_VERSION),
          }),
        );
      } else if (peek.reason === "empty_file" || peek.reason === "not_zip") {
        setError(t("import.error.invalidFile"));
      } else if (peek.reason === "manifest_missing") {
        setError(t("import.error.noManifest"));
      } else {
        setError(t("import.error.rejected"));
      }
      setFile(null);
    }
  };

  const runImport = async () => {
    if (!file) return;
    setError(null);
    try {
      const result = await importBundle(file, "merge");
      setReport(result);
      await loadFromStorage();
    } catch (err) {
      if (err instanceof ImportRejectedError) {
        setError(t("import.error.rejected"));
      } else {
        setError(t("import.error.generic"));
      }
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && handleClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[var(--z-overlay)] bg-black/30" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[var(--z-modal)] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-bg p-5 shadow-card-lift focus:outline-none"
          aria-describedby={undefined}
        >
          <Dialog.Title className="text-base font-semibold text-text">
            {t("import.dialog.title")}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-text-muted">
            {t("import.dialog.subtitle")}
          </Dialog.Description>

          {!report ? (
            <div className="mt-4 space-y-4">
              <input
                ref={fileRef}
                type="file"
                accept=".zip,.dooda,.moss"
                className="block w-full text-sm text-text"
                onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
              />

              <p className="text-sm text-text-muted">{t("import.mergeNote")}</p>

              {error && (
                <p className="text-sm text-red-600" role="alert">
                  {error}
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-2 text-sm text-text" data-import-report>
              <p>{t("import.report.imported", { count: report.imported.notes })}</p>
              {report.skippedLegacyKind.length > 0 && (
                <p>
                  {t("import.report.skippedLegacy", {
                    count: report.skippedLegacyKind.reduce((a, s) => a + s.count, 0),
                    detail: formatSkipped(report),
                  })}
                </p>
              )}
              {report.skippedDuplicateId > 0 && (
                <p>{t("import.report.skippedDuplicate", { count: report.skippedDuplicateId })}</p>
              )}
              {report.missingAttachments > 0 && (
                <p>{t("import.report.missingAttachments", { count: report.missingAttachments })}</p>
              )}
              {report.unlinkedFrameRefs > 0 && (
                <p>{t("import.report.unlinkedFrames", { count: report.unlinkedFrameRefs })}</p>
              )}
            </div>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-text-muted hover:bg-panel"
            >
              {report ? t("import.dialog.done") : t("import.dialog.cancel")}
            </button>
            {!report && (
              <button
                type="button"
                onClick={() => void runImport()}
                disabled={!file || importing || !!error}
                className="cursor-pointer rounded-md bg-accent-lime px-3 py-1.5 text-sm font-medium disabled:opacity-50"
                data-import-submit
              >
                {importing ? t("import.dialog.importing") : t("import.dialog.submit")}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
