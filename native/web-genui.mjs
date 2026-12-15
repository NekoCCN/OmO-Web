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
      "Teaching blocks require title and a unique ASCII id starting with a letter (optional for math). Use math: latex (bare, no delimiters); derivation: steps:[{label,latex,explanation}]; algorithm-trace: pseudocode:string[], frames:[{label,line (1-based),state:[{label,value}],explanation}].",
      "sequence: participants (2–6 distinct names), steps:[{from,to,label,explanation}] using those exact names. snapshot: labels:string[], frames:[{label,values:string[],active:number[],explanation}] with one value per label and zero-based active indexes. experiment: parameter, outputs:string[], samples:[{input:number,values:number[],explanation}] with 2–24 increasing inputs and one value per output. Samples are discrete, never computed by the UI.",
      "flowchart: nodes:[{id,label,kind}], edges:[{from,to,label}] with one start, reachable process/decision/end nodes and distinct labeled decision branches. quiz: question, options:[{id,label}], answerId, explanation. flashcard: prompt, answer.",
      "For a preview-only form use id, title, previewOnly:true and fields:[{type,id,label}]; a draft form uses submitLabel instead of previewOnly. Use a declared field ID for visibility, previews and table filters. Choices and draft forms may fill the draft, never send.",
      "Maximum full JSON input: 16 KiB (UTF-8). Invalid block fields are rejected by the renderer.",
      "More v2 blocks (all need title; id optional). Relations: tree nodes:[{label,depth,detail}] single root at 0; layers or cycle items:[{label,detail}]; cause-effect effect,causes:[{label,detail}]; analogy source,target,pairs:[{left,right}],limit; venn left,right,leftOnly,both,rightOnly (three disjoint string lists).",
      "Visuals: cover eyebrow,subtitle,theme(ocean/forest/ember); palette colors:[{label,hex:'#RRGGBB'}]; specimen sample,caption,face(serif/sans/mono); poster value,unit,caption (strings); gallery items:[{label,detail,motif(orbit/wave/grid/peak)}]; verse lines:string[],credit.",
      "Practice: cloze before,after,answer,hint,explanation; ordering items:string[] in correct order,explanation; matching pairs:[{left,right}],explanation; misconception claim,correction,reason; worked-example problem,steps:[{label,detail}],result; glossary items:[{label,detail,example}].",
      "Diagrams: number-line min,max,points:[{label,value}]; fraction numerator,denominator,caption (0≤n≤d≤36); coordinate points:[{label,x,y}]; bitfield fields:[{label,bits,detail}] max 64 bits; waveform signals:[{label,bits}] equal 2–24 binary digits; balance left,right (each [{label,value}] positive),caption.",
    ].join(" "),
    promptSnippet: "Prefer inline genui Markdown fences in Web explanations; this tool is an alternative for standalone cards",
    promptGuidelines: [
      'In Web replies prefer embedding GenUI directly between paragraphs, without calling a tool. On its own line write ```genui then a newline, a valid JSON object matching the render_genui parameters, then a newline and ``` alone. Example body: {"version":2,"title":"One quarter","summary":"One part out of four.","blocks":[{"type":"fraction","title":"Equal parts","numerator":1,"denominator":4,"caption":"25%"}]}. Never wrap it in another fence. Use json instead to show source. Use render_genui for a standalone tool card when useful, not both for the same content.',
      "Proactively include a focused inline visual for substantive explanations, teaching, design, comparisons or decisions whenever it helps, even when not requested. Introduce the idea, place the visual where it matters, then interpret it. Prefer 1–2 cards; at most 4 per text part, 16 KiB each. Use layers/tree for structure, analogy or cause-effect for why, sequence for messages, snapshot or algorithm-trace for changes, waveform for timing, experiment for supplied samples. Use cover, palette or gallery when presentation itself matters. Use practice only when it helps.",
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
