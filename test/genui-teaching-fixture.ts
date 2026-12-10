export const teachingCatalog = { version: 2, title: "Curves, code, and decisions", summary: "Derive a slope, step through a search, and review a release gate.", blocks: [
  { type: "math", title: "Slope of a curve", latex: String.raw`f'(x)=\lim_{h\to0}\frac{f(x+h)-f(x)}{h}`,
    explanation: "The derivative is the limiting slope between two points." },
  { type: "derivation", id: "slope", title: "Differentiate x²", steps: [
    { label: "Start with the difference quotient", latex: String.raw`\frac{(x+h)^2-x^2}{h}`,
      explanation: "Replace f(x) with x² in the derivative definition." },
    { label: "Expand and cancel", latex: String.raw`\frac{2xh+h^2}{h}=2x+h`,
      explanation: "Cancel the two x² terms, then divide by h before taking the limit." },
    { label: "Take the limit", latex: String.raw`\lim_{h\to0}(2x+h)=2x`, explanation: "Only the 2x term remains." },
  ] },
  { type: "flowchart", id: "release", title: "Can we release?", nodes: [
    { id: "opened", label: "Open change", kind: "start", detail: "A pull request is ready for checks." },
    { id: "check", label: "Checks pass?", kind: "decision" },
    { id: "fix", label: "Fix failures", kind: "process", detail: "Patch the failure and rerun the checks." },
    { id: "merge", label: "Ready to merge", kind: "end" },
  ], edges: [
    { from: "opened", to: "check" }, { from: "check", to: "merge", label: "Pass" },
    { from: "check", to: "fix", label: "Fail" }, { from: "fix", to: "check", label: "Rerun" },
  ] },
  { type: "algorithm-trace", id: "search", title: "Binary search for 11", pseudocode: [
    "mid ← floor((lo + hi) / 2)", "if a[mid] = target: return mid", "if a[mid] < target: lo ← mid + 1",
    "otherwise: hi ← mid − 1",
  ], frames: [
    { label: "Pick the midpoint", line: 1, state: [{ label: "a", value: [2, 5, 7, 11, 19] }, { label: "mid", value: 2 }],
      explanation: "The first midpoint points to 7." },
    { label: "Discard the lower half", line: 3, state: [{ label: "lo", value: 3 }, { label: "hi", value: 4 }],
      explanation: "7 is smaller than 11, so the next window starts at index 3." },
    { label: "Find the target", line: 2, state: [{ label: "mid", value: 3 }, { label: "a[mid]", value: 11 }],
      explanation: "The next midpoint contains 11. Return index 3." },
  ] },
  { type: "quiz", id: "slope-quiz", title: "Check your understanding", question: "What is the slope of x² at x = 3?", options: [
    { id: "three", label: "3" }, { id: "six", label: "6" }, { id: "nine", label: "9" },
  ], answerId: "six", explanation: "The slope is 2x, so at x = 3 it equals 6." },
  { type: "flashcard", id: "search-card", title: "Recall the search invariant", prompt: "Where can the target still be?",
    answer: "If the target exists, it remains between lo and hi, inclusive." },
] } as const;
