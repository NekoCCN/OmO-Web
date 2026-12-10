import { genuiV2InitialFormState } from "./web-genui-v2.mjs";
import { genuiV2Limits } from "./web-genui-v2-schema.mjs";

const encoder = new TextEncoder();
const cutoff = "\n\n[More data in the GenUI card]";
const display = value => Array.isArray(value) ? value.join(", ") || "—" : value === undefined || value === "" ? "—" : String(value);

function* blockText(blocks, state) {
  // The fallback is a static inventory, including all tabs and conditional content.
  for (const block of blocks) {
    switch (block.type) {
      case "text": yield block.text; break;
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
      case "comparison": yield [block.title, ["Feature", ...block.options].join(" | "),
        ...block.features.map(feature => [feature.label, ...feature.values].join(" | "))].join("\n"); break;
      case "timeline": yield [block.title, ...block.items.map(item =>
        `${item.label}${item.status ? ` [${item.status}]` : ""}${item.detail ? ` — ${item.detail}` : ""}`)].join("\n"); break;
      case "group":
      case "section": yield block.title; yield* blockText(block.blocks, state); break;
      case "tabs":
        for (const tab of block.tabs) { yield tab.label; yield* blockText(tab.blocks, state); }
        break;
      case "form": yield [block.title, ...block.fields.map(field => {
        const selected = value => field.options?.find(option => option.value === value)?.label ?? value;
        const suggested = Array.isArray(field.default) ? field.default.map(selected) : selected(field.default);
        const choices = field.options ? ` (${field.options.map(option => option.label).join(", ")})` : "";
        return `${field.label}${field.required ? " *" : ""}: ${display(suggested)}${choices}`;
      }), block.submitLabel].join("\n"); break;
      case "preview": yield `${block.label}: ${display(state[block.fieldId])}`; break;
    }
  }
}

export function genuiV2Fallback(surface) {
  const text = [surface.title, surface.summary, ...blockText(surface.blocks, genuiV2InitialFormState(surface))].join("\n\n");
  const bytes = encoder.encode(text);
  return bytes.length <= genuiV2Limits.bytes ? text :
    // A streaming decode leaves a partial final code point out instead of inserting U+FFFD.
    new TextDecoder().decode(bytes.subarray(0, genuiV2Limits.bytes - encoder.encode(cutoff).length), { stream: true }).trimEnd() + cutoff;
}
