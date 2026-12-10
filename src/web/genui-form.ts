import { el, field, option } from "./dom.ts";
import { tr, uiLocale } from "./locale.ts";
import type { GenuiV2Block, GenuiV2Field, GenuiV2FieldValue } from "./genui-schema.ts";
import { genuiV2Limits } from "./genui-schema.ts";
import type { GenuiState } from "./genui-state.ts";

const format = new Intl.NumberFormat(uiLocale, { maximumSignificantDigits: 15 });
const missing = tr("未填写", "Not set");

export function genuiFieldLabel(spec: GenuiV2Field, value: GenuiV2FieldValue | undefined): string {
  if (typeof value === "boolean") return value ? tr("是", "Yes") : tr("否", "No");
  if (spec.type === "select" || spec.type === "radio") return spec.options.find(option => option.value === value)?.label ?? missing;
  if (spec.type === "multiselect") {
    const labels = spec.options.filter(option => Array.isArray(value) && value.includes(option.value)).map(option => option.label);
    return labels.length ? labels.join(tr("、", ", ")) : missing;
  }
  return typeof value === "number" ? format.format(value) : typeof value === "string" && value ? value : missing;
}

function requiredMark(label: Element | null, required: boolean | undefined): void {
  if (!required || !label) return;
  const mark = el("span", "", " *");
  mark.setAttribute("aria-hidden", "true");
  label.append(mark);
}

function fieldView(spec: GenuiV2Field, id: string, initial: GenuiV2FieldValue | undefined) {
  if (spec.type === "multiselect" || spec.type === "radio" || spec.type === "rating") {
    const node = el("fieldset", "genui-checklist");
    if (spec.type === "rating") node.classList.add("genui-rating");
    const legend = el("legend", "plain", spec.label);
    requiredMark(legend, spec.required);
    node.append(legend);
    const options = spec.type === "rating" ? Array.from({ length: spec.max }, (_, index) => ({
      value: String(index + 1), label: format.format(index + 1),
    })) : spec.options;
    const inputs = options.map((item, index) => {
      const input = el("input");
      input.id = `${id}-${index}`;
      input.type = spec.type === "multiselect" ? "checkbox" : "radio";
      input.name = spec.type === "multiselect" ? spec.id : id;
      input.value = item.value;
      input.checked = spec.type === "multiselect" ? Array.isArray(initial) && initial.includes(item.value) :
        initial !== undefined && String(initial) === item.value;
      if (spec.type === "rating") input.setAttribute("aria-label", tr(`${item.label} / ${spec.max} 分`, `${item.label} out of ${spec.max}`));
      const label = el("label", "genui-check");
      label.append(input, el("span", "plain", item.label));
      node.append(label);
      return input;
    });
    return { node, control: inputs[0], read: () => {
      if (spec.type === "multiselect") return inputs.filter(input => input.checked).map(input => input.value);
      const selected = inputs.find(input => input.checked)?.value;
      return selected === undefined || spec.type === "radio" ? selected : Number(selected);
    } };
  }
  if (spec.type === "textarea") {
    const control = el("textarea");
    control.id = id;
    control.name = spec.id;
    control.required = !!spec.required;
    control.maxLength = genuiV2Limits.text;
    control.rows = 3;
    control.value = typeof initial === "string" ? initial : "";
    const node = field(spec.label, control);
    node.classList.add("genui-field-wide");
    requiredMark(node.firstElementChild, spec.required);
    return { node, control, read: () => control.value.trim() || undefined };
  }
  if (spec.type === "select") {
    const control = el("select");
    control.id = id;
    control.name = spec.id;
    control.required = !!spec.required;
    control.append(option(tr("请选择", "Select…"), ""), ...spec.options.map(item => option(item.label, item.value)));
    control.value = typeof initial === "string" ? initial : "";
    const node = field(spec.label, control);
    requiredMark(node.firstElementChild, spec.required);
    return { node, control, read: () => control.value || undefined };
  }
  const control = el("input");
  control.id = id;
  control.name = spec.id;
  control.type = spec.type === "slider" ? "range" : spec.type === "toggle" ? "checkbox" : spec.type;
  if (spec.type === "toggle") {
    control.checked = initial === true;
    const node = el("label", "genui-check");
    node.append(control, el("span", "plain", spec.label));
    return { node, control, read: () => control.checked };
  }
  control.required = !!spec.required;
  control.value = initial === undefined ? "" : String(initial);
  if ("min" in spec && spec.min !== undefined) control.min = String(spec.min);
  if ("max" in spec && spec.max !== undefined) control.max = String(spec.max);
  if (spec.type === "slider" || spec.type === "number") control.step = spec.step === undefined ? "any" : String(spec.step);
  if (spec.type === "text") control.maxLength = genuiV2Limits.cell;
  const node = field(spec.label, control);
  requiredMark(node.firstElementChild, spec.required);
  if (spec.type === "slider") {
    const amount = el("output", "numerical");
    amount.setAttribute("aria-hidden", "true");
    const refresh = () => { amount.value = format.format(control.valueAsNumber); };
    const readout = el("span", "genui-slider-value");
    readout.append(amount);
    node.append(readout);
    control.value = String(initial ?? spec.min);
    refresh();
    control.addEventListener("input", refresh);
  }
  return { node, control, read: () => control.value ?
    spec.type === "number" || spec.type === "slider" ? control.valueAsNumber : control.value.trim() : undefined };
}

