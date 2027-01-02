/** 큰 배경을 줄이는 동안 화면이 멈추지 않게 워커에서 돈다. */
import { shrinkBackground } from "./shrink";

const scope = self as unknown as { onmessage: (e: MessageEvent<Blob>) => void; postMessage(reply: unknown): void };

scope.onmessage = (e) => {
  shrinkBackground(e.data).then(
    (result) => scope.postMessage({ result }),
    (err) => scope.postMessage({ error: String(err) }),
  );
};
