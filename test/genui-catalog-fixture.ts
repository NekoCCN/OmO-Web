import type { GenuiV2Surface } from "../src/web/genui-schema.ts";

export const analytics = [
  { type: "chart", chart: "area", title: "Weekly throughput", categories: ["Mon", "Tue", "Wed", "Thu"],
    series: [{ label: "Completed", values: [-5, 10, 7, 19] }] },
  { type: "chart", chart: "stacked-bar", title: "Work by release", categories: ["Version 1", "Version 2"],
    series: [{ label: "Passed", values: [18, 24] }, { label: "Queued", values: [3, 5] }] },
  { type: "donut", title: "Effort mix", items: [{ label: "Design", value: 4 }, { label: "Delivery", value: 12 }] },
  { type: "heatmap", title: "Issue density", columns: ["Day", "Night"], rows: [
    { label: "North", values: [0, 6] }, { label: "South", values: [2, 9] },
  ] },
  { type: "histogram", title: "Review duration (minutes)", bins: [
    { from: 0, to: 10, count: 6 }, { from: 10, to: 20, count: 14 }, { from: 20, to: 30, count: 4 },
  ] },
  { type: "range", title: "Delivery estimates (days)", items: [
    { label: "Steady rollout", low: 2, value: 3, high: 4 }, { label: "Accelerated rollout", low: 1, value: 2, high: 5 },
  ] },
  { type: "gauge", title: "Capacity used", min: 0, max: 100, value: 72, unit: "%" },
] as const;

export const catalog = { version: 2, title: "Release decision", summary: "Evidence and handoff for the December rollout.", blocks: [
  { type: "callout", title: "Hold the rollout", tone: "warning", text: "Keep the current rollout in place until the review completes." },
  { type: "tabs", id: "packet", tabs: [
    { id: "evidence", label: "Evidence", blocks: analytics },
    { id: "decision", label: "Decision", blocks: [
      { type: "columns", columns: [{ title: "Context", blocks: [
        { type: "facts", title: "Release facts", items: [{ label: "Owner", value: "North team" }, { label: "Outstanding", value: 2 }] },
        { type: "quote", text: "먼저 작은 범위에서 검증하고 결과를 함께 검토합니다.", attribution: "Review notes" },
      ] }, { title: "Options", blocks: [
        { type: "ranked-list", title: "Mitigation order", items: [
          { label: "Stage in one region", detail: "Limits the first release to one cluster.", score: 93 },
          { label: "Hold for follow-up", detail: "Adds one day of review.", score: 76 },
        ] },
        { type: "score-matrix", title: "Risk score", max: 5, columns: ["Safety", "Speed"], rows: [
          { label: "Staged", values: [5, 3] }, { label: "Accelerated", values: [2, 5] },
        ] },
      ] }] },
    ] },
    { id: "workflow", label: "Workflow", blocks: [
      { type: "stepper", title: "Release gates", current: 1, steps: [
        { label: "Validate" }, { label: "Review", detail: "Check remaining samples" }, { label: "Roll out" },
      ] },
      { type: "checklist", title: "Local review checklist", items: [
        { id: "scope", label: "Confirm rollout scope", checked: true }, { id: "owner", label: "Confirm standby owner", detail: "North team" },
      ] },
      { type: "kanban", title: "Review queue", lanes: [{ title: "In review", items: [{ label: "Coverage notes", detail: "North" }] },
        { title: "Ready", items: [{ label: "Release summary" }] }] },
      { type: "schedule", title: "Review schedule", items: [
        { date: "2026-12-10", time: "09:30", label: "Gate review" }, { date: "2026-12-11", label: "Regional check-in", detail: "North team" },
      ] },
    ] },
    { id: "input", label: "Plan", blocks: [
      { type: "form", id: "plan", title: "Try a release plan", previewOnly: true, fields: [
        { type: "textarea", id: "note", label: "Notes", default: "Compare the two candidate paths" },
        { type: "radio", id: "mode", label: "Strategy", default: "safe", options: [
          { value: "safe", label: "Staged rollout" }, { value: "fast", label: "Accelerated rollout" },
        ] },
        { type: "rating", id: "confidence", label: "Confidence", max: 5, default: 3 },
        { type: "time", id: "review_time", label: "Review time", default: "09:30" },
      ] },
      { type: "preview", fieldId: "mode", label: "Selected strategy" },
    ] },
  ] },
] } as const satisfies GenuiV2Surface;
