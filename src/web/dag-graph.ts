import { el, num, object, str } from "./dom.ts";
import type { Wire } from "./dom.ts";
import { knownActivityState, timeText } from "./native-activity.ts";
import { tr, uiLocale } from "./locale.ts";

// Match the server projection's node limit; at most N * (N - 1) / 2 edges
// survive the strictly earlier-wave and unique-upstream checks.
export const MAX_DAG_NODES = 64;
const svgNS = "http://www.w3.org/2000/svg";
let nextMarker = 0;
const opaqueRuntimeKey = /^[0-9a-f]{64}$/u;
export const runtimeKey = (value: unknown): string => typeof value === "string" && opaqueRuntimeKey.test(value) ? value : "";
export const executionTime = (value: unknown): number | undefined => {
  const time = num(value);
  return time !== undefined && Number.isSafeInteger(time) && Math.abs(time) <= 8.64e15 ? time : undefined;
};
export type ExecutionTimes = {
  readonly createdAt?: number;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly lastActivityAt?: number;
};
export function executionTimes(data: Wire): ExecutionTimes {
  return { createdAt: executionTime(data.createdAt), startedAt: executionTime(data.startedAt),
    completedAt: executionTime(data.completedAt), lastActivityAt: executionTime(data.lastActivityAt) };
}
const clockNumber = new Intl.NumberFormat(uiLocale);
export function elapsedText(start: number | undefined, end: number | undefined): string {
  if (start === undefined || end === undefined || end < start) return "";
  const seconds = Math.floor((end - start) / 1000);
  const minutes = clockNumber.format(Math.floor(seconds / 60));
  const remainder = clockNumber.format(seconds % 60);
  return seconds < 60 ? tr(`${remainder} 秒`, `${remainder}s`) : tr(`${minutes} 分 ${remainder} 秒`, `${minutes}m ${remainder}s`);
}

export function executionTimeFacts({ createdAt, startedAt, completedAt, lastActivityAt }: ExecutionTimes): (readonly [string, string])[] {
  const times: (readonly [string, string])[] = [];
  for (const [label, value] of [[tr("创建", "Created"), createdAt], [tr("开始", "Started"), startedAt],
    [tr("完成", "Completed"), completedAt], [tr("最近活动", "Last activity"), lastActivityAt]] as const) {
    if (value !== undefined) times.push([label, timeText(value)]);
  }
  const elapsed = elapsedText(startedAt, completedAt);
  if (elapsed) times.push([tr("耗时", "Elapsed"), elapsed]);
  return times;
}
export type DagNode = {
  readonly id: number;
  readonly state: string;
  readonly upstream: readonly number[];
  readonly attempt: number | undefined;
  readonly agent: string;
  readonly category: string;
  readonly label: string;
  readonly configuredModel: string;
  readonly taskKey: string;
  readonly times: ExecutionTimes;
};
export type DagWaves = readonly (readonly DagNode[])[];
export const dagNodeLabel = (node: Pick<DagNode, "id" | "label">) =>
  node.label || tr(`节点 ${node.id + 1}`, `Node ${node.id + 1}`);

export function readDagWaves(data: Wire): DagWaves | undefined {
  if (!Array.isArray(data.nodes) || !data.nodes.length || data.nodes.length > MAX_DAG_NODES ||
      !Array.isArray(data.waves) || !data.waves.length || data.waves.length > data.nodes.length) return;
  const nodeCount = data.nodes.length;
  const nodes = new Map<number, DagNode>();
  const localIndex = (id: unknown): id is number =>
    typeof id === "number" && Number.isInteger(id) && id >= 0 && id < nodeCount;
  for (const raw of data.nodes) {
    const row = object(raw);
    const { id, state, upstream, attempt, agent, category, label, configuredModel, taskKey } = row;
    if (!localIndex(id) || nodes.has(id) || !Array.isArray(upstream) || upstream.length >= nodeCount ||
        !upstream.every(localIndex) || new Set(upstream).size !== upstream.length) return;
    // The server projects display text and replaces Native IDs with local indexes or opaque keys.
    nodes.set(id, { id, state: str(state), upstream, agent: str(agent), category: str(category),
      label: str(label), configuredModel: str(configuredModel), taskKey: runtimeKey(taskKey), times: executionTimes(row),
      attempt: typeof attempt === "number" && Number.isSafeInteger(attempt) && attempt >= 0 ? attempt : undefined });
  }
  const positions = new Map<number, number>();
  const waves: DagNode[][] = [];
  for (const [index, raw] of data.waves.entries()) {
    const wave = object(raw);
    if (wave.index !== index || !Array.isArray(wave.nodes) || !wave.nodes.length || wave.nodes.length > nodes.size) return;
    const row: DagNode[] = [];
    for (const id of wave.nodes) {
      if (!localIndex(id) || positions.has(id)) return;
      const node = nodes.get(id);
      if (!node) return;
      positions.set(id, index);
      row.push(node);
    }
    waves.push(row);
  }
  if (positions.size !== nodes.size) return;
  for (const [index, row] of waves.entries()) for (const node of row) {
    if (!node.upstream.every(id => (positions.get(id) ?? Infinity) < index)) return;
  }
  return waves;
}

