import { button, el, field, fold } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { GenuiV2Block } from "./genui-schema.ts";
import { searchLimit } from "./genui-state.ts";
import type { GenuiState } from "./genui-state.ts";

type Chart = Extract<GenuiV2Block, { type: "chart" }>;
const numbers = new Intl.NumberFormat(uiLocale, { maximumSignificantDigits: 15 });
const collator = new Intl.Collator(uiLocale, { numeric: true, sensitivity: "base" });
const decimal = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/iu;

export function genuiTableFrame(label: string) {
  const region = el("div", "markdown-table genui-table-scroll");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", label);
  region.tabIndex = 0;
  const table = el("table");
  region.append(table);
  return { region, table, head: table.createTHead().insertRow(), body: table.createTBody() };
}

function header(label: string): HTMLTableCellElement {
  const cell = el("th", "plain", label);
  cell.scope = "col";
  return cell;
}

export function genuiTable(block: Extract<GenuiV2Block, { type: "table" }>, path: string, state: GenuiState): HTMLElement {
  const root = el("div", "stack stack--tight");
  const { region, head, body } = genuiTableFrame(tr("结果表格", "Results table"));
  region.classList.add("genui-results-table");
  const searchPath = `${path}/search`, sortPath = `${path}/sort`;
  const search = block.searchable ? el("input") : undefined;
  const result = el("p", "muted small");
  if (search) {
    search.type = "search";
    search.maxLength = searchLimit;
    search.value = String(state.local(searchPath) ?? "");
    search.addEventListener("input", () => { state.edit(searchPath, search.value); update(); });
    root.append(field(tr("搜索结果", "Search results"), search));
  }
  result.setAttribute("role", "status");
  const sortValue = () => {
    const value = state.local(sortPath);
    return typeof value === "object" ? value : undefined;
  };
  const columns = block.columns.map((name, index) => {
    const cell = header(name);
    if (block.sortable) {
      const sort = button(name, () => {
        const current = sortValue();
        state.edit(sortPath, [index, current?.[0] !== index || !current[1]]);
        update();
      }, "button--quiet genui-sort");
      const indicator = el("span", "genui-sort-icon");
      indicator.setAttribute("aria-hidden", "true");
      sort.append(indicator);
      cell.replaceChildren(sort);
    }
    return cell;
  });
  head.append(...columns);
  if (block.rowDetails) head.append(header(tr("详情", "Details")));
  const rows = block.rows.map((values, index) => {
    const node = el("tr");
    node.append(...values.map(value => el("td", "plain", value)));
    const detail = block.rowDetails?.[index];
    if (block.rowDetails) {
      const cell = el("td");
      if (detail) cell.append(fold(tr("查看", "View"), el("p", "plain", detail)));
      node.append(cell);
    }
    return { values, index, node, query: [...values, detail ?? ""].join(" ").toLocaleLowerCase(uiLocale) };
  });
  root.append(region, result);
  function update(): void {
    const filter = block.filter && state.values[block.filter.fieldId];
    const query = search?.value.trim().toLocaleLowerCase(uiLocale) ?? "";
    const shown = rows.filter(row => (!query || row.query.includes(query)) &&
      (!block.filter || typeof filter !== "string" || !filter || row.values[block.filter.column] === filter));
    const sort = sortValue();
    columns.forEach((column, index) => {
      if (sort?.[0] === index) column.setAttribute("aria-sort", sort[1] ? "ascending" : "descending");
      else column.removeAttribute("aria-sort");
    });
    if (sort) {
      const [index, ascending] = sort;
      const numeric = shown.every(row => decimal.test(row.values[index] ?? "") && Number.isFinite(Number(row.values[index])));
      shown.sort((a, b) => (ascending ? 1 : -1) * (numeric ? Number(a.values[index]) - Number(b.values[index]) :
        collator.compare(a.values[index] ?? "", b.values[index] ?? "")) || a.index - b.index);
    }
    const nodes = shown.map(row => row.node);
    if (nodes.length !== body.childElementCount || nodes.some((node, index) => body.children[index] !== node)) body.replaceChildren(...nodes);
    if (!shown.length) result.textContent = tr("没有匹配结果", "No matching results");
    else {
      const count = numbers.format(shown.length);
      result.textContent = tr(`${count} 条结果`, `${count} ${shown.length === 1 ? "result" : "results"}`);
    }
  }
  state.watch(update);
  return root;
}

export function genuiComparison(block: Extract<GenuiV2Block, { type: "comparison" }>): HTMLElement {
  const { region, head, body } = genuiTableFrame(block.title);
  head.append(header(tr("对比项", "Feature")), ...block.options.map(header));
  for (const feature of block.features) {
    const label = el("th", "plain", feature.label);
    label.scope = "row";
    body.insertRow().append(label, ...feature.values.map(value => el("td", "plain", value)));
  }
  const root = el("div", "genui-comparison stack stack--tight");
  root.append(el("h4", "plain", block.title), region);
  return root;
}

const ns = "http://www.w3.org/2000/svg";
export function genuiSvg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, number | string>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

