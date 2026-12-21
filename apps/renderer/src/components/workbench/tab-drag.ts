import type { PointerEvent as ReactPointerEvent } from "react";

// Preview the reorder locally. Commit once on release so no pane or draft
// changes identity and the workspace isn't written to disk on every move.
export function dragTab(
  event: ReactPointerEvent<HTMLButtonElement>,
  commit: (index: number) => void,
) {
  if (event.button !== 0 || !event.isPrimary) return;
  const button = event.currentTarget;
  const tab = button.parentElement!;
  const strip = tab.parentElement!;
  const tabs = Array.from(strip.querySelectorAll<HTMLElement>(".document-tab"));
  if (tabs.length < 2) return;
  const from = tabs.indexOf(tab);
  const bounds = strip.getBoundingClientRect();
  const boxes = tabs.map((el) => el.getBoundingClientRect());
  const box = boxes[from]!;
  const start = event.clientX;
  const scroll = strip.scrollLeft;
  const gap = boxes[1]!.left - boxes[0]!.right;
  const { pointerId } = event;
  let x = start,
    to = from,
    frame = 0,
    moved = false;

  function paint() {
    frame = 0;
    const before = strip.scrollLeft;
    const edge = Math.max(0, x - bounds.right + 28) - Math.max(0, bounds.left + 28 - x);
    if (edge) strip.scrollLeft += Math.max(-14, Math.min(14, edge * 0.45));
    if (before !== strip.scrollLeft) frame = requestAnimationFrame(paint);
    const dx = Math.max(
      boxes[0]!.left - box.left,
      Math.min(boxes[tabs.length - 1]!.right - box.right, x - start + strip.scrollLeft - scroll),
    );
    to = from;
    boxes.forEach((other, i) => {
      const mid = other.left + other.width / 2;
      if (i < from && box.left + dx < mid) to = Math.min(to, i);
      if (i > from && box.right + dx > mid) to = i;
    });
    tabs.forEach((item, i) => {
      const offset =
        i === from
          ? dx
          : i >= to && i < from
            ? box.width + gap
            : i <= to && i > from
              ? -box.width - gap
              : 0;
      item.style.transform = "translateX(" + offset + "px)";
    });
  }

  let cancelled = false;
  function move(e: PointerEvent) {
    if (cancelled || e.pointerId !== pointerId) return;
    x = e.clientX;
    if (!moved && Math.abs(x - start) < 5) return;
    moved = true;
    tab.classList.add("is-dragging");
    strip.classList.add("is-sorting");
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || !moved) return;
    cancelled = true;
    clearPreview();
  }
  function clearPreview() {
    cancelAnimationFrame(frame);
    strip.classList.remove("is-sorting");
    tab.classList.remove("is-dragging");
    tabs.forEach((item) => item.style.removeProperty("transform"));
  }
  function finish(e: Event) {
    if (e instanceof PointerEvent && e.pointerId !== pointerId) return;
    button.removeEventListener("pointermove", move);
    button.removeEventListener("pointerup", finish);
    button.removeEventListener("lostpointercapture", finish);
    button.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    window.removeEventListener("keydown", escape);
    cancelAnimationFrame(frame);
    if (!moved) return;
    const dropped = !cancelled && e.type === "pointerup";
    if (dropped) paint();
    clearPreview();
    if (dropped && to !== from) commit(to);
    const suppress = (click: Event) => click.stopPropagation();
    button.addEventListener("click", suppress, { once: true, capture: true });
    setTimeout(() => button.removeEventListener("click", suppress, true), 0);
  }

  button.setPointerCapture(pointerId);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerup", finish);
  button.addEventListener("lostpointercapture", finish);
  button.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
  window.addEventListener("keydown", escape);
}
