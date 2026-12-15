// spec 230 — moss 전용 스티커 SVG 12장을 다시 그린다: node scripts/stickers/gen-moss.mjs public/stickers/moss
import fs from "node:fs";
import path from "node:path";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });

const INK_DARK = "#2b2622";

// ── 표시 도장: 종이 딱지 위에 고무 도장 잉크. 잉크는 노이즈 마스크로 고르지 않게 빠진다.
function stamp({ seed, ink, glyph, tilt }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs>
<filter id="i" filterUnits="userSpaceOnUse" x="0" y="0" width="128" height="128" color-interpolation-filters="sRGB">
<feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="${seed}"/>
<feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -6 4.6" result="a"/>
<feTurbulence type="fractalNoise" baseFrequency="0.07" numOctaves="2" seed="${seed + 5}"/>
<feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -5 3.9" result="b"/>
<feComposite in="a" in2="b" operator="in" result="m"/>
<feComposite in="SourceGraphic" in2="m" operator="in"/>
</filter>
<filter id="r" filterUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="${seed}"/><feDisplacementMap in="SourceGraphic" scale="3"/></filter>
</defs>
<g filter="url(#r)">
<circle cx="64" cy="64" r="57" fill="#fff"/>
<circle cx="64" cy="64" r="52" fill="#fbf7ee" stroke="#e7dfcd" stroke-width="1.5"/>
</g>
<g filter="url(#i)" fill="none" stroke="${ink}" stroke-linecap="round" stroke-linejoin="round" transform="rotate(${tilt} 64 64)">
<circle cx="64" cy="64" r="44" stroke-width="5"/>
<circle cx="64" cy="64" r="37" stroke-width="2"/>
${glyph}
</g>
</svg>
`;
}

const star = (() => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 11 : 25;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(64 + r * Math.cos(a)).toFixed(1)},${(65 + r * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(" ")}" fill="currentColor" stroke-width="4"/>`;
})();

const stamps = {
  "star-stamp": { seed: 3, ink: "#c7362b", tilt: -6, glyph: star.replace("currentColor", "#c7362b") },
  "question-stamp": {
    seed: 11, ink: "#2c56a8", tilt: 5,
    glyph: `<path d="M51 52q0-15 13-15t13 13q0 8-9 12q-4 2-4 8v3" stroke-width="9"/><circle cx="64" cy="87" r="5.5" fill="#2c56a8" stroke="none"/>`,
  },
  "exclaim-stamp": {
    seed: 23, ink: "#d4601f", tilt: -3,
    glyph: `<path d="M64 38v32" stroke-width="10"/><circle cx="64" cy="87" r="6" fill="#d4601f" stroke="none"/>`,
  },
  "check-stamp": {
    seed: 31, ink: "#2c8048", tilt: 7,
    glyph: `<path d="M43 65l14 14 28-33" stroke-width="10"/>`,
  },
};

