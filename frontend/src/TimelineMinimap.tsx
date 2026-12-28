import { useLayoutEffect, useRef, type PointerEvent } from "react";
import type { TimelineLane } from "./timelineScale";

type Props = {
  lanes: TimelineLane[];
  shared: { start: number; stop: number }[];
  end: number;
  start: number;
  span: number;
  caption: string;
  pan: (start: number) => void;
};

export default function TimelineMinimap({ lanes, shared, end, start, span, caption, pan }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const offset = useRef(0);
  useLayoutEffect(() => {
    const element = canvas.current!;
    function draw() {
      const ratio = window.devicePixelRatio || 1;
      const width = element.clientWidth, height = element.clientHeight;
      if (!width || !height) return;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const ctx = element.getContext("2d")!;
      ctx.scale(ratio, ratio);
      const unit = width / end;
      const step = (height - 6) / lanes.length;
      lanes.forEach((lane, i) => {
        ctx.fillStyle = lane.color;
        for (const row of lane.rows) {
          ctx.fillRect(row.start * unit, 2 + step*i, Math.max(1, (row.stop-row.start)*unit), Math.max(1,step-2));
        }
      });
      ctx.fillStyle = "#f6c177";
      for (const interval of shared) {
        ctx.fillRect(interval.start * unit, height-4, Math.max(1,(interval.stop-interval.start)*unit), 3);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [lanes, shared, end]);

  function frame(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return (e.clientX-box.left) * end / box.width;
  }

  return <div className="timeline-map" role="slider" aria-label="ミニマップの表示位置"
    tabIndex={0} aria-valuemin={0} aria-valuemax={end-span} aria-valuenow={Math.round(start)}
    aria-valuetext={caption}
    onKeyDown={e => {
      const step = e.shiftKey ? span : span/5;
      switch (e.key) {
        case "ArrowLeft": pan(start-step); break;
        case "ArrowRight": pan(start+step); break;
        case "Home": pan(0); break;
        case "End": pan(end-span); break;
        default: return;
      }
      e.preventDefault();
    }}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      const at = frame(e);
      offset.current = at >= start && at <= start+span ? at-start : span/2;
      e.currentTarget.setPointerCapture(e.pointerId);
      pan(at-offset.current);
    }}
    onPointerMove={e => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) pan(frame(e)-offset.current);
    }}>
    <canvas ref={canvas} aria-hidden="true" />
    <span style={{ left: start/end*100+"%", width: span/end*100+"%" }} />
  </div>;
}
