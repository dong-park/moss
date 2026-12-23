"use client";

import { create } from "zustand";
import { collectExportData } from "./export/collectExportData";
import { exportMarkdownZip } from "./export/markdownExport";
import { collectAttachments } from "./export/attachments";
import { exportJsonCanvasZip } from "./export/jsonCanvasExport";
import { exportMossBundle } from "./export/mossBundleExport";
import {
  importMossBundle,
  ImportRejectedError,
} from "./export/mossBundleImport";
import type {
  ExportFormat,
  ExportOptions,
  ExportScope,
  ImportReport,
} from "./export/types";

export class ExportEmptyError extends Error {
  constructor() {
    super("empty_export");
    this.name = "ExportEmptyError";
  }
}

export interface ExportModalDefaults {
  scope?: ExportScope;
  boardId?: string;
}

interface ExportState {
  exporting: boolean;
  importing: boolean;
  progress: { phase: string; current: number; total: number } | null;
  exportModalOpen: boolean;
  importDialogOpen: boolean;
  exportDefaults: ExportModalDefaults | null;

  openExportModal: (defaults?: ExportModalDefaults) => void;
  closeExportModal: () => void;
  openImportDialog: () => void;
  closeImportDialog: () => void;
  runExport: (opts: ExportOptions) => Promise<Blob>;
  downloadBlob: (blob: Blob, filename: string) => void;
  importMossBundle: (
    file: File,
    mode: "merge" | "overwrite",
  ) => Promise<ImportReport>;
}

function exportFilename(format: ExportFormat, scope: ExportScope): string {
  const ts = new Date().toISOString().slice(0, 10);
  switch (format) {
    case "moss":
      return `dooda-backup-${ts}.dooda.zip`;
    case "markdown":
      return `dooda-markdown-${ts}.zip`;
    case "jsonCanvas":
      return `dooda-canvas-${ts}.zip`;
  }
}

export const useExportStore = create<ExportState>((set) => ({
  exporting: false,
  importing: false,
  progress: null,
  exportModalOpen: false,
  importDialogOpen: false,
  exportDefaults: null,

  openExportModal: (defaults) =>
    set({ exportModalOpen: true, exportDefaults: defaults ?? null }),
  closeExportModal: () => set({ exportModalOpen: false, exportDefaults: null }),
  openImportDialog: () => set({ importDialogOpen: true }),
  closeImportDialog: () => set({ importDialogOpen: false }),

  runExport: async (opts) => {
    set({ exporting: true, progress: null });
    try {
      const onProgress = (p: { phase: string; current: number; total: number }) => {
        set({ progress: p });
      };

      if (opts.format === "moss") {
        const result = await exportMossBundle({
          scope: opts.scope,
          boardId: opts.boardId,
          noteIds: opts.noteIds,
          onProgress,
        });
        if (!result) throw new ExportEmptyError();
        return result.blob;
      }

      const data = await collectExportData({
        scope: opts.scope,
        boardId: opts.boardId,
        noteIds: opts.noteIds,
      });
      if (data.notes.length === 0) throw new ExportEmptyError();

      onProgress({ phase: "zip", current: 0, total: 1 });

      const frameNotes = data.notes.filter((n) => n.kind === "frame");
      const { attachments } = await collectAttachments(frameNotes);

      if (opts.format === "markdown") {
        return exportMarkdownZip(data.notes, data.boards, attachments);
      }
      return exportJsonCanvasZip(data.notes, data.boards, data.connections, attachments);
    } finally {
      set({ exporting: false, progress: null });
    }
  },

  downloadBlob: (blob, filename) => {
    if (typeof document === "undefined") return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },

  importMossBundle: async (file, mode) => {
    set({ importing: true });
    try {
      return await importMossBundle(file, mode);
    } finally {
      set({ importing: false });
    }
  },
}));

export type { ImportReport };
export { exportFilename, ImportRejectedError };
