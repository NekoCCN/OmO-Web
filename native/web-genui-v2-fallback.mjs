import { genuiV2InitialFormState } from "./web-genui-v2.mjs";
import { genuiV2Limits } from "./web-genui-v2-schema.mjs";

const encoder = new TextEncoder();
const cutoff = "\n\n[More data in the GenUI card]";
const display = value => Array.isArray(value) ? value.join(", ") || "—" : value === undefined || value === "" ? "—" : String(value);
const entry = item => `${item.label}${item.detail ? ` — ${item.detail}` : ""}`;
const teachingTypes = new Set(["math", "derivation", "flowchart", "algorithm-trace", "quiz", "flashcard"]);

function hasTeaching(blocks) {
  return blocks.some(block => teachingTypes.has(block.type) || (block.blocks && hasTeaching(block.blocks)) ||
    (block.type === "tabs" && block.tabs.some(tab => hasTeaching(tab.blocks))) ||
    (block.type === "columns" && block.columns.some(column => hasTeaching(column.blocks))));
}

function* blockText(blocks, state) {
  // The fallback is a static inventory, including all tabs and conditional content.
  for (const block of blocks) {
    switch (block.type) {
      case "text": yield block.text; break;
      case "callout": yield `[${block.tone}] ${block.title}\n${block.text}`; break;
      case "facts": yield [block.title, ...block.items.map(item => `${item.label}: ${item.value}`)].join("\n"); break;
      case "ranked-list": yield [block.title, ...block.items.map((item, i) =>
        `${i + 1}. ${entry(item)}${item.score === undefined ? "" : ` (${item.score})`}`)].join("\n"); break;
      case "stepper": yield [block.title, ...block.steps.map((item, i) =>
        `${i + 1}. ${entry(item)} [${i === block.current ? "current" : i < block.current ? "complete" : "upcoming"}]`)].join("\n"); break;
      case "checklist": yield [block.title, ...block.items.map(item => `[${item.checked ? "x" : " "}] ${entry(item)}`)].join("\n"); break;
      case "kanban": yield [block.title, ...block.lanes.flatMap(lane => [`${lane.title} (${lane.items.length})`,
        ...lane.items.map(entry)])].join("\n"); break;
      case "schedule": yield [block.title, ...block.items.map(item =>
        `${item.date}${item.time ? ` ${item.time}` : ""}: ${entry(item)}`)].join("\n"); break;
      case "quote": yield [block.text, block.attribution ? `— ${block.attribution}` : ""].filter(Boolean).join("\n"); break;
      case "columns":
        for (const column of block.columns) { if (column.title) yield column.title; yield* blockText(column.blocks, state); }
        break;
      case "code":
      case "diff": yield [block.title, block.text].filter(Boolean).join("\n"); break;
      case "table": yield [block.columns.join(" | "), ...block.rows.map((row, index) =>
        row.join(" | ") + (block.rowDetails?.[index] ? ` — ${block.rowDetails[index]}` : ""))].join("\n"); break;
      case "progress": yield `${block.label}: ${block.value} / ${block.max}`; break;
      case "choices": yield [block.label, ...block.options.map((option, index) => `${index + 1}. ${option}`)].join("\n"); break;
      case "metrics": yield block.items.map(item => `${item.label}: ${item.value}${item.detail ? ` — ${item.detail}` : ""}`).join("\n"); break;
      case "chart":
        yield [block.title, ...block.series.map(series => `${series.label}: ` + series.values.map((value, index) =>
          block.chart === "scatter" ? `(${value.join(", ")})` : `${block.categories[index]} ${value}`).join("; "))].join("\n");
        break;
      case "donut": yield [block.title, ...block.items.map(item => `${item.label}: ${item.value}`)].join("\n"); break;
      case "heatmap": yield [block.title, block.columns.join(" | "), ...block.rows.map(row =>
        [row.label, ...row.values].join(" | "))].join("\n"); break;
      case "score-matrix": yield [`${block.title} (max ${block.max})`, block.columns.join(" | "), ...block.rows.map(row =>
        [row.label, ...row.values].join(" | "))].join("\n"); break;
      case "histogram": yield [block.title, ...block.bins.map(bin => `${bin.from}–${bin.to}: ${bin.count}`)].join("\n"); break;
      case "range": yield [block.title, ...block.items.map(item => `${item.label}: ${item.value} (${item.low}–${item.high})`)].join("\n"); break;
      case "gauge": yield `${block.title}: ${block.value}${block.unit ? ` ${block.unit}` : ""} (${block.min}–${block.max})`; break;
      case "comparison": yield [block.title, ["Feature", ...block.options].join(" | "),
        ...block.features.map(feature => [feature.label, ...feature.values].join(" | "))].join("\n"); break;
      case "timeline": yield [block.title, ...block.items.map(item =>
        `${item.label}${item.status ? ` [${item.status}]` : ""}${item.detail ? ` — ${item.detail}` : ""}`)].join("\n"); break;
      case "group":
      case "section": yield block.title; yield* blockText(block.blocks, state); break;
      case "tabs":
        for (const tab of block.tabs) { yield tab.label; yield* blockText(tab.blocks, state); }
        break;
      case "math": yield [block.title, block.latex, block.explanation].filter(Boolean).join("\n"); break;
      case "derivation": yield [block.title, ...block.steps.flatMap((step, index) =>
        [`${index + 1}. ${step.label}`, step.latex, step.explanation])].join("\n"); break;
      case "flowchart": yield [block.title, ...block.nodes.map(node => `${node.id} [${node.kind}] — ${entry(node)}`),
        ...block.edges.map(edge => `${edge.from} → ${edge.to}${edge.label ? ` (${edge.label})` : ""}`)].join("\n"); break;
      case "algorithm-trace": yield [block.title, ...block.pseudocode.map((line, index) => `${index + 1}. ${line}`),
        ...block.frames.flatMap((frame, index) => [`${index + 1}. ${frame.label} (line ${frame.line})`,
          ...frame.state.map(item => `${item.label}: ${Array.isArray(item.value) ? `[${item.value.map(value => JSON.stringify(value)).join(", ")}]` : JSON.stringify(item.value)}`),
          frame.explanation])].join("\n"); break;
      case "quiz": yield [block.title, block.question, ...block.options.map((option, index) => `${index + 1}. ${option.label}`),
        `Answer: ${block.options.find(option => option.id === block.answerId)?.label}`, block.explanation].join("\n"); break;
      case "flashcard": yield [block.title, block.prompt, `Answer: ${block.answer}`].join("\n"); break;
      case "form": yield [block.title, ...block.fields.map(field => {
        const selected = value => field.options?.find(option => option.value === value)?.label ?? value;
        const suggested = Array.isArray(field.default) ? field.default.map(selected) : selected(field.default);
        const choices = field.options ? ` (${field.options.map(option => option.label).join(", ")})` : "";
        return `${field.label}${field.required ? " *" : ""}: ${display(suggested)}${choices}`;
      }), block.previewOnly ? "[Preview only]" : block.submitLabel].join("\n"); break;
      case "preview": yield `${block.label}: ${display(state[block.fieldId])}`; break;
    }
  }
}

export function genuiV2Fallback(surface) {
  const text = [surface.title, surface.summary, ...blockText(surface.blocks, genuiV2InitialFormState(surface))].join("\n\n");
  const bytes = encoder.encode(text);
  if (bytes.length <= genuiV2Limits.bytes) return text;
  // When text expansion exceeds the wire budget, retain every teaching field in the bounded declaration instead of truncating.
  if (hasTeaching(surface.blocks)) {
    const pretty = JSON.stringify(surface, null, 2);
    return encoder.encode(pretty).length <= genuiV2Limits.bytes ? pretty : JSON.stringify(surface);
  }
  // A streaming decode leaves a partial final code point out instead of inserting U+FFFD.
  return new TextDecoder().decode(bytes.subarray(0, genuiV2Limits.bytes - encoder.encode(cutoff).length), { stream: true }).trimEnd() + cutoff;
}