// ── 작은 그림: 흰 칼선(다이컷) 테두리 + 굵은 손그림 선. 선은 노이즈로 살짝 흔들린다.
function drawing({ seed, shapes, extra = "" }) {
  // shapes: [{d, fill}] — 흰 테두리는 같은 길을 두껍게 한 번 더 그린다.
  const paths = shapes.map((s) => (s.d.startsWith("<") ? s.d : `<path d="${s.d}"/>`));
  const outline = paths.join("");
  const colored = shapes
    .map((s, i) => {
      const fill = s.fill ?? "none";
      return s.d.startsWith("<")
        ? s.d.replace(/^<(\w+)/, `<$1 fill="${fill}"`)
        : `<path d="${s.d}" fill="${fill}"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs><filter id="w"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="${seed}"/><feDisplacementMap in="SourceGraphic" scale="3.5"/></filter></defs>
<g filter="url(#w)" stroke-linecap="round" stroke-linejoin="round">
<g fill="#fff" stroke="#fff" stroke-width="15">${outline}</g>
<g stroke="${INK_DARK}" stroke-width="5">${colored}</g>
${extra}
</g>
</svg>
`;
}

const drawings = {
  heart: {
    seed: 2,
    shapes: [{ d: "M64 104C32 84 18 66 18 47C18 31 30 21 43 21C53 21 60 27 64 35C68 27 75 21 85 21C98 21 110 31 110 47C110 66 96 84 64 104Z", fill: "#ef5a6c" }],
    extra: `<path d="M34 44q2-10 12-12" fill="none" stroke="#fff" stroke-width="5" opacity=".85"/>`,
  },
  sparkle: {
    seed: 4,
    shapes: [
      { d: "M56 20Q60 54 94 60Q60 66 56 104Q52 66 18 60Q52 54 56 20Z", fill: "#ffd23f" },
      { d: "M96 16Q98 30 110 32Q98 34 96 48Q94 34 82 32Q94 30 96 16Z", fill: "#ffe98a" },
    ],
  },
  "thumbs-up": {
    seed: 6,
    shapes: [
      { d: "M44 60L54 56L61 31Q63 21 71 23Q79 26 77 37L74 53H97Q108 53 106 65L100 96Q98 105 88 105H44Z", fill: "#ffcd8a" },
      { d: "M20 58H44V108H20Z", fill: "#5fa0de" },
    ],
    extra: `<path d="M90 66h14M88 78h14M86 90h13" fill="none" stroke="${INK_DARK}" stroke-width="4"/>`,
  },
  cloud: {
    seed: 8,
    shapes: [{ d: "M36 94Q16 94 16 77Q16 60 35 60Q37 39 57 37Q73 36 81 50Q91 42 102 50Q113 58 109 70Q119 75 115 86Q111 94 100 94Z", fill: "#e8f2ff" }],
    extra: `<path d="M38 78q4 4 8 0M72 78q4 4 8 0" fill="none" stroke="${INK_DARK}" stroke-width="4"/><circle cx="59" cy="84" r="3" fill="#f59aa8"/>`,
  },
  sprout: {
    seed: 10,
    shapes: [
      { d: "M18 104Q24 84 44 86Q54 74 68 80Q80 72 92 84Q108 84 110 104Z", fill: "#5d9a48" },
      { d: "M64 82Q64 66 62 56", fill: "none" },
      { d: "M62 60Q40 62 32 40Q56 34 62 60Z", fill: "#8fcf5c" },
      { d: "M63 56Q68 28 98 26Q96 54 63 56Z", fill: "#a8dc6a" },
    ],
    extra: `<g fill="#3f7a33"><circle cx="38" cy="96" r="3"/><circle cx="56" cy="92" r="3"/><circle cx="80" cy="94" r="3"/><circle cx="96" cy="98" r="3"/></g>`,
  },
  coffee: {
    seed: 12,
    shapes: [
      { d: "M84 62Q104 60 102 77Q100 92 82 88", fill: "none" },
      { d: "M26 56H86V80Q86 106 56 106Q26 106 26 80Z", fill: "#cf7450" },
      { d: "M44 46q-7-8 0-16t0-16M62 46q-7-8 0-16t0-16", fill: "none" },
    ],
    extra: `<path d="M26 56H86" fill="none" stroke="#7a4228" stroke-width="5"/><path d="M40 70v14" fill="none" stroke="#fff" stroke-width="5" opacity=".7"/>`,
  },
  bulb: {
    seed: 14,
    shapes: [
      { d: "M64 18Q94 18 95 47Q95 62 82 73Q78 78 78 84H50Q50 78 46 73Q33 62 33 47Q34 18 64 18Z", fill: "#ffe066" },
      { d: "M50 84H78V96H50Z", fill: "#bdbdbd" },
      { d: "M55 96H73L70 106H58Z", fill: "#8f8f8f" },
      { d: "M14 26l9 8M114 26l-9 8M10 52h11M107 52h11", fill: "none" },
    ],
    extra: `<path d="M55 64l4-9 5 9 5-9 4 9" fill="none" stroke="#c98a00" stroke-width="4"/><path d="M47 42q3-12 13-14" fill="none" stroke="#fff" stroke-width="5" opacity=".85"/>`,
  },
  speech: {
    seed: 16,
    shapes: [{ d: "M20 32Q20 19 33 19H95Q108 19 108 32V70Q108 83 95 83H58L36 104L40 83H33Q20 83 20 70Z", fill: "#ffffff" }],
    extra: `<g fill="${INK_DARK}"><circle cx="44" cy="51" r="6"/><circle cx="64" cy="51" r="6"/><circle cx="84" cy="51" r="6"/></g>`,
  },
};

const sizes = [];
for (const [name, s] of Object.entries(stamps)) {
  const svg = stamp(s);
  fs.writeFileSync(path.join(out, `${name}.svg`), svg);
  sizes.push([name, svg.length]);
}
for (const [name, s] of Object.entries(drawings)) {
  const svg = drawing(s);
  fs.writeFileSync(path.join(out, `${name}.svg`), svg);
  sizes.push([name, svg.length]);
}
for (const [n, b] of sizes) console.log(n.padEnd(16), b);
