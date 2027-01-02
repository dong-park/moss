// 지금 방식 흉내. 실제 앱 코드가 아니다. Canvas.tsx / DraggableCard.tsx / text/Content.tsx 의 DOM 모양과
// 화면 밖 카드 떼기(useVirtualizedCards: 화면 200px 여유, 높이 최소 800)를 손으로 옮겼다.
import { FONT, TEXT_COLOR, type Board, type Cam, type Item, type Scene } from "./scene";

const NS = "http://www.w3.org/2000/svg";
export function domBoard(stage: HTMLElement, scene: Scene, urls: { papers: string[]; photos: string[]; cal: string }): Board {
  const world = document.createElement("div");
  world.style.cssText = "position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform,opacity";
  const els = new Map<number, HTMLElement>();
  const z = new Map<number, number>();
  const pic = (src: string, css: string) => { const i = document.createElement("img"); i.src = src; i.alt = ""; i.draggable = false; i.style.cssText = css + ";pointer-events:none"; return i; };
  const cal = document.createElement("div");
  cal.style.cssText = `position:absolute;left:${scene.cal.x}px;top:${scene.cal.y}px;width:${scene.cal.w}px;height:${scene.cal.h}px;border-radius:10px;overflow:hidden`;
  cal.append(pic(urls.cal, "width:100%;height:100%;object-fit:fill"));
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", "1"); svg.setAttribute("height", "1");
  svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;z-index:1;pointer-events:none";
  for (const s of scene.strokes) {
    const p = document.createElementNS(NS, "polyline");
    p.setAttribute("points", s.pts.map((v, i) => v.toFixed(1) + (i % 2 ? " " : ",")).join(""));
    for (const [k, v] of Object.entries({ fill: "none", stroke: s.color, "stroke-width": String(s.width), "stroke-linecap": "round", "stroke-linejoin": "round" })) p.setAttribute(k, v);
    svg.append(p);
  }
  world.append(cal, svg);
  stage.append(world);

  function make(it: Item) {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;left:${it.x}px;top:${it.y}px;width:${it.w}px;height:${it.h}px;border-radius:8px;display:flex;flex-direction:column;overflow:${it.kind === "photo" ? "visible" : "hidden"};z-index:${z.get(it.id) ?? 10};transform:rotate(${it.rot}rad);transition:transform 170ms cubic-bezier(.22,.9,.3,1.25)`;
    if (it.kind === "photo") { el.append(pic(urls.photos[it.photo], "width:100%;height:100%;object-fit:cover;border-radius:4px")); return el; }
    const inner = document.createElement("div");
    inner.style.cssText = "position:relative;height:100%;overflow:hidden;border-radius:6px;isolation:isolate";
    const paper = pic(urls.papers[it.paper], "position:absolute;inset:0;width:100%;height:100%;max-width:none;z-index:-1;border-radius:6px");
    paper.decoding = "sync";
    const box = document.createElement("div");
    box.style.cssText = `position:absolute;inset:0;display:flex;align-items:flex-start;container-type:inline-size;padding:${it.pad}px`;
    const t = document.createElement("div");
    t.style.cssText = `width:100%;font-family:${FONT};font-size:${it.px}px;line-height:1.15;color:${TEXT_COLOR};word-break:keep-all;overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4`;
    t.textContent = it.title;
    box.append(t); inner.append(paper, box); el.append(inner);
    return el;
  }

  return {
    render(cam: Cam) {
      const o = 200 / cam.s, l = -cam.x / cam.s - o, t = -cam.y / cam.s - o, r = (stage.clientWidth - cam.x) / cam.s + o, b = (stage.clientHeight - cam.y) / cam.s + o;
      for (const it of scene.items) {
        const show = it.x < r && it.x + it.w > l && it.y < b && it.y + Math.max(it.h, 800) > t, el = els.get(it.id);
        if (show && !el) { const e = make(it); els.set(it.id, e); world.append(e); }
        else if (!show && el) { el.remove(); els.delete(it.id); }
      }
      world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.s})`;
    },
    pending: () => false,
    moveItem(it, lifted) {
      z.set(it.id, lifted ? 40 : 11);
      const el = els.get(it.id); if (!el) return;
      el.style.left = it.x + "px"; el.style.top = it.y + "px"; el.style.zIndex = String(z.get(it.id));
      el.style.transform = `rotate(${it.rot}rad) scale(${lifted ? 1.04 : 1})`; el.style.willChange = lifted ? "transform" : "";
    },
    textureMB: () => null,
    async ready() { await Promise.all([...world.querySelectorAll("img")].map((i) => i.decode().catch(() => {}))); },
    destroy() { world.remove(); els.clear(); },
  };
}