type NodeModel = { readonly label: string; readonly value: string; readonly reasoning?: string };
type EdgePosition = { readonly wave: number; readonly row: number };
type GraphEdge = {
  readonly path: SVGPathElement;
  readonly from: number;
  readonly to: number;
  readonly origin: EdgePosition;
  readonly destination: EdgePosition;
};

function crossWaveLanes(edges: readonly GraphEdge[]): ReadonlyMap<GraphEdge, number> {
  const lanes = new Map<GraphEdge, number>();
  const ends: number[] = [];
  const crossing = edges.filter(edge => edge.destination.wave > edge.origin.wave + 1)
    .sort((a, b) => a.origin.wave - b.origin.wave || a.destination.wave - b.destination.wave);
  for (const edge of crossing) {
    const free = ends.findIndex(end => end < edge.origin.wave);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = edge.destination.wave;
    lanes.set(edge, lane);
  }
  return lanes;
}

function portOffsets(edges: readonly GraphEdge[], extent: number, step: number) {
  const rank = (edge: GraphEdge) => edge.destination.wave > edge.origin.wave + 1 ? -1 : 0;
  const assign = (side: "from" | "to", peer: "origin" | "destination") => {
    const byNode = new Map<number, GraphEdge[]>();
    for (const edge of edges) {
      const group = byNode.get(edge[side]);
      if (group) group.push(edge);
      else byNode.set(edge[side], [edge]);
    }
    const offsets = new Map<GraphEdge, number>();
    for (const group of byNode.values()) {
      group.sort((a, b) => rank(a) - rank(b) || a[peer].wave - b[peer].wave || a[peer].row - b[peer].row);
      const pitch = Math.min(3 * step, (extent - 6 * step) / Math.max(1, group.length - 1));
      group.forEach((edge, index) => offsets.set(edge, extent / 2 + pitch * (index - (group.length - 1) / 2)));
    }
    return offsets;
  };
  return { start: assign("from", "destination"), end: assign("to", "origin") };
}

export function executionText(value: string, direction: "auto" | "ltr" = "auto"): HTMLElement {
  const text = el("bdi", "", value);
  text.dir = direction;
  return text;
}

