import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/Provider";
import { useExportStore } from "@/state/exportStore";
import { useWorkspace } from "@/state/workspace";
import { ImportDialog } from "../ImportDialog";

vi.mock("@/state/export/mossBundleImport", async (original) => ({
  ...(await original<typeof import("@/state/export/mossBundleImport")>()),
  peekMossManifest: vi.fn(async () => ({ ok: true })),
}));

const initial = useExportStore.getState();
afterEach(() => {
  cleanup();
  useExportStore.setState(initial, true);
});

describe("ImportDialog", () => {
  it("덮어쓰기를 고를 수 없고, 가져오기는 병합으로만 부른다", async () => {
    const importMossBundle = vi.fn(async () => ({
      imported: { notes: 1, frames: 0, boards: 1, connections: 0 },
      skippedLegacyKind: [],
      removedBoardCards: 0,
      skippedDuplicateId: 0,
      missingAttachments: 0,
      unlinkedFrameRefs: 0,
    }));
    useExportStore.setState({ importDialogOpen: true, importMossBundle });
    useWorkspace.setState({ loadFromStorage: vi.fn(async () => {}) });
    render(
      <I18nProvider locale="ko">
        <ImportDialog />
      </I18nProvider>,
    );

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/덮어쓰기/)).toBeNull();
    const file = new File(["x"], "a.dooda.zip");
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    fireEvent.click(document.querySelector("[data-import-submit]")!);
    await waitFor(() => expect(importMossBundle).toHaveBeenCalledWith(file, "merge"));
  });
});
