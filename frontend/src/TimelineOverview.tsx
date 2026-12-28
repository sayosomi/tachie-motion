import { useMemo } from "react";
import type { NextProjectFile } from "./multiProjectFile";
import { clockLabel, overlaps, rulerTicks, speakerLanes, type TimelineView } from "./timelineScale";
import TimelineMinimap from "./TimelineMinimap";
import { useTimelineViewport } from "./useTimelineViewport";
import { wavFilename } from "./utteranceItems";
import "./timelineOverview.css";

type Props = {
  view: TimelineView;
  project: NextProjectFile;
  disabled: boolean;
  follow: number;
  select: (id: string) => void;
};

export default function TimelineOverview({ view, project, disabled, follow, select }: Props) {
  const { rows, end } = view;
  const { fps, selectedWavId: active } = project;
  const lanes = useMemo(() => speakerLanes(rows, project.characters), [rows, project.characters]);
  const shared = useMemo(() => overlaps(rows), [rows]);
  const { detail, start, span, scale, label, available, minimum, zoom, pan, scrolled } =
    useTimelineViewport(end, fps, lanes, active, follow);
  const { step, ticks } = rulerTicks(start, span, fps, available);
  const selected = rows.find(row => row.wav.id === active);
  const anchor = selected && selected.start >= start && selected.start < start+span
    ? (selected.start-start)/span : .5;
  const time = (frame: number) => clockLabel(frame, fps, span < fps ? 3 : span <= fps*10 ? 1 : 0);
  const caption = time(start) + " – " + time(start+span);
  const visible = (r: {start:number; stop:number}) => r.start < start + 1.1*span && r.stop > start - .1*span;
  const width = end * scale;

  return <section className="timeline-overview" aria-label="話者別タイムライン">
    <div className="timeline-tools">
      <strong>タイムライン</strong>
      <span>{caption} <small> / {time(end)}</small></span>
      <div>
        <button type="button" aria-label="縮小" disabled={span >= end} onClick={() => zoom(span*2, anchor)}>−</button>
        <button type="button" aria-label="拡大" disabled={span <= minimum} onClick={() => zoom(span/2, anchor)}>＋</button>
        <button type="button" onClick={() => zoom(30*fps, anchor)}>30秒</button>
        <button type="button" onClick={() => zoom(end)}>全体表示</button>
      </div>
    </div>
    <TimelineMinimap {...{ lanes, shared, end, start, span, caption, pan }} />
    <div className="timeline-scroll" ref={detail} role="region" aria-label="タイムライン詳細"
      tabIndex={0} onScroll={scrolled}>
      <div className="timeline-content" style={{ width:width+label }}>
        <div className="timeline-ruler">
          <strong style={{ width:label }}>分:秒</strong>
          {ticks.map(t => <span key={t.frame} style={{ left:label+t.frame*scale }}>{t.label}</span>)}
          {shared.filter(visible).map(r => <i key={r.start}
            style={{ left:label+r.start*scale, width:(r.stop-r.start)*scale }} />)}
        </div>
        {lanes.map((lane, i) => <div className="timeline-lane" key={i}>
          <strong title={lane.name} style={{ width:label, color:lane.color }}>{lane.name}</strong>
          <div style={{ width, backgroundSize:step*scale+"px 100%" }}>
            {lane.rows.filter(visible).map(({ wav, start, stop, label, index, overlap }) => {
              const name = wavFilename(wav.wavPath);
              const caption = `${index+1} ${name}　${label}秒${overlap ? "　同時発話" : ""}`;
              const pixels = (stop-start)*scale;
              const tiny = pixels < String(index+1).length * 6 + 4;
              return <button className={tiny ? "tiny" : pixels < 38 ? "compact" : undefined} key={wav.id} type="button" title={caption} aria-label={caption}
                disabled={disabled} aria-pressed={wav.id === active}
                onClick={() => select(wav.id)}
                style={{ left:start*scale, width:pixels, backgroundColor:lane.color }}>
                {!tiny && index+1}{pixels > 75 ? "  " + name : ""}
              </button>;
            })}
          </div>
        </div>)}
      </div>
    </div>
    <div className="timeline-key">
      {!!shared.length && <span>同時発話</span>}
      <small>上の枠をドラッグして移動　⌘ / Ctrl ＋ ホイールで拡大・縮小</small>
      <small>配置固定 · 試聴は選択したセリフのみ</small>
    </div>
  </section>;
}
