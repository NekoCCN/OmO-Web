export type GenuiV2Scalar = string | number | boolean;
export type GenuiV2FieldValue = GenuiV2Scalar | readonly string[];
export type GenuiV2FormState = Readonly<Partial<Record<string, GenuiV2FieldValue>>>;

export type GenuiV2Condition = {
  readonly fieldId: string;
  readonly op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
  readonly value: GenuiV2Scalar;
};

type Field<T extends string, V> = {
  readonly type: T; readonly id: string; readonly label: string; readonly required?: boolean; readonly default?: V;
};
type Range<V> = { readonly min?: V; readonly max?: V };
type Options = { readonly options: readonly { readonly value: string; readonly label: string }[] };
export type GenuiV2Field =
  | Field<"text", string>
  | Field<"textarea", string>
  | (Field<"number", number> & Range<number> & { readonly step?: number })
  | (Field<"date", string> & Range<string>)
  | (Field<"time", string> & Range<string>)
  | (Field<"select", string> & Options)
  | (Field<"radio", string> & Options)
  | (Field<"rating", number> & { readonly max: number })
  | (Field<"multiselect", readonly string[]> & Options)
  | Field<"toggle", boolean>
  | (Field<"slider", number> & { readonly min: number; readonly max: number; readonly step?: number });

