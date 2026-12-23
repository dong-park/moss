/* eslint-disable @next/next/no-img-element */

const POSES = {
  empty: { w: 528, h: 256, height: 128 },
  search: { w: 363, h: 205, height: 112 },
  wrong: { w: 396, h: 224, height: 112 },
  blocked: { w: 354, h: 208, height: 108 },
  offline: { w: 333, h: 108, height: 70 },
} as const;

/**
 * 할 일이 안 보이는 순간의 두더지 — 그림, 반말 대사 한 줄, 다음에 할 일.
 * 그림은 장식이라 화면 낭독기가 건너뛴다. 저장 실패·삭제처럼 자료가 걸린 자리에는 쓰지 않는다.
 */
export function MoleNotice({
  pose,
  line,
  body,
  bodyId,
  small = false,
}: {
  pose: keyof typeof POSES;
  line: string;
  body: string;
  bodyId?: string;
  small?: boolean;
}) {
  const { w, h, height } = POSES[pose];
  return (
    <div className="flex flex-col items-center text-center">
      <img
        src={`/mole/${pose}.png`}
        alt=""
        aria-hidden="true"
        draggable={false}
        width={w}
        height={h}
        className="mb-3 w-auto max-w-full select-none object-contain"
        style={{ height: small ? Math.round(height * 0.75) : height }}
      />
      <p className="text-[17px] font-semibold text-text">{line}</p>
      <p id={bodyId} className="mt-1 break-keep text-[13px] text-text-muted">
        {body}
      </p>
    </div>
  );
}
