import { useEffect, useRef, useState, type ReactNode } from "react";

export default function ActionMenu({ label, title, children }: {
  label: string; title?: string; children: ReactNode;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (root.current && !root.current.contains(event.target as Node)) root.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  return <details className="actions" ref={root} onToggle={e => setOpen(e.currentTarget.open)}
    onKeyDown={e => {
      if (e.key === "Escape") {
        e.currentTarget.open = false;
        e.currentTarget.querySelector("summary")?.focus();
      }
    }}>
    <summary aria-label={label}>{title ?? "•••"}</summary>
    <div onClick={() => { if (root.current) root.current.open = false; }}>{children}</div>
  </details>;
}
