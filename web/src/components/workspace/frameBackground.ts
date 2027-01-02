import { t } from "@/i18n";
import { isAllowedImage } from "@/state/attachmentLimits";
import { useToasts } from "@/state/notifications";
import { useWorkspace } from "@/state/workspace";
import { storePhoto } from "./canvasCapture";

/** 판마다 지금 넣고 있는 배경. */
const pending = new Map<string, AbortController>();

/**
 * 고른 파일을 판 배경으로 넣는다. 큰 그림은 줄여서 저장한다.
 * 줄이는 사이 판이나 배경이 바뀌거나 다른 파일을 또 고르면 이 파일은 버린다.
 */
export async function putFrameBackground(frameId: string, file: File): Promise<void> {
  const job = new AbortController();
  // 거절될 파일은 먼저 고른 것을 밀어내지 않는다.
  if (isAllowedImage(file)) {
    pending.get(frameId)?.abort();
    pending.set(frameId, job);
  }
  const frame = () => useWorkspace.getState().cards.find((c) => c.id === frameId);
  const before = frame()?.attachmentRef;
  const stopWatching = useWorkspace.subscribe(() => {
    const now = frame();
    if (!now || now.attachmentRef !== before) job.abort();
  });
  try {
    const photo = await storePhoto(file, { asBackground: job.signal }); // 형식·크기 거부는 토스트만 뜨고 null.
    if (!photo || job.signal.aborted) return;
    useWorkspace.getState().setFrameBackground(frameId, {
      ref: photo.ref,
      mediaType: photo.mediaType,
      w: photo.naturalW,
      h: photo.naturalH,
    });
    if (photo.shrunk) useToasts.getState().push({ tone: "calm", title: t("workspace.frameBg.shrunk") });
  } finally {
    stopWatching();
    if (pending.get(frameId) === job) pending.delete(frameId);
  }
}
