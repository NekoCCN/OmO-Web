import { button, el } from "./dom.ts";
import { genuiSvg as svg } from "./genui-data.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";
import { tr } from "./locale.ts";

type Studio = Extract<GenuiV2Block, { type: "cover" | "palette" | "specimen" | "poster" | "gallery" | "verse" }>;
type Gallery = Extract<Studio, { type: "gallery" }>;

function illustration(motif: Gallery["items"][number]["motif"] | "cover"): SVGSVGElement {
  const art = svg("svg", { class: "genui-studio-art", "aria-hidden": "true", fill: "none",
    viewBox: motif === "cover" ? "120 0 240 180" : "0 0 480 180" });
  const lines = svg("g", { stroke: "currentColor", "stroke-width": 2 });
  const sun = (cx: number, cy: number, r: number) => svg("circle", { cx, cy, r, class: "genui-studio-sun" });
  art.append(lines);
  switch (motif) {
    case "cover":
      art.prepend(sun(268, 76, 64));
      art.append(svg("path", { d: "M120 138 204 54 330 180H120Z", fill: "currentColor" }));
      for (let i = 0; i < 12; i++) art.append(svg("path", { d: `M${142 + i * 12} 180l126 -126`,
        stroke: "var(--studio-paper)", "stroke-width": 4 }));
      break;
    case "orbit":
      for (let i = -3; i <= 3; i++) lines.append(svg("ellipse", { cx: 240, cy: 90, rx: 158, ry: 36,
        transform: `rotate(${i * 9} 240 90)` }));
      art.append(sun(240, 90, 38), svg("circle", { cx: 398, cy: 90, r: 9, fill: "currentColor" }));
      break;
    case "wave":
      art.prepend(sun(308, 72, 52));
      for (let i = 0; i < 15; i++) lines.append(svg("path", {
        d: `M0 ${60 + i * 8}q60 -56 120 0t120 0 120 0 120 0`,
      }));
      break;
    case "grid":
      art.prepend(sun(240, 76, 58));
      for (let i = -10; i <= 10; i++) lines.append(svg("path", { d: `M${240 + i * 12} 76l${i * 36} 104` }));
      for (const y of [76, 82, 90, 102, 118, 140, 170]) lines.append(svg("path", { d: `M0 ${y}h480` }));
      break;
    case "peak":
      art.prepend(sun(172, 70, 48));
      for (let i = 0; i < 14; i++) lines.append(svg("path", {
        d: `M0 ${156 + i * 9}l112 -96 68 60 110 -102 190 148`,
      }));
      break;
  }
  return art;
}

function gallery(block: Gallery, path: string, state: GenuiState): HTMLElement {
  const frame = el("figure", "genui-studio-gallery stack stack--tight");
  const stage = el("div");
  const controls = el("div", "row");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", tr("选择插图", "Choose illustration"));
  const caption = el("figcaption", "plain");
  caption.setAttribute("role", "status");
  const picks = block.items.map(({ label }, i) => {
    const pick = button("", () => {
      state.edit(path, i);
      select(i);
    }, "genui-choice");
    const mark = el("span", "genui-choice-mark");
    mark.setAttribute("aria-hidden", "true");
    pick.append(el("span", "plain", label), mark);
    return pick;
  });
  controls.append(...picks);
  frame.append(stage, controls, caption);
  function select(index: number): void {
    const item = block.items[index];
    picks.forEach((pick, i) => pick.setAttribute("aria-pressed", String(i === index)));
    caption.textContent = `${index + 1} / ${picks.length} · ${item.label} — ${item.detail}`;
    stage.replaceChildren(illustration(item.motif));
  }
  const stored = state.local(path);
  select(typeof stored === "number" ? stored : 0);
  return frame;
}

export function genuiStudio(block: Studio, path: string, state: GenuiState): HTMLElement {
  const root = el("section", "genui-studio stack stack--tight");
  root.dataset.atlas = block.type;
  const heading = el("h4", "plain", block.title);
  root.append(heading);
  switch (block.type) {
    case "cover": {
      root.dataset.theme = block.theme;
      const copy = el("div", "stack stack--tight");
      copy.append(el("p", "plain small", block.eyebrow), heading, el("p", "plain", block.subtitle));
      root.append(copy, illustration("cover"));
      break;
    }
    case "palette": {
      const list = el("ul", "genui-studio-colors");
      for (const { label, hex } of block.colors) {
        const entry = el("li", "stack stack--tight");
        const swatch = svg("svg", { "aria-hidden": "true" });
        swatch.append(svg("rect", { width: "100%", height: "100%", fill: hex }));
        entry.append(swatch, el("span", "plain", label), el("code", "small muted", hex));
        list.append(entry);
      }
      root.append(list);
      break;
    }
    case "specimen":
      root.dataset.face = block.face;
      root.append(el("p", "plain genui-studio-sample", block.sample), el("p", "plain muted small", block.caption));
      break;
    case "poster": {
      const display = el("p", "plain genui-studio-display");
      display.append(el("strong", "numerical", block.value), " ", el("span", "", block.unit));
      root.append(display, el("p", "plain", block.caption));
      break;
    }
    case "gallery": root.append(gallery(block, path, state)); break;
    case "verse":
      root.append(el("p", "plain genui-studio-lines", block.lines.join("\n")), el("p", "plain muted small", block.credit));
      break;
  }
  return root;
}
