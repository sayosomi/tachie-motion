import type { NextProjectFile } from "./multiProjectFile";
import type { timelineView } from "./timelinePlacement";

export type TimelineView = NonNullable<ReturnType<typeof timelineView>>;
export type TimelineLane = { name: string; rows: TimelineView["rows"]; color: string };

export function speakerLanes(rows: TimelineView["rows"], cast: NextProjectFile["characters"]) {
  const lanes = cast.map(c => ({
    name: c.name, rows: rows.filter(r => r.wav.speakerId === c.id),
  })).filter(l => l.rows.length);
  const extra: TimelineView["rows"][] = [];
  for (const row of rows) {
    if (row.wav.speakerId !== null) continue;
    // Match the exporter's earliest-finishing unassigned track.
    const free = extra.reduce<TimelineView["rows"] | undefined>((best, lane) =>
      !best || lane.at(-1)!.stop < best.at(-1)!.stop ? lane : best, undefined);
    if (free && free.at(-1)!.stop <= row.start) free.push(row);
    else extra.push([row]);
  }
  extra.forEach((rows, i) => lanes.push({ name: i ? "キャラなし " + (i+1) : "キャラなし", rows }));
  const colors = ["#9ccfd8", "#c4a7e7", "#ebbcba", "#91b4f0"];
  return lanes.map((lane, i) => ({ ...lane, color: colors[i % colors.length] }));
}

/** Highlight only the simultaneous part, even when three voices coincide. */
export function overlaps(rows: readonly { start: number; stop: number }[]) {
  const result: { start: number; stop: number }[] = [];
  let end = 0;
  for (const row of rows) {
    if (row.start < end) {
      const previous = result.at(-1);
      const stop = Math.min(end, row.stop);
      if (previous && row.start <= previous.stop) previous.stop = Math.max(stop, previous.stop);
      else result.push({ start: row.start, stop });
    }
    end = Math.max(end, row.stop);
  }
  return result;
}

export function clockLabel(frame: number, fps: number, precision = 0) {
  const factor = 10 ** precision;
  const time = Math.round(frame / fps * factor);
  const minutes = Math.floor(time / (60 * factor));
  const seconds = ((time % (60 * factor)) / factor).toFixed(precision);
  return String(minutes).padStart(2, "0") + ":" + seconds.padStart(precision ? precision+3 : 2, "0");
}

export function rulerTicks(start: number, span: number, fps: number, width: number) {
  const unit = span / fps * 70 / width;
  const step = ([.1,.2,.5,1,2,5,10,15,30,60,120,300,600,900,1800,3600].find(n => n >= unit)
    ?? Math.ceil(unit / 3600) * 3600) * fps;
  const ticks = [];
  for (let i = Math.ceil(start/step); i*step < start+span; i++) {
    ticks.push({ frame: i*step, label: clockLabel(i*step, fps, step < fps ? 1 : 0) });
  }
  return { step, ticks };
}