export function genuiForm(block: Extract<GenuiV2Block, { type: "form" }>, state: GenuiState, id: string,
  submit?: (value: string) => boolean): HTMLFormElement {
  const form = el("form", "genui-form stack");
  const title = el("h4", "plain", block.title);
  title.id = `${id}-title`;
  form.setAttribute("aria-labelledby", title.id);
  const grid = el("div", "genui-field-grid");
  const feedback = el("p", "genui-form-status small muted");
  feedback.setAttribute("role", "status");
  const actions = el("div", "row genui-form-actions");
  if (!block.previewOnly) {
    const action = el("button", "button button--primary", block.submitLabel);
    action.type = "submit";
    action.disabled = !submit;
    actions.append(action, feedback);
    if (!submit) feedback.textContent = tr("草稿不可用", "Draft unavailable");
  } else {
    feedback.textContent = tr("仅本地预览", "Local preview only");
  }
  const fields = block.fields.map((spec, index) => {
    const view = fieldView(spec, `${id}-${index}`, state.values[spec.id]);
    const validate = () => {
      const value = view.read();
      const required = spec.required && (value === undefined || value === "" || (Array.isArray(value) && !value.length));
      const valid = value === undefined || !!state.check({ [spec.id]: value });
      view.control.setCustomValidity(required ? tr("请填写此项", "Complete this field") :
        valid ? "" : tr("值不符合此字段的要求", "Enter a valid value"));
      return value;
    };
    const change = () => {
      state.field(spec.id, validate());
      if (submit && !block.previewOnly) {
        feedback.textContent = "";
        feedback.classList.remove("error");
      }
    };
    view.node.addEventListener("input", change);
    view.node.addEventListener("change", change);
    grid.append(view.node);
    return { spec, validate };
  });
  // Custom checks and native constraints share one explicit submit path, including Enter.
  form.noValidate = true;
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!submit || block.previewOnly) return;
    const entries = fields.map(({ spec, validate }) => ({ spec, value: validate() }));
    if (!form.reportValidity()) return;
    const values = state.check(Object.fromEntries(entries.flatMap(({ spec, value }) => value === undefined ? [] : [[spec.id, value]])));
    if (!values) {
      feedback.textContent = tr("表单内容过长", "Form values are too long");
      feedback.classList.add("error");
      return;
    }
    const text = [tr(`表单：${block.title}`, `Form: ${block.title}`), ...block.fields.flatMap(spec => {
      const value = values[spec.id];
      if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) return [];
      const label = genuiFieldLabel(spec, value);
      return [tr(`${spec.label}：${label}`, `${spec.label}: ${label}`)];
    })].join("\n");
    const added = submit(text);
    feedback.textContent = added ? tr("已填入草稿", "Added to draft") : tr("未填入草稿", "Not added to draft");
    feedback.classList.toggle("error", !added);
  });
  form.append(title, ...(block.previewOnly ? [feedback, grid] : [grid, actions]));
  return form;
}
