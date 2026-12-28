import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TimelineLane } from "./timelineScale";

const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);

export function useTimelineViewport(
  end: number, fps: number, lanes: TimelineLane[], active: string | null, follow: number,
) {
  const detail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const label = width < 560 ? 76 : 116;
  const available = width ? Math.max(1, width - label) : 684;
  const [window, setWindow] = useState({ start: 0, span: Math.min(end, 30*fps) });
  // Stay below browser scroll width limits even with many long pauses.
  const minimum = Math.min(end, Math.max(fps, Math.ceil(available * end / 8_000_000)));
  const span = Math.max(minimum, window.span);
  const start = clamp(window.start, end - span);
  const scale = available / span;

  useLayoutEffect(() => {
    const element = detail.current!;
    const measure = () => { if (element.clientWidth) setWidth(element.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function pan(frame: number) {
    setWindow({ start: clamp(frame, end - span), span });
  }

  function zoom(requested: number, anchor = .5) {
    setWindow(old => {
      const next = Math.max(minimum, Math.min(end, Math.round(requested)));
      return { start: clamp(old.start + (old.span - next) * anchor, end - next), span: next };
    });
  }

  useLayoutEffect(() => {
    const element = detail.current!;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      const anchor = clamp((e.clientX - element.getBoundingClientRect().left - label) / available, 1);
      zoom(span * (e.deltaY < 0 ? .8 : 1.25), anchor);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [label, available, span, end, minimum]);

  useLayoutEffect(() => {
    const element = detail.current!;
    if (Math.abs(element.scrollLeft - start * scale) > .5) element.scrollLeft = start * scale;
  }, [start, scale]);

  // Follow a reassigned clip, but leave manual pans alone during other edits.
  const lane = useMemo(() => lanes.findIndex(l => l.rows.some(r => r.wav.id === active)), [lanes, active]);
  useLayoutEffect(() => {
    if (!active || !width) return;
    const clip = lanes[lane]?.rows.find(r => r.wav.id === active);
    if (!clip) return;
    if (clip.stop <= start || clip.start >= start+span ||
        (clip.stop-clip.start <= span && (clip.start < start || clip.stop > start+span))) {
      pan(clip.start - Math.max(0, span - (clip.stop - clip.start)) / 2);
    }
    const element = detail.current!;
    const track = element.querySelectorAll<HTMLElement>(".timeline-lane")[lane];
    if (track) {
      const top = track.offsetTop - element.scrollTop;
      if (top < 26 || top + track.offsetHeight > element.clientHeight) {
        element.scrollTop += top - (element.clientHeight - track.offsetHeight) / 2;
      }
    }
  }, [active, follow, lane, !!width]);

  function scrolled() {
    const el = detail.current!;
    if (!el.clientWidth || Math.abs(el.scrollLeft - start * scale) < .6) return;
    pan(el.scrollLeft >= el.scrollWidth - el.clientWidth ? end - span : el.scrollLeft / scale);
  }
  return { detail, start, span, scale, label, available, minimum, zoom, pan, scrolled };
}
