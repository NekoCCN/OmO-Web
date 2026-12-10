import { el } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import { genuiSvg as svg, genuiTableFrame } from "./genui-data.ts";
import type { GenuiV2Block } from "./genui-schema.ts";

type Analytic = Extract<GenuiV2Block, { type: "donut" | "heatmap" | "histogram" | "range" | "gauge" | "score-matrix" }>;
type Grid = Extract<Analytic, { type: "heatmap" | "score-matrix" }>;
const number = new Intl.NumberFormat(uiLocale, { maximumSignificantDigits: 15 });
const percentage = new Intl.NumberFormat(uiLocale, { style: "percent", maximumFractionDigits: 1 });
const f = (value: number) => number.format(value);
const formatRange = (low: number, high: number) => `${f(low)} – ${f(high)}`;

function numericGrid(block: Grid): HTMLElement {
  const { region, head, body } = genuiTableFrame(block.title);
  region.classList.add("genui-value-grid");
  const heading = (text: string) => {
    const cell = el("th", "plain", text);
    cell.scope = "col";
    return cell;
  };
  head.append(heading(tr("项目", "Item")), ...block.columns.map(heading));
  const domain = block.rows.flatMap(row => row.values);
  const low = block.type === "score-matrix" ? 0 : Math.min(...domain);
  const high = block.type === "score-matrix" ? block.max : Math.max(...domain);
  for (const row of block.rows) {
    const label = el("th", "plain", row.label);
    label.scope = "row";
    body.insertRow().append(label, ...row.values.map(value => {
      const cell = el("td", "numerical", block.type === "score-matrix" ? `${f(value)} / ${f(high)}` : f(value));
      const intensity = high === low ? 0.5 : (value - low) / (high - low);
      cell.style.setProperty("--genui-heat", `${Math.round(8 + intensity * 24)}%`);
      return cell;
    }));
  }
  return region;
}

function donut(block: Extract<Analytic, { type: "donut" }>): HTMLElement {
  const root = el("div", "genui-donut");
  const ring = svg("svg", { class: "genui-ring", viewBox: "0 0 100 100", "aria-hidden": "true", focusable: "false" });
  const list = el("ul", "genui-chart-list");
  const total = block.items.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  ring.append(svg("circle", { class: "genui-ring-track", cx: 50, cy: 50, r: 39 }));
  for (const [index, item] of block.items.entries()) {
    const share = item.value / total;
    const palette = `genui-series-${index % 4}${index >= 4 ? " genui-chart-soft" : ""}`;
    ring.append(svg("circle", { class: palette, cx: 50, cy: 50, r: 39, pathLength: 100,
      "stroke-dasharray": `${share * 100} ${100 - share * 100}`, "stroke-dashoffset": -offset * 100 }));
    offset += share;
    const row = el("li", `genui-data-row ${palette}`);
    const key = el("span", "genui-donut-key plain", item.label);
    row.append(key, el("strong", "numerical", `${f(item.value)} · ${percentage.format(share)}`));
    list.append(row);
  }
  const totalValue = svg("text", { x: 50, y: 50, "text-anchor": "middle", "dominant-baseline": "middle" });
  totalValue.textContent = new Intl.NumberFormat(uiLocale, { notation: "compact", maximumSignificantDigits: 3 }).format(total);
  ring.append(totalValue);
  list.append(el("li", "genui-data-row genui-chart-total", `${tr("总计", "Total")}: ${f(total)}`));
  root.append(ring, list);
  return root;
}

function distribution(block: Extract<Analytic, { type: "histogram" | "range" }>): HTMLElement {
  const list = el("ul", "genui-chart-list");
  const min = block.type === "range" ? Math.min(...block.items.map(item => item.low)) : 0;
  const max = block.type === "range" ? Math.max(...block.items.map(item => item.high)) : Math.max(...block.bins.map(bin => bin.count));
  const ratio = (value: number) => (value - min) / (max - min || 1) * 100;
  const rows = block.type === "range" ? block.items.map(item => ({ name: item.label,
    text: `${f(item.value)} (${formatRange(item.low, item.high)})`, start: ratio(item.low), end: ratio(item.high), marker: ratio(item.value) })) :
    block.bins.map(bin => ({ name: formatRange(bin.from, bin.to), text: f(bin.count), start: 0, end: ratio(bin.count), marker: undefined }));
  for (const row of rows) {
    const li = el("li", "genui-data-row genui-distribution");
    li.append(el("span", "plain", row.name), el("strong", "numerical", row.text));
    const track = el("span", "genui-track");
    track.setAttribute("aria-hidden", "true");
    track.style.setProperty("--genui-start", `${row.start}%`);
    track.style.setProperty("--genui-end", `${row.end}%`);
    if (row.marker !== undefined) {
      const point = el("span", "genui-range-point");
      point.style.setProperty("--genui-point", `${row.marker}%`);
      track.append(point);
    }
    li.append(track);
    list.append(li);
  }
  return list;
}

function gauge(block: Extract<Analytic, { type: "gauge" }>): HTMLElement {
  const root = el("div", "genui-gauge stack stack--tight");
  const meter = el("meter");
  meter.min = block.min;
  meter.max = block.max;
  meter.value = block.value;
  const unit = block.unit ? ` ${block.unit}` : "";
  meter.setAttribute("aria-label", block.title);
  meter.setAttribute("aria-valuetext", `${f(block.value)}${unit} (${formatRange(block.min, block.max)})`);
  const reading = el("div", "genui-data-row numerical");
  reading.append(el("strong", "plain", `${f(block.value)}${unit}`), el("span", "plain", formatRange(block.min, block.max)));
  root.append(reading, meter);
  return root;
}

export function genuiAnalytic(block: Analytic): HTMLElement {
  const figure = el("figure", "genui-figure genui-analytic stack stack--tight");
  figure.append(el("figcaption", "genui-chart-title", block.title));
  switch (block.type) {
    case "donut": figure.append(donut(block)); break;
    case "heatmap":
    case "score-matrix": figure.append(numericGrid(block)); break;
    case "histogram":
    case "range": figure.append(distribution(block)); break;
    case "gauge": figure.append(gauge(block)); break;
  }
  return figure;
}
