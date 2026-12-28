import { useLayoutEffect, useRef, useState } from "react";

// Timeline rows have read-only waits and one line of timing below the file.
// Keep stable table geometry while skipping offscreen rows.
const ROW = 76;
const BUFFER = 6;
export function useMatrixWindow(timeline: boolean, count: number, selected: number, follow: number) {
  const ref = useRef<HTMLDivElement>(null);
  const virtual = timeline && count > 60;
  const [range, setRange] = useState({ first:0, limit:20 });

  useLayoutEffect(() => {
    if (!virtual) return;
    const element = ref.current!;
    function update() {
      if (!element.clientHeight) return;
      const top = Math.floor(element.scrollTop/ROW);
      const first = Math.max(0, top-BUFFER);
      const limit = Math.min(count, top+Math.ceil(element.clientHeight/ROW)+BUFFER+1);
      setRange(prev => prev.first === first && prev.limit === limit ? prev : { first, limit });
    }
    update();
    element.addEventListener("scroll", update);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [virtual, count]);

  useLayoutEffect(() => {
    if (!timeline || selected < 0) return;
    const element = ref.current!;
    function reveal() {
      const height = element.clientHeight - element.querySelector("thead")!.offsetHeight;
      if (height <= 0) return false;
      const top = selected * ROW;
      if (top < element.scrollTop || top + ROW > element.scrollTop + height) {
        element.scrollTop = top - (height-ROW)/2;
      }
      return true;
    }
    // Projects can also be opened from Settings, while this table is hidden.
    if (reveal()) return;
    const observer = new ResizeObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [timeline, selected, follow]);

  const first = virtual ? range.first : 0;
  const limit = virtual ? range.limit : count;
  return { ref, first, limit, before:first*ROW, after:(count-limit)*ROW, rowHeight:timeline ? ROW : undefined };
}