export function renderDagGraph(waves: DagWaves, modelOf: (node: DagNode) => NodeModel,
  openNode: (id: number, origin: HTMLButtonElement, pointer: boolean) => void) {
  // SVG geometry uses a 4-unit grid; CSS maps each grid step to --s1.
  const unit = 4;
  const inset = 3 * unit;
  const map = el("div", "dag-graph-map numerical");
  map.dir = "ltr";
  map.tabIndex = 0;
  map.setAttribute("role", "region");
  map.setAttribute("aria-label", tr("依赖图", "Dependency graph"));
  const canvas = el("div", "dag-graph-canvas");
  const scale = (value: number) => `calc(var(--s1) * ${value / unit})`;
  const count = new Intl.NumberFormat(uiLocale);
  const indexNumber = new Intl.NumberFormat(uiLocale, { minimumIntegerDigits: 2 });
  const positions = new Map<number, { node: DagNode; position: EdgePosition }>();
  const columns = waves.map((row, wave) => {
    const lane = el("div", "dag-graph-wave-lane");
    lane.setAttribute("aria-hidden", "true");
    const heading = el("div", "dag-graph-wave");
    const index = el("strong", "", tr("波次 ", "Wave "));
    index.append(el("span", "dag-graph-wave-index", indexNumber.format(wave + 1)));
    const done = row.filter(node => node.state === "completed").length;
    heading.classList.toggle("dag-wave-running", row.some(node => node.state === "running"));
    heading.append(index,
      el("span", "dag-graph-wave-progress", tr(`已完成 ${count.format(done)}/${count.format(row.length)}`,
        `${count.format(done)}/${count.format(row.length)} complete`)));
    canvas.append(lane, heading);
    const cards = row.map((node, row) => {
      positions.set(node.id, { node, position: { wave, row } });
      const card = el("button", "dag-graph-node");
      card.type = "button";
      card.dataset.node = String(node.id);
      card.setAttribute("aria-pressed", "false");
      const state = node.state === "blocked" ? tr("阻塞", "Blocked") : knownActivityState(node.state);
      if (state) card.dataset.state = node.state;
      const model = modelOf(node);
      const routes = [[node.agent, tr("代理", "Agent")], [node.category, tr("类别", "Category")]] as const;
      const route = el("span", "dag-graph-node-route");
      for (const [id, kind] of routes) {
        if (!id) continue;
        if (route.hasChildNodes()) route.append(" · ");
        route.append(`${kind}: `, executionText(id, "ltr"));
      }
      if (!route.hasChildNodes()) route.append(tr("类型未报告", "Type not reported"));
      const modelText = model.value ? `${model.label}: ${model.value}` : model.label;
      const reasoning = el("span", "dag-graph-node-reasoning");
      reasoning.toggleAttribute("data-unreported", !model.reasoning);
      reasoning.append(el("span", "dag-graph-thinking-label", tr("思考：", "Thinking: ")),
        model.reasoning ? executionText(model.reasoning, "ltr") : el("span", "dag-graph-thinking-empty", tr("未报告", "Not reported")));
      card.title = [dagNodeLabel(node), route.textContent, modelText, reasoning.textContent].join("\n");
      card.addEventListener("click", event => openNode(node.id, card, event.detail > 0));
      const title = el("strong");
      title.append(executionText(dagNodeLabel(node)));
      const reading = el("span", "dag-graph-node-model");
      reading.append(model.value ? `${model.label}: ` : model.label);
      if (model.value) reading.append(executionText(model.value, "ltr"));
      card.append(title, el("span", "dag-graph-node-status", state ?? tr("状态未知", "Unknown")), route, reading, reasoning);
      canvas.append(card);
      const compactHeight = unit * (20 + (route.querySelector("bdi") ? 3 : 0) + (model.value ? 3 : 0));
      return { node, card, compactHeight };
    });
    return { lane, heading, cards };
  });

  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "dag-graph-edges");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const defs = document.createElementNS(svgNS, "defs");
  const marker = `dag-arrow-${++nextMarker}`;
  const selectedMarker = `${marker}-selected`;
  for (const id of [marker, selectedMarker]) {
    const arrow = document.createElementNS(svgNS, "marker");
    arrow.setAttribute("id", id);
    arrow.toggleAttribute("data-related", id === selectedMarker);
    arrow.setAttribute("viewBox", "0 0 6 8");
    arrow.setAttribute("markerWidth", "6");
    arrow.setAttribute("markerHeight", "8");
    arrow.setAttribute("markerUnits", "userSpaceOnUse");
    arrow.setAttribute("refX", "6");
    arrow.setAttribute("refY", "4");
    arrow.setAttribute("orient", "auto");
    const tip = document.createElementNS(svgNS, "path");
    tip.setAttribute("d", "M0 0 L6 4 L0 8 Z");
    arrow.append(tip);
    defs.append(arrow);
  }
  svg.append(defs);

  const edges: GraphEdge[] = [];
  for (const { node, position } of positions.values()) for (const id of node.upstream) {
    const parent = positions.get(id);
    if (!parent) continue;
    const path = document.createElementNS(svgNS, "path");
    path.dataset.from = String(id);
    path.dataset.to = String(node.id);
    path.setAttribute("marker-end", `url(#${marker})`);
    svg.append(path);
    edges.push({ path, from: id, to: node.id, origin: parent.position, destination: position });
  }
  const lanes = crossWaveLanes(edges);
  for (const edge of lanes.keys()) edge.path.setAttribute("data-cross-wave", "");
  const laneCount = lanes.size ? Math.max(...lanes.values()) + 1 : 0;
  canvas.prepend(svg);
  map.append(canvas);

  let selected: number | undefined;
  function highlightEdges(id?: number) {
    if (selected === id) return;
    selected = id;
    const background: SVGPathElement[] = [], foreground: SVGPathElement[] = [];
    for (const { path, from, to } of edges) {
      const related = from === id || to === id;
      path.toggleAttribute("data-related", related);
      path.setAttribute("marker-end", `url(#${related ? selectedMarker : marker})`);
      (related ? foreground : background).push(path);
    }
    svg.append(...background, ...foreground);
  }

  let compactWidth = 0;
  let headingPorts: readonly (readonly number[])[] = [];
  function placeCompactHeadings() {
    if (!compactWidth || map.hasAttribute("data-wide")) return;
    const px = canvas.getBoundingClientRect().width / compactWidth;
    if (!px || !map.clientWidth) return;
    const leading = map.scrollLeft / px + inset;
    const trailing = Math.min(compactWidth, (map.scrollLeft + map.clientWidth) / px) - unit;
    const clearance = 2 * unit;
    const offsets = columns.map(({ heading }, wave) => {
      const width = heading.offsetWidth / px;
      let left = leading;
      // Paths enter the title band vertically. Keep its label in the first
      // visible space between those fixed approach ports, never over the ink.
      for (const port of headingPorts[wave] ?? []) {
        if (left + width <= port - clearance) break;
        left = Math.max(left, port + clearance);
      }
      return (left + width <= trailing ? left : leading) - inset;
    });
    columns.forEach(({ heading }, wave) => { heading.style.translate = `${scale(offsets[wave] ?? 0)} 0`; });
  }
  let headingScroll = 0;
  map.addEventListener("scroll", () => {
    if (map.scrollLeft === headingScroll) return;
    headingScroll = map.scrollLeft;
    placeCompactHeadings();
  }, { passive: true });
  const headingSize = new ResizeObserver(placeCompactHeadings);
  headingSize.observe(map);

  function setWide(wide: boolean) {
    map.toggleAttribute("data-wide", wide);
    const cardWidth = (wide ? 58 : 36) * unit;
    const cardHeight = 32 * unit;
    const compactHeights = new Map<number, number>();
    if (!wide) {
      // Apply all widths before measuring so the facts wrap exactly as rendered.
      for (const { cards } of columns) for (const { card } of cards) {
        card.style.width = scale(cardWidth);
        card.style.height = "";
      }
      for (const { cards } of columns) for (const { node, card, compactHeight } of cards) {
        const { width, height } = card.getBoundingClientRect();
        compactHeights.set(node.id, width && height ? height * cardWidth / width : compactHeight);
      }
    }
    const gap = 4 * unit;
    const waveGap = 11 * unit;
    const headingHeight = (wide ? 11 : 5) * unit;
    const tallest = Math.max(...waves.map(wave => wave.length));
    const rowWidth = (cards: number) => cards * (cardWidth + gap) - gap;
    const originWidth = rowWidth(Math.min(tallest, 2));
    // Dense runs keep a bounded routing band instead of pushing the cards off-screen.
    const lanePitch = Math.min(3 * unit, 16 * unit / Math.max(1, laneCount));
    const laneSize = laneCount * lanePitch;
    const ports = portOffsets(edges, wide ? cardHeight : cardWidth, unit);
    const boxes = new Map<number, { x: number; y: number; height: number; waveBottom: number }>();
    const columnHeight = laneSize + tallest * (cardHeight + gap) - gap;
    let compactY = inset;
    for (const [wave, { lane, heading, cards }] of columns.entries()) {
      const waveX = inset + (wide ? wave * (cardWidth + waveGap) : 0);
      const waveY = wide ? inset : compactY;
      const waveBottom = wide ? 0 : waveY + headingHeight +
        Math.max(...cards.map(({ node, compactHeight }) => compactHeights.get(node.id) ?? compactHeight));
      heading.style.left = scale(waveX);
      heading.style.top = scale(waveY);
      heading.style.width = wide ? scale(cardWidth) : "";
      if (wide) {
        heading.style.translate = "";
        lane.style.left = scale(waveX);
        lane.style.top = scale(waveY + headingHeight);
        lane.style.width = scale(cardWidth);
        lane.style.height = scale(columnHeight);
      }
      for (const [index, { node, card, compactHeight }] of cards.entries()) {
        const x = waveX + (wide ? 0 : Math.max(0, (originWidth - rowWidth(cards.length)) / 2) + index * (cardWidth + gap));
        const y = waveY + headingHeight + (wide ? laneSize + index * (cardHeight + gap) : 0);
        const height = wide ? cardHeight : compactHeights.get(node.id) ?? compactHeight;
        boxes.set(node.id, { x, y, height, waveBottom });
        card.style.left = scale(x);
        card.style.top = scale(y);
        if (wide) {
          card.style.width = scale(cardWidth);
          card.style.height = scale(height);
        }
      }
      if (!wide) compactY = waveBottom + waveGap;
    }
    const waveWidth = rowWidth(tallest);
    const compactPorts = columns.map((): number[] => []);
    for (const edge of edges) {
      const from = boxes.get(edge.from), to = boxes.get(edge.to);
      const startPort = ports.start.get(edge), endPort = ports.end.get(edge);
      if (!from || !to || startPort === undefined || endPort === undefined) continue;
      const track = lanes.get(edge);
      let d: string;
      if (wide) {
        const x = from.x + cardWidth, y = from.y + startPort;
        const end = to.x - unit, top = to.y + endPort;
        const middle = (x + end) / 2;
        const shoulder = waveGap - 2 * unit;
        if (track === undefined) d = `M${x} ${y} C${middle} ${y} ${middle} ${top} ${end} ${top}`;
        else {
          const lane = inset + headingHeight + (track + .5) * lanePitch;
          d = `M${x} ${y} C${x + gap} ${y} ${x + shoulder - gap} ${lane} ${x + shoulder} ${lane}` +
            ` H${end - shoulder} C${end - shoulder + gap} ${lane} ${end - gap} ${top} ${end} ${top}`;
        }
      } else {
        const x = from.x + startPort, y = from.y + from.height;
        const end = to.y - unit, left = to.x + endPort;
        const approach = end - headingHeight;
        const enter = to.y - headingHeight - waveGap;
        const middle = (enter + approach) / 2;
        // The gutter and adjacent sources use the same y curve, in port
        // order, before entering the reserved vertical approach band.
        const inlet = (origin: number) => ` C${origin} ${middle} ${left} ${middle} ${left} ${approach} V${end}`;
        compactPorts[edge.destination.wave]?.push(left);
        const start = `M${x} ${y}${y === from.waveBottom ? "" : ` V${from.waveBottom}`}`;
        if (track === undefined) d = start + inlet(x);
        else {
          // Keep skipping edges in the leading gutter, even when other nodes
          // in a wide wave are offscreen to the right.
          const lane = unit / 2 + (inset - unit) * (track + .5) / laneCount;
          const bend = gap / 2;
          d = `${start} C${x} ${from.waveBottom + bend} ${lane} ${from.waveBottom + bend} ${lane} ${from.waveBottom + gap}` +
            ` V${enter}${inlet(lane)}`;
        }
      }
      edge.path.setAttribute("d", d);
    }
    const width = 2 * inset + (wide ? waves.length * (cardWidth + waveGap) - waveGap : waveWidth);
    const height = inset + (wide ? inset + headingHeight + columnHeight : compactY - waveGap);
    canvas.style.width = scale(width);
    canvas.style.height = scale(height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    if (!wide) {
      compactWidth = width;
      headingPorts = compactPorts.map(ports => ports.sort((a, b) => a - b));
      headingScroll = map.scrollLeft;
      placeCompactHeadings();
    }
  }
  return { map, setWide, highlightEdges, fitCompact: () => {
    if (!map.hasAttribute("data-wide")) setWide(false);
  } };
}
