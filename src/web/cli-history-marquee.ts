type Point = { x: number; y: number };
type Area = { left: number; right: number; top: number; bottom: number };
type Gesture = { readonly id: number; readonly start: Point; readonly original: ReadonlySet<string>; active: boolean };

const point = ({ clientX, clientY }: PointerEvent): Point => ({ x: clientX, y: clientY });
const overlap = (a: Area, b: Area) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function historyMarquee(elements: {
  readonly list: HTMLElement;
  readonly modal: HTMLDialogElement;
  readonly marker: HTMLElement;
  readonly toolbar: HTMLElement;
}, selection: { readonly read: () => ReadonlySet<string>; readonly write: (ids: Set<string>) => void; readonly enabled: () => boolean }) {
  const { list, modal, marker, toolbar } = elements;
  let gesture: Gesture | undefined;
  let suppressClick = false;

  function finish(cancel: boolean) {
    if (!gesture) return;
    const { id, active, original } = gesture;
    gesture = undefined;
    marker.hidden = true;
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
    if (cancel && active) selection.write(new Set(original));
    if (active) {
      suppressClick = true;
      requestAnimationFrame(() => { suppressClick = false; });
    }
  }

  list.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.pointerType !== "mouse" || !selection.enabled() ||
      !(event.target instanceof Element) || event.target.closest(".cli-history-checkbox")) return;
    suppressClick = false;
    gesture = { id: event.pointerId, start: point(event), original: new Set(selection.read()), active: false };
  });
  // Listen through the threshold even if the pointer first leaves the list.
  window.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    const { start, original } = gesture;
    const end = point(event);
    if (!gesture.active) {
      if (Math.hypot(end.x - start.x, end.y - start.y) < 4) return;
      gesture.active = true;
      list.setPointerCapture(event.pointerId);
    }
    const bounds = list.getBoundingClientRect();
    const clip = modal.getBoundingClientRect();
    const area = {
      left: Math.max(Math.min(start.x, end.x), bounds.left, clip.left, 0),
      right: Math.min(Math.max(start.x, end.x), bounds.right, clip.right, innerWidth),
      top: Math.max(Math.min(start.y, end.y), bounds.top, clip.top, toolbar.getBoundingClientRect().bottom, 0),
      bottom: Math.min(Math.max(start.y, end.y), bounds.bottom, clip.bottom, innerHeight),
    };
    const hits = new Set(original);
    const intersects = area.left <= area.right && area.top <= area.bottom;
    if (intersects) {
      // A strictly vertical (or horizontal) drag still selects what its line crosses.
      const hitArea = { ...area, right: Math.max(area.right, area.left + 1), bottom: Math.max(area.bottom, area.top + 1) };
      for (const row of list.querySelectorAll<HTMLElement>("[data-cli-history-row]")) {
        const id = row.dataset.cliHistoryRow;
        if (id && overlap(hitArea, row.getBoundingClientRect())) hits.add(id);
      }
    }
    marker.hidden = !intersects;
    Object.assign(marker.style, {
      left: `${area.left}px`, top: `${area.top}px`,
      width: `${Math.max(1, area.right - area.left)}px`, height: `${Math.max(1, area.bottom - area.top)}px`,
    });
    selection.write(hits);
  });
  window.addEventListener("pointerup", event => { if (gesture?.id === event.pointerId) finish(false); });
  window.addEventListener("pointercancel", event => { if (gesture?.id === event.pointerId) finish(true); });
  list.addEventListener("lostpointercapture", () => finish(true));
  list.addEventListener("click", event => {
    if (suppressClick && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { capture: true });
  modal.addEventListener("keydown", event => {
    if (event.key === "Escape" && gesture?.active) {
      event.preventDefault();
      finish(true);
    }
  });
  return () => finish(true);
}
