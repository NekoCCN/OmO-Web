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
  | (Field<"number", number> & Range<number> & { readonly step?: number })
  | (Field<"date", string> & Range<string>)
  | (Field<"select", string> & Options)
  | (Field<"multiselect", readonly string[]> & Options)
  | Field<"toggle", boolean>
  | (Field<"slider", number> & { readonly min: number; readonly max: number; readonly step?: number });

type WithBlocks = { readonly blocks: readonly GenuiV2Block[] };
type Series<T> = readonly { readonly label: string; readonly values: readonly T[] }[];
export type GenuiV2Block = {
  readonly id?: string;
  readonly visibleWhen?: GenuiV2Condition;
} & (
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[];
      readonly rowDetails?: readonly string[]; readonly searchable?: boolean; readonly sortable?: boolean;
      readonly filter?: { readonly fieldId: string; readonly column: number } }
  | { readonly type: "progress"; readonly label: string; readonly value: number; readonly max: number }
  | { readonly type: "choices"; readonly label: string; readonly options: readonly string[] }
  | { readonly type: "metrics"; readonly items: readonly { readonly label: string; readonly value: string | number; readonly detail?: string }[] }
  | ({ readonly type: "chart"; readonly title: string } & (
      | { readonly chart: "bar" | "line"; readonly categories: readonly string[]; readonly series: Series<number> }
      | { readonly chart: "scatter"; readonly series: Series<readonly [number, number]> }
    ))
  | { readonly type: "comparison"; readonly title: string; readonly options: readonly string[];
      readonly features: readonly { readonly label: string; readonly values: readonly string[] }[] }
  | { readonly type: "timeline"; readonly title: string; readonly items: readonly {
      readonly label: string; readonly detail?: string; readonly status?: "pending" | "active" | "done" | "error";
    }[] }
  | ({ readonly type: "group"; readonly title: string } & WithBlocks)
  | ({ readonly type: "section"; readonly id: string; readonly title: string; readonly defaultOpen?: boolean } & WithBlocks)
  | { readonly type: "tabs"; readonly id: string; readonly defaultTab?: string;
      readonly tabs: readonly ({ readonly id: string; readonly label: string } & WithBlocks)[] }
  | { readonly type: "code"; readonly title?: string; readonly text: string }
  | { readonly type: "diff"; readonly title?: string; readonly text: string }
  | { readonly type: "form"; readonly id: string; readonly title: string; readonly submitLabel: string; readonly fields: readonly GenuiV2Field[] }
  | { readonly type: "preview"; readonly fieldId: string; readonly label: string }
);

export type GenuiV2Surface = { readonly version: 2; readonly title: string; readonly summary: string } & WithBlocks;

export function parseGenuiV2Surface(input: unknown): GenuiV2Surface | undefined;
export function genuiV2InitialFormState(surface: GenuiV2Surface): GenuiV2FormState;
export function parseGenuiV2FormState(surface: GenuiV2Surface, input: unknown): GenuiV2FormState | undefined;
export function matchesGenuiV2Condition(condition: GenuiV2Condition, state: GenuiV2FormState): boolean;
