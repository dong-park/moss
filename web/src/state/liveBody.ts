/**
 * 열린 본문 편집기에 바깥에서 바꾼 본문을 넣는 길.
 *
 * 편집 중인 편집기는 커서를 지키려고 스토어 본문을 다시 읽지 않는다(MarkdownEditor). 그래서 스토어만
 * 바꾸면 편집기의 다음 저장이 옛 본문으로 덮는다. 편집기가 마운트될 때 카드 id 로 등록한다.
 */
type Apply = (markdown: string) => void;

const bodies = new Map<string, Apply>();

export function registerLiveBody(cardId: string, apply: Apply): () => void {
  bodies.set(cardId, apply);
  return () => {
    if (bodies.get(cardId) === apply) bodies.delete(cardId);
  };
}

export function applyToLiveBody(cardId: string, markdown: string): void {
  bodies.get(cardId)?.(markdown);
}
