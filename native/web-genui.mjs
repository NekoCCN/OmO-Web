import { genuiParameters, parseGenuiSurface } from "./web-genui-schema.mjs";
import { genuiV2Fallback } from "./web-genui-v2-fallback.mjs";

export default function (pi) {
  pi.registerTool({
    name: "render_genui",
    label: "Render GenUI",
    description: "Present a declarative surface in the Web conversation. Version 1 supports text, table, progress and choices. Version 2 adds charts, metrics, comparisons, timelines, nested groups, sections, tabs, text-only code/diff, forms and field previews. Use plain text, no links or markup in v2. Choices and explicit form submission only add text to the draft, never send. Use a declared form field ID for visibility, previews and exact table filters. The full JSON input must be at most 16 KiB (UTF-8).",
    promptSnippet: "Present a bounded, declarative Web result with a readable text fallback",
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
