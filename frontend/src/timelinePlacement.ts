import type { NextProjectFile, SharedProjectWav } from "./multiProjectFile";

export function isTimeline(project: NextProjectFile) {
  return project.wavs[0]?.timelineStart !== undefined;
}

function pauseFrames(enabled: boolean, seconds: string | null, fps: number) {
  if (!enabled) return 0;
  if (!seconds || Number(seconds) <= 0) throw new Error("タイムラインの待機秒数が不正です。");
  const [s, fraction = ""] = seconds.split(".");
  const micros = Number(s) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  return Math.max(1, Math.floor((micros * fps + 500_000) / 1_000_000));
}

export function assertPlacement(project: NextProjectFile) {
  const { fps, wavs, openingWait } = project;
  if (!wavs.some(w => w.timelineStart !== undefined)) return;
  let cursor = pauseFrames(openingWait.enabled, openingWait.secondsOverride, fps);
  let owner: SharedProjectWav | undefined;
  const speakers = new Map<string, { end: number; index: number }>();
  for (const [index, row] of wavs.entries()) {
    const start = row.timelineStart;
    const range = row.sourceRange;
    if (start === undefined || !Number.isSafeInteger(start) || start < 0 || !range ||
        range.rate !== fps || !Number.isSafeInteger(start + range.duration) ||
        (index && start < wavs[index-1].timelineStart!)) {
      throw new Error("タイムラインの開始位置・順番・使用範囲が不正です。");
    }
    const end = start + range.duration;
    if (row.speakerId !== null) {
      const previous = speakers.get(row.speakerId);
      if (previous && start < previous.end) {
        const name = project.characters.find(c => c.id === row.speakerId)?.name;
        throw new Error(`${previous.index+1}件目と${index+1}件目で同じ話者「${name}」のセリフが重なっています。話者を分けてください。`);
      }
      speakers.set(row.speakerId, { end, index });
    }
    if ((!index && start !== cursor) ||
        (owner && start >= cursor && start - cursor !== pauseFrames(owner.waitAfter, owner.waitSecondsOverride, fps))) {
      throw new Error("待機とタイムラインの空白が一致しません。");
    }
    if (end > cursor) {
      if (owner && start < cursor && owner.waitAfter) throw new Error("発話中に待機が指定されています。");
      owner = row;
      cursor = end;
    } else if (row.waitAfter) throw new Error("発話中に待機が指定されています。");
  }
  if (owner && !Number.isSafeInteger(cursor + pauseFrames(owner.waitAfter, owner.waitSecondsOverride, fps))) {
    throw new Error("タイムラインが長すぎます。");
  }
}

export function timelineView(project: NextProjectFile) {
  if (!isTimeline(project)) return null;
  let end = 0;
  const rows = project.wavs.map((wav, index, all) => {
    const start = wav.timelineStart!;
    const stop = start + wav.sourceRange!.duration;
    const overlap = start < end || (all[index + 1]?.timelineStart ?? Infinity) < stop;
    end = Math.max(end, stop);
    const seconds = (frame: number) => (frame / project.fps).toFixed(3);
    return { wav, start, stop, index, overlap, label: seconds(start) + " – " + seconds(stop) };
  });
  const tail = rows.find(entry => entry.stop === end)!.wav;
  end += pauseFrames(tail.waitAfter, tail.waitSecondsOverride, project.fps);
  return { rows, end };
}

export function formatClipVolume(db = 0) {
  return (db > 0 ? "+" : "") + db + " dB";
}
