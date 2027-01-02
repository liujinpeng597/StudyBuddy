import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

const selector = 'a[data-node-id][href^="/notes/"]';
function visible(nav: HTMLElement) {
  return Array.from(nav.querySelectorAll<HTMLAnchorElement>(selector)).filter(
    (link) => !link.closest(".tree-children-collapse:not(.expanded)") && link.offsetHeight,
  );
}
const id = (link: HTMLElement) => link.dataset.nodeId!;

export function useTreeSelection() {
  const ref = useRef<HTMLElement>(null);
  const anchor = useRef("");
  const cancel = useRef<(() => void) | null>(null);
  const [ids, setIds] = useState<string[]>([]);

  function select(next: string[]) {
    setIds(next);
    if (!next.length) anchor.current = "";
  }

  useEffect(() => {
    const nav = ref.current!;
    function clearOutside(e: globalThis.PointerEvent) {
      const target = e.target as Element;
      if (!nav.contains(target) && !target.closest(".kvali-menu,dialog")) {
        cancel.current?.();
        anchor.current = "";
        setIds((old) => (old.length ? [] : old));
      }
    }
    document.addEventListener("pointerdown", clearOutside, true);
    return () => {
      cancel.current?.();
      document.removeEventListener("pointerdown", clearOutside, true);
    };
  }, []);

  function onClickCapture(e: MouseEvent<HTMLElement>) {
    if (e.target === e.currentTarget) return;
    const link = (e.target as Element).closest<HTMLElement>(selector);
    if (link && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const key = id(link);
      if (e.shiftKey) {
        const order = visible(e.currentTarget).map(id);
        const a = order.indexOf(anchor.current),
          b = order.indexOf(key);
        if (a >= 0 && b >= 0) {
          select(order.slice(Math.min(a, b), Math.max(a, b) + 1));
          return;
        }
      }
      anchor.current = key;
      select(ids.includes(key) ? ids.filter((i) => i !== key) : [...ids, key]);
    } else {
      select([]);
      if (link) anchor.current = id(link);
    }
  }

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0 || e.pointerType !== "mouse" || !e.isPrimary) return;
    const nav = e.currentTarget;
    const target = e.target as HTMLElement;
    if (target.closest("[data-picked]")) return;
    if ((e.ctrlKey || e.metaKey || e.shiftKey) && target.closest(".tree-link")) return;
    if (target.closest("button,input,svg,.tree-link span")) return;
    const bounds = nav.getBoundingClientRect();
    if (e.clientX >= bounds.left + nav.clientWidth) return;
    e.preventDefault();
    nav.focus({ preventScroll: true });
    nav.setPointerCapture(e.pointerId);
    const startX = e.clientX - bounds.left;
    const startY = e.clientY - bounds.top + nav.scrollTop;
    const additive = e.ctrlKey || e.metaKey;
    const rows = visible(nav).map((link) => {
      const r = link.getBoundingClientRect();
      const top = r.top - bounds.top + nav.scrollTop;
      return {
        link,
        key: id(link),
        top,
        bottom: top + r.height,
        left: r.left - bounds.left,
        right: r.right - bounds.left,
      };
    });
    const box = document.createElement("div");
    box.className = "tree-marquee";
    box.hidden = true;
    nav.append(box);
    let x = startX,
      y = e.clientY - bounds.top,
      frame = 0;
    let next = additive ? ids : [];
    function paint() {
      frame = 0;
      const speed =
        y < 22
          ? -Math.ceil((22 - y) / 3)
          : y > nav.clientHeight - 22
            ? Math.ceil((y - nav.clientHeight + 22) / 3)
            : 0;
      const before = nav.scrollTop;
      nav.scrollTop += Math.max(-16, Math.min(16, speed));
      const endY = nav.scrollTop + Math.max(0, Math.min(nav.clientHeight, y));
      const top = Math.min(startY, endY),
        bottom = Math.max(startY, endY);
      const left = Math.min(startX, x),
        right = Math.max(startX, x);
      Object.assign(box.style, {
        left: left + "px",
        top: top + "px",
        width: right - left + "px",
        height: bottom - top + "px",
      });
      const hits = new Set(additive ? ids : []);
      for (const row of rows) {
        if (row.bottom > top && row.top < bottom && row.right > left && row.left < right)
          hits.add(row.key);
        row.link.toggleAttribute("data-preview", hits.has(row.key));
      }
      next = [...hits];
      if (nav.scrollTop !== before) frame = requestAnimationFrame(paint);
    }
    function move(event: globalThis.PointerEvent) {
      if (event.pointerId !== e.pointerId) return;
      x = Math.max(0, Math.min(nav.clientWidth, event.clientX - bounds.left));
      y = event.clientY - bounds.top;
      if (box.hidden && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 4)
        return;
      box.hidden = false;
      nav.classList.add("is-boxing");
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function stop() {
      cancelAnimationFrame(frame);
      box.remove();
      nav.classList.remove("is-boxing");
      for (const row of rows) row.link.removeAttribute("data-preview");
      nav.removeEventListener("pointermove", move);
      nav.removeEventListener("pointerup", finish);
      nav.removeEventListener("lostpointercapture", stop);
      window.removeEventListener("blur", stop);
      if (nav.hasPointerCapture(e.pointerId)) nav.releasePointerCapture(e.pointerId);
      cancel.current = null;
    }
    function finish(event: globalThis.PointerEvent) {
      if (event.pointerId !== e.pointerId) return;
      move(event);
      if (!box.hidden) {
        cancelAnimationFrame(frame);
        paint();
      }
      stop();
      anchor.current = next[0] ?? "";
      select(next);
      if (box.hidden && !ids.length && !additive)
        target.closest<HTMLElement>(".tree-link")?.click();
    }
    cancel.current = stop;
    nav.addEventListener("pointermove", move);
    nav.addEventListener("pointerup", finish);
    nav.addEventListener("lostpointercapture", stop);
    window.addEventListener("blur", stop);
  }

  return { ref, ids, select, onPointerDown, onClickCapture, cancel };
}
