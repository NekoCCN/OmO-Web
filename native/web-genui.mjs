import { genuiParameters, parseGenuiSurface } from "./web-genui-schema.mjs";

export default function (pi) {
  pi.registerTool({
    name: "render_genui",
    label: "Render GenUI",
    description: "Present a small declarative surface in the Web conversation with a title, summary, and text, table, progress, or choice blocks. Use for structured content the user benefits from seeing. Use plain text in every field; choices only suggest a reply, never perform an action. The full JSON input must be at most 16 KiB (UTF-8).",
    promptSnippet: "Present a bounded, declarative Web result with a readable text fallback",
    parameters: genuiParameters,
    async execute(_id, params) {
      const genui = parseGenuiSurface(params);
      if (!genui) throw new Error("Invalid GenUI surface. Use version 1, only documented fields, and keep the JSON input within 16 KiB.");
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
