const key = "omo-web-motion-speed";

export function startMotionSpeed(select: HTMLSelectElement): void {
  const use = (value: string | null) => {
    select.value = value === "fast" || value === "slow" ? value : "standard";
    document.documentElement.dataset.motionSpeed = select.value;
  };
  try { use(localStorage.getItem(key)); }
  catch (error) { if (!(error instanceof DOMException)) throw error; }
  select.addEventListener("change", () => {
    use(select.value);
    try { localStorage.setItem(key, select.value); }
    catch (error) { if (!(error instanceof DOMException)) throw error; }
  });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) use(event.newValue);
  });
}

export function motionTime(ms: number): number {
  return ms * (Number(getComputedStyle(document.documentElement).getPropertyValue("--motion-rate")) || 1.35);
}
