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
export type DagTransitionKind = "running" | "completed" | "failed" | "blocked";
export type DagStateTransition = {
  readonly id: number;
  readonly kind: DagTransitionKind;
};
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
  readonly live: boolean;
};
type EdgeGeometry = {
  readonly d: string;
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
};
type MeasuredGraph = {
  readonly horizontal: boolean;
  readonly edges: ReadonlyMap<GraphEdge, EdgeGeometry>;
};
type ActiveEdgeFx = {
  readonly edge: GraphEdge;
  readonly element: SVGElement;
  readonly kind: "path" | "arrival";
};

const pointerFxNames = new Set(["dag-plot-sweep", "dag-edge-sweep", "dag-route-trace", "dag-aura-ignite", "dag-node-lock"]);
const transitionFxNames = new Set([
  "dag-edge-complete", "dag-input-arrival", "dag-node-input-x", "dag-node-input-y",
  "dag-node-complete", "dag-node-failed", "dag-node-blocked",
]);
const animationNameOf = (animation: Animation): string =>
  "animationName" in animation && typeof animation.animationName === "string" ? animation.animationName : "";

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

function balancedOffsets(waves: DagWaves, edges: readonly GraphEdge[], stride: number) {
  const widest = Math.max(...waves.map(wave => wave.length));
  const offsets = new Map<number, number>();
  const adjacent = new Map<number, number[]>();
  for (const { from, to, origin, destination } of edges) {
    if (destination.wave !== origin.wave + 1) continue;
    for (const [id, peer] of [[from, to], [to, from]] as const) {
      const peers = adjacent.get(id);
      if (peers) peers.push(peer);
      else adjacent.set(id, [peer]);
    }
  }
  for (const row of waves) row.forEach(({ id }, i) => offsets.set(id, ((widest - row.length) / 2 + i) * stride));
  // Keep Native order and leave space for every remaining node in the wave.
  // Skip edges use bypass lanes, so they don't pull neighboring nodes out of alignment.
  for (const pass of [waves, [...waves].reverse()]) for (const row of pass) {
    if (row.length === widest) continue;
    let minimum = 0;
    row.forEach(({ id }, i) => {
      const peers = adjacent.get(id);
      const desired = peers ? peers.reduce((sum, peer) => sum + (offsets.get(peer) ?? 0), 0) / peers.length
        : ((widest - row.length) / 2 + i) * stride;
      const offset = Math.min((widest - row.length + i) * stride, Math.max(minimum, desired));
      offsets.set(id, offset);
      minimum = offset + stride;
    });
  }
  return offsets;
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
  const sweep = el("span", "dag-graph-sweep");
  sweep.setAttribute("aria-hidden", "true");
  sweep.append(el("span", "dag-graph-sweep-beam"));
  const scale = (value: number) => `calc(var(--s1) * ${value / unit})`;
  const count = new Intl.NumberFormat(uiLocale);
  const indexNumber = new Intl.NumberFormat(uiLocale, { minimumIntegerDigits: 2 });
  const positions = new Map<number, { node: DagNode; position: EdgePosition }>();
  const cardsById = new Map<number, HTMLButtonElement>();
  const columns = waves.map((row, wave) => {
    const lane = el("div", "dag-graph-wave-lane");
    lane.setAttribute("aria-hidden", "true");
    const heading = el("div", "dag-graph-wave");
    const index = el("strong", "", tr("波次 ", "Wave "));
    index.append(el("span", "dag-graph-wave-index", indexNumber.format(wave + 1)));
    const done = row.filter(node => node.state === "completed").length;
    const hasRunning = row.some(node => node.state === "running");
    const hasFailed = row.some(node => node.state === "failed");
    const waveState = hasFailed ? "failed" : hasRunning ? "running" : done === row.length ? "completed" : "idle";
    heading.classList.toggle("dag-wave-running", hasRunning);
    heading.dataset.waveState = waveState;
    lane.classList.toggle("dag-wave-lane-running", hasRunning);
    lane.dataset.waveState = waveState;
    const progress = el("span", "dag-graph-wave-progress", tr(`已完成 ${count.format(done)}/${count.format(row.length)}`,
      `${count.format(done)}/${count.format(row.length)} complete`));
    heading.append(index, progress);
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
      const reasoning = el("span", "dag-graph-node-reasoning");
      if (model.reasoning) reasoning.append(el("span", "dag-graph-thinking-label", tr("思考：", "Thinking: ")), executionText(model.reasoning, "ltr"));
      const modelText = model.value ? `${model.label}: ${model.value}` : "";
      card.title = [dagNodeLabel(node), route.textContent, modelText, reasoning.textContent].filter(Boolean).join("\n");
      card.addEventListener("click", event => openNode(node.id, card, event.detail > 0));
      const title = el("strong");
      title.append(executionText(dagNodeLabel(node)));
      const reading = el("span", "dag-graph-node-model");
      if (model.value) reading.append(`${model.label}: `, executionText(model.value, "ltr"));
      card.append(title, el("span", "dag-graph-node-status", state ?? tr("状态未知", "Unknown")));
      if (route.hasChildNodes()) card.append(route);
      if (model.value) card.append(reading);
      if (model.reasoning) card.append(reasoning);
      canvas.append(card);
      cardsById.set(node.id, card);
      return { node, card };
    });
    return { lane, heading, index, progress, cards };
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
    tip.setAttribute("d", "M0 0.5 L6 4 L0 7.5 L1.5 4 Z");
    arrow.append(tip);
    defs.append(arrow);
  }
  const auras = document.createElementNS(svgNS, "g");
  auras.setAttribute("class", "dag-edge-auras");
  auras.setAttribute("aria-hidden", "true");
  const traces = document.createElementNS(svgNS, "g");
  traces.setAttribute("class", "dag-edge-traces");
  traces.setAttribute("aria-hidden", "true");
  const portsLayer = document.createElementNS(svgNS, "g");
  portsLayer.setAttribute("class", "dag-edge-ports");
  const pointerLayer = document.createElementNS(svgNS, "g");
  pointerLayer.setAttribute("class", "dag-edge-fx");
  const transitionLayer = document.createElementNS(svgNS, "g");
  transitionLayer.setAttribute("class", "dag-edge-transitions");
  traces.append(portsLayer, pointerLayer, transitionLayer);
  svg.append(defs, auras);

  const edges: GraphEdge[] = [];
  for (const { node, position } of positions.values()) for (const id of node.upstream) {
    const parent = positions.get(id);
    if (!parent) continue;
    const path = document.createElementNS(svgNS, "path");
    path.dataset.from = String(id);
    path.dataset.to = String(node.id);
    path.setAttribute("marker-end", `url(#${marker})`);
    const live = node.state === "running" || parent.node.state === "running";
    if (live) path.setAttribute("data-live-edge", "");
    svg.append(path);
    edges.push({ path, from: id, to: node.id, origin: parent.position, destination: position, live });
  }
  svg.append(traces);
  const lanes = crossWaveLanes(edges);
  for (const edge of lanes.keys()) edge.path.setAttribute("data-cross-wave", "");
  const laneCount = lanes.size ? Math.max(...lanes.values()) + 1 : 0;
  canvas.prepend(svg);
  canvas.append(sweep);
  map.append(canvas);

  let selected: number | undefined;
  let measured: MeasuredGraph | undefined;
  let pointerFeedback: AbortController | undefined;
  let transitionFeedback: AbortController | undefined;
  let pendingTransitions: readonly DagStateTransition[] | undefined;
  let activePointerFx: ActiveEdgeFx[] = [];
  let activeTransitionFx: ActiveEdgeFx[] = [];

  function syncPersistentRoutes() {
    const geometry = measured;
    const auraNodes: SVGElement[] = [];
    const portNodes: SVGElement[] = [];
    if (geometry) {
      for (const edge of edges) {
        const path = geometry.edges.get(edge);
        if (!path) continue;
        const related = selected !== undefined && (edge.from === selected || edge.to === selected);
        if (related) {
          const direction = edge.to === selected ? "in" : "out";
          const aura = document.createElementNS(svgNS, "path");
          aura.setAttribute("class", "dag-edge-aura");
          aura.dataset.direction = direction;
          aura.setAttribute("d", path.d);
          auraNodes.push(aura);
          const port = document.createElementNS(svgNS, "circle");
          port.setAttribute("class", "dag-edge-port");
          port.dataset.direction = direction;
          port.setAttribute("cx", String(path.startX));
          port.setAttribute("cy", String(path.startY));
          port.setAttribute("r", "2.75");
          portNodes.push(port);
        } else if (edge.live && selected === undefined && edges.length <= MAX_DAG_NODES) {
          const aura = document.createElementNS(svgNS, "path");
          aura.setAttribute("class", "dag-edge-aura dag-edge-aura--live");
          aura.setAttribute("d", path.d);
          auraNodes.push(aura);
        }
      }
    }
    auras.replaceChildren(...auraNodes);
    portsLayer.replaceChildren(...portNodes);
  }
  function updateActiveFxGeometry(items: readonly ActiveEdgeFx[], geometry: MeasuredGraph) {
    for (const item of items) {
      const path = geometry.edges.get(item.edge);
      if (!path) continue;
      if (item.kind === "path") item.element.setAttribute("d", path.d);
      else {
        item.element.setAttribute("cx", String(path.endX));
        item.element.setAttribute("cy", String(path.endY));
      }
    }
  }
  function hasRunningAnimations(target: Element, names: ReadonlySet<string>): boolean {
    return target.getAnimations({ subtree: true }).some(animation =>
      names.has(animationNameOf(animation)) && (animation.playState === "running" || animation.pending));
  }
  function watchChannel(target: Element, names: ReadonlySet<string>,
    assign: (controller?: AbortController) => void, onDone: () => void) {
    if (!hasRunningAnimations(target, names)) {
      assign(undefined);
      onDone();
      return;
    }
    const controller = new AbortController();
    assign(controller);
    const finish = () => {
      if (hasRunningAnimations(target, names)) return;
      controller.abort();
      assign(undefined);
      onDone();
    };
    target.addEventListener("animationend", finish, { signal: controller.signal });
    target.addEventListener("animationcancel", finish, { signal: controller.signal });
  }
  function clearPointerFeedback() {
    pointerFeedback?.abort();
    pointerFeedback = undefined;
    activePointerFx = [];
    map.removeAttribute("data-dag-open-sweep");
    svg.removeAttribute("data-dag-route-feedback");
    for (const node of canvas.querySelectorAll("[data-dag-node-feedback]")) node.removeAttribute("data-dag-node-feedback");
    pointerLayer.replaceChildren();
  }
  function clearTransitionFeedback() {
    transitionFeedback?.abort();
    transitionFeedback = undefined;
    pendingTransitions = undefined;
    activeTransitionFx = [];
    svg.removeAttribute("data-dag-state-transition");
    for (const node of canvas.querySelectorAll("[data-dag-transition]")) node.removeAttribute("data-dag-transition");
    transitionLayer.replaceChildren();
  }
  function clearFeedback() {
    clearPointerFeedback();
    clearTransitionFeedback();
  }
  function triggerOpenSweep() {
    clearPointerFeedback();
    const geometry = measured;
    const wires: SVGElement[] = [];
    if (geometry && edges.length <= MAX_DAG_NODES) {
      for (const edge of edges) {
        const path = geometry.edges.get(edge);
        if (!path) continue;
        const wire = document.createElementNS(svgNS, "path");
        wire.setAttribute("class", "dag-edge-sweep");
        wire.setAttribute("pathLength", "100");
        wire.setAttribute("d", path.d);
        wire.style.setProperty("--dag-wave", String(Math.min(edge.origin.wave, 4)));
        wires.push(wire);
        activePointerFx.push({ edge, element: wire, kind: "path" });
      }
    }
    pointerLayer.replaceChildren(...wires);
    map.setAttribute("data-dag-open-sweep", "");
    watchChannel(map, pointerFxNames, controller => { pointerFeedback = controller; }, clearPointerFeedback);
  }
  function triggerRouteTrace(id: number) {
    clearPointerFeedback();
    const geometry = measured;
    const wireNodes: SVGElement[] = [];
    if (geometry) {
      for (const edge of edges) {
        if (edge.from !== id && edge.to !== id) continue;
        const path = geometry.edges.get(edge);
        if (!path) continue;
        const trace = document.createElementNS(svgNS, "path");
        trace.setAttribute("class", "dag-edge-trace");
        trace.dataset.direction = edge.to === id ? "in" : "out";
        trace.setAttribute("pathLength", "100");
        trace.setAttribute("d", path.d);
        wireNodes.push(trace);
        activePointerFx.push({ edge, element: trace, kind: "path" });
      }
    }
    pointerLayer.replaceChildren(...wireNodes);
    svg.setAttribute("data-dag-route-feedback", "");
    cardsById.get(id)?.setAttribute("data-dag-node-feedback", "");
    watchChannel(canvas, pointerFxNames, controller => { pointerFeedback = controller; }, clearPointerFeedback);
  }
  function triggerStateTransitions(transitions: readonly DagStateTransition[]) {
    clearTransitionFeedback();
    if (!transitions.length) return;
    const geometry = measured;
    if (!geometry) {
      pendingTransitions = [...transitions];
      return;
    }
    const fxNodes: SVGElement[] = [];
    const allowEdgeFx = edges.length <= MAX_DAG_NODES;
    for (const transition of transitions) {
      const card = cardsById.get(transition.id);
      if (!card) continue;
      card.dataset.dagTransition = transition.kind;
      if (!allowEdgeFx) continue;
      if (transition.kind === "running") {
        for (const edge of edges) {
          if (edge.to !== transition.id) continue;
          const path = geometry.edges.get(edge);
          if (!path) continue;
          const arrival = document.createElementNS(svgNS, "circle");
          arrival.setAttribute("class", "dag-edge-arrival");
          arrival.dataset.transition = "running";
          arrival.dataset.routeFrom = String(edge.from);
          arrival.dataset.routeTo = String(edge.to);
          arrival.setAttribute("cx", String(path.endX));
          arrival.setAttribute("cy", String(path.endY));
          arrival.setAttribute("r", "3.5");
          fxNodes.push(arrival);
          activeTransitionFx.push({ edge, element: arrival, kind: "arrival" });
        }
      } else if (transition.kind === "completed") {
        for (const edge of edges) {
          if (edge.from !== transition.id) continue;
          const path = geometry.edges.get(edge);
          if (!path) continue;
          const route = document.createElementNS(svgNS, "path");
          route.setAttribute("class", "dag-edge-transition");
          route.dataset.transition = "completed";
          route.dataset.routeFrom = String(edge.from);
          route.dataset.routeTo = String(edge.to);
          route.setAttribute("pathLength", "100");
          route.setAttribute("d", path.d);
          fxNodes.push(route);
          activeTransitionFx.push({ edge, element: route, kind: "path" });
        }
      }
    }
    transitionLayer.replaceChildren(...fxNodes);
    if (fxNodes.length) svg.setAttribute("data-dag-state-transition", "");
    watchChannel(canvas, transitionFxNames, controller => { transitionFeedback = controller; }, clearTransitionFeedback);
  }
  function highlightEdges(id?: number) {
    if (selected === id) return;
    selected = id;
    map.toggleAttribute("data-has-selection", id !== undefined);
    const background: SVGPathElement[] = [], foreground: SVGPathElement[] = [];
    for (const { path, from, to } of edges) {
      const related = from === id || to === id;
      path.toggleAttribute("data-related", related);
      if (related) path.dataset.direction = to === id ? "in" : "out";
      else path.removeAttribute("data-direction");
      path.setAttribute("marker-end", `url(#${related ? selectedMarker : marker})`);
      (related ? foreground : background).push(path);
    }
    svg.append(auras, ...background, ...foreground, traces);
    syncPersistentRoutes();
  }

  let canvasWidth = 0;
  let headingBands: readonly { left: number; width: number; title: number; full: number }[] = [];
  let headingPorts: readonly (readonly number[])[] = [];
  function placeHeadings() {
    const plot = canvas.getBoundingClientRect();
    const px = plot.width / canvasWidth;
    if (!canvasWidth || !px || !map.clientWidth) return;
    const leading = (map.getBoundingClientRect().left + map.clientLeft - plot.left) / px;
    const trailing = leading + map.clientWidth / px - unit;
    if (map.hasAttribute("data-horizontal")) {
      columns.forEach(({ heading }, wave) => {
        const band = headingBands[wave];
        if (!band) return;
        const left = Math.max(band.left, leading + unit);
        const width = Math.max(0, Math.min(band.left + band.width, trailing) - left);
        heading.style.left = scale(left);
        heading.style.width = scale(width);
        heading.toggleAttribute("data-occluded", width < band.title);
        heading.toggleAttribute("data-hide-progress", width < band.full);
      });
      return;
    }
    const clearance = 2 * unit;
    columns.forEach(({ heading }, wave) => {
      const band = headingBands[wave];
      if (!band) return;
      // Paths enter the title band vertically. Keep its label in the first
      // visible space between those fixed approach ports, never over the ink.
      const place = (width: number) => {
        const extendedInset = inset - (width - band.title);
        let left = extendedInset >= leading + unit ? extendedInset : Math.max(inset, leading + unit);
        for (const port of headingPorts[wave] ?? []) {
          if (left + width <= port - clearance) break;
          left = Math.max(left, port + clearance);
        }
        return left;
      };
      const fullLeft = place(band.full);
      const fullFits = fullLeft + band.full <= trailing;
      const left = fullFits ? fullLeft : place(band.title);
      heading.style.translate = `${scale(left - inset)} 0`;
      heading.toggleAttribute("data-hide-progress", !fullFits);
      heading.toggleAttribute("data-occluded", left + band.title > trailing);
    });
  }
  let headingScroll = 0;
  map.addEventListener("scroll", () => {
    if (map.scrollLeft === headingScroll) return;
    headingScroll = map.scrollLeft;
    placeHeadings();
  }, { passive: true });

  const compactCardWidth = 36 * unit;
  const expandedCardWidth = 58 * unit;
  const expandedCardHeight = 32 * unit;
  const gap = 4 * unit;
  const verticalGap = 11 * unit;
  const previewGap = 6 * unit;
  const compactHeading = 5 * unit;
  const expandedHeading = 11 * unit;
  const incoming = new Map<number, number>();
  for (const { to } of edges) incoming.set(to, (incoming.get(to) ?? 0) + 1);
  const denseInlet = (id: number) => (incoming.get(id) ?? 0) > 4;
  const compactHeadingHeights = waves.map(wave => compactHeading + (wave.some(node => denseInlet(node.id)) ? 3 * unit : 0));
  const tallest = Math.max(...waves.map(wave => wave.length));
  const lanePitch = Math.min(3 * unit, 16 * unit / Math.max(1, laneCount));
  const laneSize = laneCount * lanePitch;
  const span = (count: number, size: number, gutter: number) => count * (size + gutter) - gutter;
  const compactHeights = new Map<number, ReadonlyMap<number, number>>();
  let measuredUnit = 0;
  let previousLayout = "";

  function measureCompactCards(width: number, px: number) {
    const cached = compactHeights.get(width);
    if (cached) return cached;
    map.removeAttribute("data-horizontal");
    const heights = new Map<number, number>();
    for (const { cards } of columns) for (const { card } of cards) {
      card.style.width = scale(width);
      card.style.height = "";
    }
    for (const { cards } of columns) for (const { node, card } of cards) {
      heights.set(node.id, card.getBoundingClientRect().height / px);
    }
    compactHeights.set(width, heights);
    return heights;
  }

  function fit() {
    if (!map.offsetWidth) return;
    const style = getComputedStyle(map);
    const px = parseFloat(style.getPropertyValue("--s1")) * parseFloat(getComputedStyle(document.documentElement).fontSize) / unit;
    const expanded = map.hasAttribute("data-wide");
    // The inspector can reveal a detail pane without changing the selected
    // card's layout or saved scroll coordinates. Only the visible crop changes.
    const workspaceWidth = expanded ? map.parentElement?.clientWidth ?? map.offsetWidth : map.offsetWidth;
    const availableWidth = Math.floor((workspaceWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)) / px);
    const availableHeight = parseFloat(style.maxBlockSize) / px;
    const layout = `${expanded}:${availableWidth}:${availableHeight}:${px}`;
    if (layout === previousLayout) {
      placeHeadings();
      if (measured && pendingTransitions) {
        const queued = pendingTransitions;
        pendingTransitions = undefined;
        triggerStateTransitions(queued);
      }
      return;
    }
    previousLayout = layout;
    const { scrollLeft, scrollTop } = map;
    if (measuredUnit !== px) {
      measuredUnit = px;
      compactHeights.clear();
    }
    const verticalHeights = measureCompactCards(compactCardWidth, px);
    const compactHeight = Math.max(...verticalHeights.values());
    const verticalWidth = 2 * inset + span(tallest, compactCardWidth, gap);
    const verticalHeight = 2 * inset + (waves.length - 1) * verticalGap + columns.reduce((sum, { cards }, wave) =>
      sum + (compactHeadingHeights[wave] ?? compactHeading) +
        Math.max(...cards.map(({ node }) => verticalHeights.get(node.id) ?? compactHeight)), 0);
    const baseGap = expanded ? verticalGap : previewGap;
    const previewWidth = Math.min(compactCardWidth, Math.floor((availableWidth - span(waves.length, 0, baseGap) - 2 * inset) / waves.length));
    const previewFits = waves.length > 1 && previewWidth >= 33 * unit;
    const horizontalHeights = !expanded && previewFits ? measureCompactCards(previewWidth, px) : verticalHeights;
    const cardHeight = expanded ? expandedCardHeight : Math.max(...horizontalHeights.values());
    const cardWidth = expanded ? expandedCardWidth : previewWidth;
    const headingHeight = expanded ? expandedHeading : compactHeading;
    const horizontalWidth = 2 * inset + span(waves.length, cardWidth, baseGap);
    const horizontalHeight = 2 * inset + headingHeight + laneSize + span(tallest, cardHeight, gap);
    // Compare scroll in viewport lengths. Very short inspectors can't show
    // several cards in either direction; don't let their height dominate.
    const overflow = (width: number, height: number) => Math.max(0, width - availableWidth) / availableWidth +
      Math.max(0, height - availableHeight) / Math.max(availableHeight, 3 * expandedCardHeight);
    const horizontal = waves.length > 1 && (expanded
      ? overflow(horizontalWidth, horizontalHeight) <= overflow(verticalWidth, verticalHeight) + 2 * cardWidth / availableWidth
      : previewFits && horizontalHeight < verticalHeight);
    map.toggleAttribute("data-horizontal", horizontal);
    // On a roomy expanded canvas, use some of the spare space to separate the
    // waves. Keep the bend shoulders fixed so bypasses still clear neighbor cards.
    const extraGap = expanded && horizontal
      ? Math.max(0, Math.min(baseGap, (availableWidth - horizontalWidth) / (waves.length - 1))) : 0;
    const waveGap = horizontal ? baseGap + extraGap : verticalGap;
    const rowWidth = (count: number) => span(count, compactCardWidth, gap);
    const originWidth = rowWidth(Math.min(tallest, 2));
    const offsets = horizontal || verticalWidth <= availableWidth
      ? balancedOffsets(waves, edges, (horizontal ? cardHeight : compactCardWidth) + gap) : undefined;
    const portHeight = expanded ? expandedCardHeight : Math.min(...horizontalHeights.values());
    const firstOffsetLimit = Math.max(0, availableHeight - 2 * inset - headingHeight - laneSize - cardHeight);
    const ports = portOffsets(edges, horizontal ? portHeight : compactCardWidth, unit);
    const boxes = new Map<number, { x: number; y: number; height: number; waveBottom: number }>();
    const headingLefts: number[] = [];
    let compactY = inset;
    for (const [wave, { lane, heading, cards }] of columns.entries()) {
      const waveX = inset + (horizontal ? wave * (cardWidth + waveGap) : 0);
      const waveY = horizontal ? inset : compactY;
      const compactBandHeight = compactHeadingHeights[wave] ?? compactHeading;
      const waveBottom = horizontal ? 0 : waveY + compactBandHeight +
        Math.max(...cards.map(({ node }) => verticalHeights.get(node.id) ?? compactHeight));
      headingLefts.push(waveX);
      heading.style.left = scale(waveX);
      heading.style.top = scale(waveY);
      heading.style.width = horizontal ? scale(cardWidth) : "";
      heading.style.translate = "";
      heading.removeAttribute("data-occluded");
      heading.removeAttribute("data-hide-progress");
      let laneTop = Infinity, laneBottom = 0;
      for (const [index, { node, card }] of cards.entries()) {
        const offset = offsets?.get(node.id) ??
          Math.max(0, (originWidth - rowWidth(cards.length)) / 2) + index * (compactCardWidth + gap);
        const height = horizontal ? (expanded ? cardHeight : horizontalHeights.get(node.id) ?? cardHeight)
          : verticalHeights.get(node.id) ?? compactHeight;
        const x = waveX + (horizontal ? 0 : offset);
        const y = horizontal ? waveY + headingHeight + laneSize + (cardHeight - height) / 2 +
          Math.min(offset, firstOffsetLimit + index * (cardHeight + gap)) : waveY + compactBandHeight;
        boxes.set(node.id, { x, y, height, waveBottom });
        card.style.left = scale(x);
        card.style.top = scale(y);
        card.style.width = scale(horizontal ? cardWidth : compactCardWidth);
        card.style.height = horizontal && expanded ? scale(height) : "";
        laneTop = Math.min(laneTop, y);
        laneBottom = Math.max(laneBottom, y + height);
      }
      if (horizontal) {
        lane.style.left = scale(waveX);
        lane.style.top = scale(laneTop);
        lane.style.width = scale(cardWidth);
        lane.style.height = scale(laneBottom - laneTop);
      } else compactY = waveBottom + waveGap;
    }
    const compactPorts = columns.map((): number[] => []);
    const measuredEdges = new Map<GraphEdge, EdgeGeometry>();
    for (const edge of edges) {
      const from = boxes.get(edge.from), to = boxes.get(edge.to);
      const startPort = ports.start.get(edge), endPort = ports.end.get(edge);
      if (!from || !to || startPort === undefined || endPort === undefined) continue;
      const track = lanes.get(edge);
      let d: string;
      let startX = 0, startY = 0, endX = 0, endY = 0;
      if (horizontal) {
        const x = from.x + cardWidth, y = from.y + startPort + (from.height - portHeight) / 2;
        startX = x; startY = y;
        const end = to.x - unit, top = to.y + endPort + (to.height - portHeight) / 2;
        endX = end; endY = top;
        const middle = (x + end) / 2;
        const shoulder = baseGap - 2 * unit;
        if (track === undefined) d = `M${x} ${y} C${middle} ${y} ${middle} ${top} ${end} ${top}`;
        else {
          const lane = inset + headingHeight + (track + .5) * lanePitch;
          const bend = Math.min(gap, shoulder / 2);
          d = `M${x} ${y} C${x + bend} ${y} ${x + shoulder - bend} ${lane} ${x + shoulder} ${lane}` +
            ` H${end - shoulder} C${end - shoulder + bend} ${lane} ${end - bend} ${top} ${end} ${top}`;
        }
      } else {
        const x = from.x + startPort, y = from.y + from.height;
        startX = x; startY = y;
        const end = to.y - unit, left = to.x + endPort;
        endX = left; endY = end;
        const compactBandHeight = compactHeadingHeights[edge.destination.wave] ?? compactHeading;
        const approach = end - compactBandHeight;
        const enter = to.y - compactBandHeight - waveGap;
        const middle = (enter + approach) / 2;
        // A dense fan-in runs through a narrower corridor across the heading
        // row, then fans into its full set of arrow ports below the text.
        const center = to.x + compactCardWidth / 2;
        const headingPort = denseInlet(edge.to) ? center + (left - center) / 2 : left;
        const split = to.y - compactBandHeight + 4 * unit;
        const tail = headingPort === left ? ` V${end}`
          : ` V${split} C${headingPort} ${split + unit} ${left} ${end - 2 * unit} ${left} ${end - unit} V${end}`;
        // The gutter and adjacent sources use the same y curve, in port
        // order, before entering the reserved vertical approach band.
        const inlet = (origin: number) => ` C${origin} ${middle} ${headingPort} ${middle} ${headingPort} ${approach}${tail}`;
        compactPorts[edge.destination.wave]?.push(headingPort);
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
      measuredEdges.set(edge, { d, startX, startY, endX, endY });
      edge.path.setAttribute("d", d);
    }
    measured = { horizontal, edges: measuredEdges };
    syncPersistentRoutes();
    if (activePointerFx.length) updateActiveFxGeometry(activePointerFx, measured);
    if (activeTransitionFx.length) updateActiveFxGeometry(activeTransitionFx, measured);
    const width = horizontal ? 2 * inset + span(waves.length, cardWidth, waveGap) : verticalWidth;
    const height = horizontal ? horizontalHeight : verticalHeight;
    canvas.style.width = scale(width);
    canvas.style.height = scale(height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    canvasWidth = width;
    headingPorts = compactPorts.map(ports => ports.sort((a, b) => a - b));
    headingBands = columns.map(({ heading, index, progress }, wave) => {
      const style = getComputedStyle(heading);
      const padding = (parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) / px;
      const title = Math.ceil(index.getBoundingClientRect().width / px + padding);
      const full = expanded ? title + Math.ceil(progress.getBoundingClientRect().width / px + parseFloat(style.columnGap) / px) : title;
      return { left: headingLefts[wave] ?? inset, width: cardWidth, title, full };
    });
    map.scrollTo({ left: scrollLeft, top: scrollTop, behavior: "instant" });
    headingScroll = map.scrollLeft;
    placeHeadings();
    if (pendingTransitions) {
      const queued = pendingTransitions;
      pendingTransitions = undefined;
      triggerStateTransitions(queued);
    }
  }

  const size = new ResizeObserver(fit);
  size.observe(map);
  return {
    map, highlightEdges, triggerOpenSweep, triggerRouteTrace, triggerStateTransitions,
    clearPointerFeedback, clearFeedback, fitCompact: fit,
    setWide: (wide: boolean) => {
      map.toggleAttribute("data-wide", wide);
      fit();
    },
  };
}
