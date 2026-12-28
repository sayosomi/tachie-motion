import type { NextProjectFile } from "./multiProjectFile";
import type { timelineView } from "./timelinePlacement";
import { wavFilename } from "./utteranceItems";

type View = NonNullable<ReturnType<typeof timelineView>>;
type Props = {
  view: View;
  project: NextProjectFile;
  disabled: boolean;
  select: (id: string) => void;
};

export default function TimelineOverview({ view, project, disabled, select }: Props) {
  const { rows, end } = view;
  const lanes = project.characters.map(c => ({
    name: c.name, rows: rows.filter(r => r.wav.speakerId === c.id),
  })).filter(l => l.rows.length);
  const extra: View["rows"][] = [];
  for (const row of rows) {
    if (row.wav.speakerId !== null) continue;
    // Match the exporter's earliest-finishing unassigned track.
    const free = extra.reduce<View["rows"] | undefined>((best, lane) =>
      !best || lane.at(-1)!.stop < best.at(-1)!.stop ? lane : best, undefined);
    if (free && free.at(-1)!.stop <= row.start) free.push(row);
    else extra.push([row]);
  }
  extra.forEach((rows, i) => lanes.push({ name: i ? "キャラなし " + (i+1) : "キャラなし", rows }));
  return <section className="timeline-overview" aria-label="話者別タイムライン">
    <div className="timeline-scale">
      <strong>タイムラインモード</strong>
      <span>0秒</span><span>{(end / project.fps).toFixed(3)}秒</span>
    </div>
    <div className="timeline-lanes">
      {lanes.map((lane, index) => <div className="timeline-lane" key={index}>
        <span title={lane.name}>{lane.name}</span>
        <div>{lane.rows.map(({ wav, start, stop, label, index, overlap }) => {
          const caption = `${index + 1} ${wavFilename(wav.wavPath)}　${label}秒${overlap ? "　同時発話" : ""}`;
          return <button key={wav.id} type="button" title={caption} aria-label={caption}
            disabled={disabled} aria-pressed={wav.id === project.selectedWavId}
            onClick={() => select(wav.id)}
            style={{ left: start/end*100 + "%", width: (stop-start)/end*100 + "%" }}>{index+1}</button>;
        })}</div>
      </div>)}
    </div>
    <p className="hint">配置は固定です。タイミングを変更するにはResolveで編集して再度読み込んでください。試聴は選んだセリフのみです。</p>
  </section>;
}
