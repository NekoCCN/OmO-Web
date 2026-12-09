import { el } from "./dom.ts";

type Notice = { readonly message: string; readonly level?: string; readonly temporary?: boolean; readonly discard?: true };

export function noticeLifecycle(node: HTMLElement, receipts: HTMLElement, options: {
  readonly id: string; readonly label: string; readonly restoreFocus: () => void;
}) {
  const details = el("details", "notice-receipt small");
  const summary = el("summary", "", options.label);
  const copy = el("p");
  details.id = options.id;
  summary.id = `${options.id}-summary`;
  details.hidden = true;
  details.append(summary, copy);
  details.name = "composer-receipt";
  details.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !details.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    summary.focus();
  });
  receipts.append(details);

  const readTime = 6000;
  const reduce = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  const expired = new WeakSet<Notice>();
  let current: Notice | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stage: "reading" | "exiting" | "retained" = "reading";
  let remaining = readTime;
  let since = 0;

  function finish() {
    if (!current?.temporary || stage === "retained") return;
    clearTimeout(timer);
    timer = undefined;
    expired.add(current);
    stage = "retained";
    delete node.dataset.exiting;
    node.hidden = true;
    if (!current.discard) {
      copy.textContent = current.message;
      details.hidden = false;
    }
  }

  function start() {
    if (!current?.message || !current.temporary || stage !== "reading" || timer !== undefined || document.hidden || node.matches(":hover, :focus-within")) return;
    since = performance.now();
    timer = setTimeout(() => {
      timer = undefined;
      if (reduce.matches) { finish(); return; }
      stage = "exiting";
      node.dataset.exiting = "";
      timer = setTimeout(finish, 1400);
    }, remaining);
  }

  function pause() {
    if (timer === undefined || stage === "retained") return;
    clearTimeout(timer);
    timer = undefined;
    remaining = Math.max(1000, remaining - (performance.now() - since));
    stage = "reading";
    delete node.dataset.exiting;
  }

  node.addEventListener("pointerenter", pause);
  node.addEventListener("pointerleave", () => queueMicrotask(start));
  node.addEventListener("focusin", pause);
  node.addEventListener("focusout", () => queueMicrotask(start));
  node.addEventListener("animationend", event => {
    if (event.target === node && event.animationName === "notice-retire" && stage === "exiting") finish();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); else start(); });
  reduce.addEventListener("change", () => { if (reduce.matches && stage === "exiting") finish(); });

  return (notice?: Notice) => {
    if (current === notice) return;
    clearTimeout(timer);
    timer = undefined;
    current = notice;
    stage = "reading";
    remaining = readTime;
    delete node.dataset.exiting;
    if (details.contains(document.activeElement)) options.restoreFocus();
    details.hidden = true;
    details.open = false;
    copy.textContent = "";
    const message = notice?.message ?? "";
    if (node.textContent !== message) node.textContent = message;
    node.hidden = !message;
    node.classList.toggle("warning", notice?.level === "warning");
    node.classList.toggle("error", notice?.level === "error");
    if (notice?.temporary && expired.has(notice)) finish();
    else start();
  };
}
