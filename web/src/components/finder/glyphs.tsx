"use client";

export function SharedBadge({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded bg-[#2f6f3a] px-1 text-[10px] leading-4 text-[#b7f0c0]" data-finder-shared-badge>
      {label}
    </span>
  );
}

export function FolderGlyph({ small, plus }: { small?: boolean; plus?: boolean }) {
  const w = small ? 16 : 56;
  const h = small ? 13 : 44;
  return (
    <svg width={w} height={h} viewBox="0 0 56 44" aria-hidden="true">
      <path d="M2 6a4 4 0 0 1 4-4h14l5 5h25a4 4 0 0 1 4 4v3H2z" fill="#4a9ff0" />
      <rect x="2" y="11" width="52" height="31" rx="4" fill="#6bb6ff" />
      {plus && <path d="M28 18v18M19 27h18" stroke="#fff" strokeWidth="5" strokeLinecap="round" />}
    </svg>
  );
}

export function CanvasGlyph({ small, system, plus }: { small?: boolean; system?: boolean; plus?: boolean }) {
  const s = small ? 15 : 50;
  return (
    <svg width={s} height={s} viewBox="0 0 50 50" aria-hidden="true">
      <rect x="3" y="3" width="44" height="44" rx="6" fill={system ? "#f2f2f2" : "#c9955b"} />
      {!system && (
        <g fill="#a9773f">
          {[12, 22, 32, 40].flatMap((y) => [12, 22, 32, 40].map((x) => <circle key={`${x}-${y}`} cx={x - 2} cy={y - 2} r="1.6" />))}
        </g>
      )}
      {plus && <path d="M25 14v22M14 25h22" stroke={system ? "#333" : "#fff"} strokeWidth="5" strokeLinecap="round" />}
    </svg>
  );
}
