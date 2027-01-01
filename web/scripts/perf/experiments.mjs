/**
 * 실험 스위치. css 는 화면에 스타일만 덧씌운다(보통 빌드에서도 된다). flag 는 experiments.patch 를 얹어 빌드한
 * 앱에서만 먹는다(README.md). 여러 개를 함께 켤 때는 + 로 잇는다.
 */
export const EXPERIMENTS = {
  "tint-off": { css: "[data-memo-tint]{display:none!important}" },
  "tint-nomask": { css: "[data-memo-tint]{mask:none!important;-webkit-mask:none!important}" },
  "tint-noblend": { css: "[data-memo-tint]{mix-blend-mode:normal!important}" },
  "tint-plain": { css: "[data-memo-tint]{mask:none!important;-webkit-mask:none!important;mix-blend-mode:normal!important}" },
  "no-isolate": { css: "[data-card-id] *{isolation:auto!important}" },
  "no-shadowfilter": { css: "[data-sticker]{filter:none!important}" },
  "no-glass": { css: "*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}" },
  "no-worldlayer": { css: "[data-canvas-world]{will-change:auto!important}" },
  "wc-transform": { css: "[data-canvas-world]{will-change:transform!important}" },
  "wc-opacity": { css: "[data-canvas-world]{will-change:opacity!important}" },
  "svg-layers": { css: "[data-connector-layer],[data-wall-stroke-layer]{will-change:transform}" },
  "conn-layer": { css: "[data-connector-layer]{will-change:transform}" },
  "wall-layer": { css: "[data-wall-stroke-layer]{will-change:transform}" },
  "no-cardlayer": { css: "[data-card-id]{will-change:auto!important}" },
  "no-docklayer": { css: "[data-canvas-control] *{will-change:auto!important}" },
  "no-strokes": { css: "[data-sticky-strokes],[data-wall-stroke-layer]{display:none!important}" },
  "no-connectors": { css: "[data-connector-layer]{display:none!important}" },
  "no-photo": { css: "[data-photo-root] img,[data-memo-thumb]{display:none!important}" },
  "no-container": { css: "[data-memo-front-title]{container-type:normal!important}" },
  "no-rotate": { css: "[data-card-id]{transform:none!important}" },
  "no-transition": { css: "[data-card-id]{transition:none!important}" },
  "split-viewport": { flag: "split-viewport" },
  "raf-input": { flag: "raf-input" },
  "no-hitkey": { flag: "no-hitkey" },
  "no-droptargets": { flag: "no-droptargets" },
  "no-selectors": { flag: "no-selectors" },
  "no-publish": { flag: "no-publish" },
  "no-persist": { flag: "no-persist" },
  "no-docwrite": { flag: "no-docwrite" },
  "no-savefeedback": { flag: "no-savefeedback" },
  "overscan-0": { flag: "overscan-0" },
  "overscan-1000": { flag: "overscan-1000" },
  "no-cull": { flag: "no-cull" },
  "freeze-zoominv": { flag: "freeze-zoominv" },
};

export function resolveVariant(name) {
  const flags = [];
  let css = "";
  for (const part of name === "base" || !name ? [] : name.split("+")) {
    const e = EXPERIMENTS[part];
    if (!e) throw new Error(`모르는 실험: ${part}`);
    if (e.css) css += e.css;
    if (e.flag) flags.push(e.flag);
  }
  return { flags: flags.join(","), css };
}
