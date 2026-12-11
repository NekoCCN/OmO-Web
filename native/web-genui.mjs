import { genuiParameters, parseGenuiSurface } from "./web-genui-schema.mjs";
import { genuiV2Fallback } from "./web-genui-v2-fallback.mjs";

export default function (pi) {
  pi.registerTool({
    name: "render_genui",
    label: "Render GenUI",
    description: [
      "Render a responsive, interactive result in the current Web conversation. Prefer version 2; version 1 only supports text, table, progress and choices. Every block needs type and its own fields. Use plain text except in explicit math fields.",
      'For text use text; for table use columns and rows; for progress use label, value and max; for choices use label and options. Bar chart example: {"type":"chart","chart":"bar","title":"Counts","categories":["A","B"],"series":[{"label":"Count","values":[2,3]}]}. Use the required key "chart" (not "chartType") with value "bar", "line" or "area" for these charts.',
      "A group uses title and blocks; a section also requires id. Columns use columns:[{blocks}]; tabs use id and tabs:[{id,label,blocks}]. Maximum four block levels including the root blocks.",
      "For a preview-only form use id, title, previewOnly:true and fields:[{type,id,label}]; a draft form uses submitLabel instead of previewOnly. Use a declared field ID for visibility, previews and table filters. Choices and draft forms may fill the draft, never send.",
      "Maximum full JSON input: 16 KiB (UTF-8). Invalid block fields are rejected by the renderer.",
    ].join(" "),
    promptSnippet: "Prefer for visual explanations, comparisons, workflow updates, and interactive choices in Web replies",
    promptGuidelines: [
      "Prefer render_genui early in a Web reply when a structured view would help the user learn, compare, inspect, or decide. Offer it proactively for data, comparisons, progress, review checklists, and draft parameters instead of waiting for an explicit GenUI request.",
      "Use render_genui for teaching or professional explanations when a formula, worked derivation, algorithm trace, system flow, or practice interaction makes the reasoning easier to follow. Prefer one coherent, focused surface with exact values and useful controls over many decorative blocks.",
      "Keep brief answers in prose when a card adds no value. Respect requests for plain text; do not duplicate the entire card in the reply. A card never sends a message or executes code, and hypothetical data must be labeled.",
    ],
    parameters: genuiParameters,
    async execute(_id, params) {
      const genui = parseGenuiSurface(params);
      if (!genui) throw new Error("Invalid GenUI surface. Use version 1 or 2, only documented fields, and keep the JSON input within 16 KiB.");
      if (genui.version === 2) return { content: [{ type: "text", text: genuiV2Fallback(genui) }], details: { genui } };
      const blocks = genui.blocks.map(block => {
        switch (block.type) {
          case "text": return block.text;
          case "table": return [block.columns, ...block.rows].map(row => row.join(" | ")).join("\n");
          case "progress": return `${block.label}: ${block.value} / ${block.max}`;
          case "choices": return [block.label, ...block.options.map((option, index) => `${index + 1}. ${option}`)].join("\n");
        }
      });
      return { content: [{ type: "text", text: [genui.title, genui.summary, ...blocks].join("\n\n") }], details: { genui } };
    },
  });
}
