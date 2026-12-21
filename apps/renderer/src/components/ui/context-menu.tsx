"use client";

import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Action = { label: string; icon?: ReactNode; run: () => void; danger?: boolean; disabled?: boolean; divider?: boolean };
type Menu = { x: number; y: number; trigger: Element; items: Action[] };

export function useContextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  function open(event: MouseEvent, items: Action[]) {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    setMenu({ x: event.clientX || rect.left, y: event.clientY || rect.bottom, trigger, items });
  }

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !menu) return;
    el.style.left = Math.max(6, Math.min(menu.x, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top = Math.max(6, Math.min(menu.y, innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const close = () => setMenu(null);
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", outside, true);
    };
  }, [menu]);

  const popup = menu && createPortal(
    <div className="kvali-menu" role="menu" ref={ref} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape") {
          setMenu(null);
          if (menu.trigger instanceof HTMLElement) menu.trigger.focus({ preventScroll: true });
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
      }}>
      {menu.items.map(action => <button key={action.label} role="menuitem" type="button" disabled={action.disabled} data-divider={action.divider || undefined}
        className={action.danger ? "danger" : undefined}
        onClick={() => { setMenu(null); action.run(); }}>
        {action.icon}{action.label}
      </button>)}
    </div>, document.body);
  return { open, popup };
}