export function genuiChart(block: Chart): HTMLElement {
  const draw = genuiSvg;
  const figure = el("figure", "genui-figure stack stack--tight");
  figure.append(el("figcaption", "genui-chart-title", block.title));
  const width = 480, height = 164;
  const plot = { left: 58, right: 468, top: 12, bottom: 143 };
  const chart = draw("svg", { class: "genui-plot", viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true", focusable: "false" });
  const legend = el("ul", "row genui-legend");
  const xValues = block.chart === "scatter" ? block.series.flatMap(series => series.values.map(([x]) => x)) : block.categories.map((_, index) => index);
  const bars = block.chart === "bar" || block.chart === "stacked-bar";
  const zero = bars || block.chart === "area";
  const yValues = block.chart === "scatter" ? block.series.flatMap(series => series.values.map(([, y]) => y)) :
    block.chart === "stacked-bar" ? block.categories.map((_, i) => block.series.reduce((total, series) => total + series.values[i], 0)) :
    block.series.flatMap(series => series.values);
  let yMin = Math.min(...yValues, ...(zero ? [0] : []));
  let yMax = Math.max(...yValues, ...(zero ? [0] : []));
  if (yMin === yMax) { yMin -= 1; yMax += 1; }
  let xMin = Math.min(...xValues), xMax = Math.max(...xValues);
  if (xMin === xMax) { xMin -= 1; xMax += 1; }
  const y = (value: number) => plot.bottom - (plot.bottom - plot.top) * (value - yMin) / (yMax - yMin);
  const x = (value: number) => plot.left + (plot.right - plot.left) * (value - xMin) / (xMax - xMin);
  const format = new Intl.NumberFormat(uiLocale, { notation: "compact", maximumSignificantDigits: 3 });
  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    const value = yMin + (yMax - yMin) * ratio, at = y(value);
    chart.append(draw("line", { class: "genui-gridline", x1: plot.left, x2: plot.right, y1: at, y2: at }));
    const label = draw("text", { x: plot.left - 5, y: at, "text-anchor": "end", "dominant-baseline": "middle" });
    label.textContent = format.format(value);
    chart.append(label);
  }
  if (zero && yMin < 0 && yMax > 0) {
    chart.append(draw("line", { class: "genui-gridline genui-zero", x1: plot.left, x2: plot.right, y1: y(0), y2: y(0) }));
  }
  const band = bars ? (plot.right - plot.left) / block.categories.length : 0;
  const categoryX = (index: number) => bars ? plot.left + band * (index + 0.5) : x(index);
  const categoryTicks = (count: number) => count <= 4 ? Array.from({ length: count }, (_, i) => i) :
    [0, Math.round((count - 1) / 2), count - 1];
  const labels = block.chart === "scatter" ? [xMin, (xMin + xMax) / 2, xMax].map(value => [x(value), format.format(value)] as const) :
    categoryTicks(block.categories.length).map(index => {
      const label = Array.from(block.categories[index]);
      return [categoryX(index), label.length > 9 ? `${label.slice(0, 5).join("")}…${label.slice(-3).join("")}` : label.join("")] as const;
    });
  for (const [at, value] of labels) {
    const label = draw("text", { x: at, y: height - 3, "text-anchor": at === plot.left ? "start" : at === plot.right ? "end" : "middle" });
    label.textContent = value;
    chart.append(label);
  }
  for (const [index, series] of block.series.entries()) {
    const palette = `genui-series genui-series-${index}`;
    const item = el("li", `${palette} row`);
    item.append(el("span", "genui-legend-mark"), el("span", "plain", series.label));
    legend.append(item);
    const layer = draw("g", { class: palette });
    if (block.chart === "scatter") {
      for (const [px, py] of block.series[index].values) layer.append(draw("circle", { cx: x(px), cy: y(py), r: 4 }));
    } else if (block.chart === "line" || block.chart === "area") {
      const points = block.series[index].values.map((value, point) => [x(point), y(value)] as const);
      if (block.chart === "area") layer.append(draw("polygon", {
        points: [[points[0][0], y(0)], ...points, [points[points.length - 1][0], y(0)]].map(point => point.join(",")).join(" "),
      }));
      layer.append(draw("polyline", { points: points.map(point => point.join(",")).join(" ") }));
      for (const [cx, cy] of points) layer.append(draw("circle", { cx, cy, r: 3 }));
    } else {
      const stacked = block.chart === "stacked-bar";
      const barWidth = band * 0.72 / (stacked ? 1 : block.series.length);
      for (const [point, value] of block.series[index].values.entries()) {
        const base = stacked ? block.series.slice(0, index).reduce((sum, series) => sum + series.values[point], 0) : 0;
        layer.append(draw("rect", {
          x: categoryX(point) + (stacked ? -0.5 : index - block.series.length / 2) * barWidth,
          y: y(base + Math.max(0, value)), width: barWidth, height: Math.abs(y(base + value) - y(base)),
        }));
      }
    }
    chart.append(layer);
  }
  const { region, head, body } = genuiTableFrame(tr(`${block.title}数据`, `${block.title} data`));
  if (block.chart === "scatter") {
    head.append(header(tr("系列", "Series")), header("X"), header("Y"));
    for (const series of block.series) for (const [px, py] of series.values) {
      body.insertRow().append(el("td", "plain", series.label), el("td", "numerical", numbers.format(px)), el("td", "numerical", numbers.format(py)));
    }
  } else {
    head.append(header(tr("分类", "Category")), ...block.series.map(series => header(series.label)));
    for (const [index, category] of block.categories.entries()) {
      const label = el("th", "plain", category);
      label.scope = "row";
      body.insertRow().append(label, ...block.series.map(series => el("td", "numerical", numbers.format(series.values[index]))));
    }
  }
  figure.append(chart, legend, fold(tr("图表数据", "Chart data"), region));
  return figure;
}