type WithBlocks = { readonly blocks: readonly GenuiV2Block[] };
type Series<T> = readonly { readonly label: string; readonly values: readonly T[] }[];
type Entry = { readonly label: string; readonly detail?: string };
type AtlasItem = Required<Entry>;
type Pair = { readonly left: string; readonly right: string };
type Weight = { readonly label: string; readonly value: number };
type AtlasBlock = { readonly title: string } & (
  | { readonly type: "tree"; readonly nodes: readonly (AtlasItem & { readonly depth: number })[] }
  | { readonly type: "layers"; readonly items: readonly AtlasItem[] }
  | { readonly type: "cycle"; readonly items: readonly AtlasItem[] }
  | { readonly type: "cause-effect"; readonly effect: string; readonly causes: readonly AtlasItem[] }
  | { readonly type: "analogy"; readonly source: string; readonly target: string; readonly pairs: readonly Pair[]; readonly limit: string }
  | { readonly type: "venn"; readonly left: string; readonly right: string; readonly leftOnly: readonly string[]; readonly both: readonly string[]; readonly rightOnly: readonly string[] }
  | { readonly type: "cover"; readonly eyebrow: string; readonly subtitle: string; readonly theme: "ocean" | "forest" | "ember" }
  | { readonly type: "palette"; readonly colors: readonly { readonly label: string; readonly hex: string }[] }
  | { readonly type: "specimen"; readonly sample: string; readonly caption: string; readonly face: "serif" | "sans" | "mono" }
  | { readonly type: "poster"; readonly value: string; readonly unit: string; readonly caption: string }
  | { readonly type: "gallery"; readonly items: readonly (AtlasItem & { readonly motif: "orbit" | "wave" | "grid" | "peak" })[] }
  | { readonly type: "verse"; readonly lines: readonly string[]; readonly credit: string }
  | { readonly type: "cloze"; readonly before: string; readonly after: string; readonly answer: string; readonly hint: string; readonly explanation: string }
  | { readonly type: "ordering"; readonly items: readonly string[]; readonly explanation: string }
  | { readonly type: "matching"; readonly pairs: readonly Pair[]; readonly explanation: string }
  | { readonly type: "misconception"; readonly claim: string; readonly correction: string; readonly reason: string }
  | { readonly type: "worked-example"; readonly problem: string; readonly steps: readonly AtlasItem[]; readonly result: string }
  | { readonly type: "glossary"; readonly items: readonly (AtlasItem & { readonly example: string })[] }
  | { readonly type: "number-line"; readonly min: number; readonly max: number; readonly points: readonly Weight[] }
  | { readonly type: "fraction"; readonly numerator: number; readonly denominator: number; readonly caption: string }
  | { readonly type: "coordinate"; readonly points: readonly { readonly label: string; readonly x: number; readonly y: number }[] }
  | { readonly type: "bitfield"; readonly fields: readonly (AtlasItem & { readonly bits: string })[] }
  | { readonly type: "waveform"; readonly signals: readonly { readonly label: string; readonly bits: string }[] }
  | { readonly type: "balance"; readonly left: readonly Weight[]; readonly right: readonly Weight[]; readonly caption: string }
);
export type GenuiV2Block = {
  readonly id?: string;
  readonly visibleWhen?: GenuiV2Condition;
} & (
  | AtlasBlock
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "callout"; readonly title: string; readonly text: string; readonly tone: "info" | "success" | "warning" | "error" }
  | { readonly type: "facts"; readonly title: string; readonly items: readonly { readonly label: string; readonly value: string | number }[] }
  | { readonly type: "ranked-list"; readonly title: string; readonly items: readonly (Entry & { readonly score?: number })[] }
  | { readonly type: "stepper"; readonly title: string; readonly current: number; readonly steps: readonly Entry[] }
  | { readonly type: "checklist"; readonly title: string; readonly items: readonly (Entry & { readonly id: string; readonly checked?: boolean })[] }
  | { readonly type: "kanban"; readonly title: string; readonly lanes: readonly { readonly title: string; readonly items: readonly Entry[] }[] }
  | { readonly type: "schedule"; readonly title: string; readonly items: readonly (Entry & { readonly date: string; readonly time?: string })[] }
  | { readonly type: "columns"; readonly columns: readonly (WithBlocks & { readonly title?: string })[] }
  | { readonly type: "quote"; readonly text: string; readonly attribution?: string }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[];
      readonly rowDetails?: readonly string[]; readonly searchable?: boolean; readonly sortable?: boolean;
      readonly filter?: { readonly fieldId: string; readonly column: number } }
  | { readonly type: "progress"; readonly label: string; readonly value: number; readonly max: number }
  | { readonly type: "choices"; readonly label: string; readonly options: readonly string[] }
  | { readonly type: "metrics"; readonly items: readonly { readonly label: string; readonly value: string | number; readonly detail?: string }[] }
  | ({ readonly type: "chart"; readonly title: string } & (
      | { readonly chart: "bar" | "line" | "area" | "stacked-bar"; readonly categories: readonly string[]; readonly series: Series<number> }
      | { readonly chart: "scatter"; readonly series: Series<readonly [number, number]> }
    ))
  | { readonly type: "donut"; readonly title: string; readonly items: readonly { readonly label: string; readonly value: number }[] }
  | { readonly type: "heatmap"; readonly title: string; readonly columns: readonly string[];
      readonly rows: readonly { readonly label: string; readonly values: readonly number[] }[] }
  | { readonly type: "score-matrix"; readonly title: string; readonly max: number; readonly columns: readonly string[];
      readonly rows: readonly { readonly label: string; readonly values: readonly number[] }[] }
  | { readonly type: "histogram"; readonly title: string;
      readonly bins: readonly { readonly from: number; readonly to: number; readonly count: number }[] }
  | { readonly type: "range"; readonly title: string;
      readonly items: readonly { readonly label: string; readonly low: number; readonly value: number; readonly high: number }[] }
  | { readonly type: "gauge"; readonly title: string; readonly min: number; readonly max: number; readonly value: number; readonly unit?: string }
  | { readonly type: "comparison"; readonly title: string; readonly options: readonly string[];
      readonly features: readonly { readonly label: string; readonly values: readonly string[] }[] }
  | { readonly type: "timeline"; readonly title: string; readonly items: readonly {
      readonly label: string; readonly detail?: string; readonly status?: "pending" | "active" | "done" | "error";
    }[] }
  | ({ readonly type: "group"; readonly title: string } & WithBlocks)
  | ({ readonly type: "section"; readonly id: string; readonly title: string; readonly defaultOpen?: boolean } & WithBlocks)
  | { readonly type: "tabs"; readonly id: string; readonly defaultTab?: string;
      readonly tabs: readonly ({ readonly id: string; readonly label: string } & WithBlocks)[] }
  | { readonly type: "math"; readonly title: string; readonly latex: string; readonly explanation?: string }
  | { readonly type: "derivation"; readonly id: string; readonly title: string;
      readonly steps: readonly { readonly label: string; readonly latex: string; readonly explanation: string }[] }
  | { readonly type: "flowchart"; readonly id: string; readonly title: string;
      readonly nodes: readonly (Entry & { readonly id: string; readonly kind: "start" | "process" | "decision" | "end" })[];
      readonly edges: readonly { readonly from: string; readonly to: string; readonly label?: string }[] }
  | { readonly type: "algorithm-trace"; readonly id: string; readonly title: string; readonly pseudocode: readonly string[];
      readonly frames: readonly { readonly label: string; readonly line: number; readonly explanation: string;
        readonly state: readonly { readonly label: string; readonly value: GenuiV2Scalar | readonly GenuiV2Scalar[] }[] }[] }
  | { readonly type: "quiz"; readonly id: string; readonly title: string; readonly question: string; readonly explanation: string;
      readonly options: readonly { readonly id: string; readonly label: string }[]; readonly answerId: string }
  | { readonly type: "flashcard"; readonly id: string; readonly title: string; readonly prompt: string; readonly answer: string }
  | { readonly type: "sequence"; readonly id: string; readonly title: string; readonly participants: readonly string[];
      readonly steps: readonly { readonly from: string; readonly to: string; readonly label: string; readonly explanation: string }[] }
  | { readonly type: "snapshot"; readonly id: string; readonly title: string; readonly labels: readonly string[];
      readonly frames: readonly { readonly label: string; readonly values: readonly string[]; readonly active: readonly number[]; readonly explanation: string }[] }
  | { readonly type: "experiment"; readonly id: string; readonly title: string; readonly parameter: string; readonly outputs: readonly string[];
      readonly samples: readonly { readonly input: number; readonly values: readonly number[]; readonly explanation: string }[] }
  | { readonly type: "code"; readonly title?: string; readonly text: string }
  | { readonly type: "diff"; readonly title?: string; readonly text: string }
  | ({ readonly type: "form"; readonly id: string; readonly title: string; readonly fields: readonly GenuiV2Field[] } & (
      | { readonly submitLabel: string; readonly previewOnly?: never }
      | { readonly previewOnly: true; readonly submitLabel?: never }
    ))
  | { readonly type: "preview"; readonly fieldId: string; readonly label: string }
);

export type GenuiV2Surface = { readonly version: 2; readonly title: string; readonly summary: string } & WithBlocks;

export function parseGenuiV2Surface(input: unknown): GenuiV2Surface | undefined;
export function genuiV2InitialFormState(surface: GenuiV2Surface): GenuiV2FormState;
export function parseGenuiV2FormState(surface: GenuiV2Surface, input: unknown): GenuiV2FormState | undefined;
export function matchesGenuiV2Condition(condition: GenuiV2Condition, state: GenuiV2FormState): boolean;
