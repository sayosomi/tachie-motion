import type { CatalogSnapshot } from "./characterDraftCatalog";
import { addProductionWavs } from "./multiProjectEditing";
import { fitsProjectFile, type NextProjectFile, type SharedProjectWav } from "./multiProjectFile";
import { addLibraryCharacter, assertCurrentLibrary, inferSpeakers, unassigned } from "./productionSpeakers";

type Track = { number: number; name: string; count: number };
export type TrackChoice = Track & {
  enabled: boolean;
  // undefined means infer from each WAV, null is explicitly no speaker.
  speaker?: string | null;
};
export type TrackSelection = { file: File; fps: number; tracks: TrackChoice[] };
type Timeline = Pick<NextProjectFile, "fps" | "openingWait"> & {
  wavs: (Pick<SharedProjectWav, "wavPath" | "wav" | "waitAfter" | "waitSecondsOverride" |
    "sourceRange" | "timelineStart" | "clipVolumeDb"> & { track: number; volumeSkipped?: boolean })[];
};

async function request<T>(file: File, params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/production/import-timeline?" + params, {
    method: "POST", body: file, signal,
    headers: { "Content-Type": /\.drt$/i.test(file.name) ? "application/octet-stream" : "application/json" },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || "タイムラインを確認できません。");
  return data;
}

export async function listTracks(file: File, fallbackFps: number): Promise<TrackSelection> {
  if (!/\.(otio|drt)$/i.test(file.name)) throw new Error("OTIOまたはDRTを選んでください。");
  if (file.size > 16_000_000) throw new Error("タイムラインは16 MBまでです。");
  const params = new URLSearchParams({ fps: String(fallbackFps), list_tracks: "true" });
  const { fps, tracks } = await request<{ fps: number; tracks: Track[] }>(file, params);
  if (!tracks.some(t => t.count)) throw new Error("音声トラックにクリップがありません。");
  return { file, fps, tracks: tracks.map(t => ({ ...t, enabled: t.count > 0 })) };
}

export async function inspectTimeline(
  selection: TrackSelection, project: NextProjectFile, snapshot: CatalogSnapshot | null, signal: AbortSignal,
) {
  const chosen = new Map(selection.tracks.filter(t => t.enabled).map(t => [t.number, t.speaker]));
  if (!chosen.size) throw new Error("音声トラックを選んでください。");
  const params = new URLSearchParams({ fps: String(selection.fps) });
  for (const number of chosen.keys()) params.append("track", String(number));
  const data = await request<Timeline>(selection.file, params, signal);

  let base: NextProjectFile = {
    ...project, fps: data.fps, openingWait: data.openingWait, wavs: [], selectedWavId: null,
    characters: project.characters.map(c => ({
      ...c, animations: [], openingWaitPresetId: null, waitOverrides: [],
    })),
  };
  // Stage registered characters locally. An explicit choice must never silently
  // fall back to another speaker if its PSD is missing or has changed.
  for (const id of new Set(chosen.values())) {
    if (!id || base.characters.some(c => c.id === id)) continue;
    if (!snapshot) throw new Error("キャラ一覧を読み込めません。");
    signal.throwIfAborted();
    base = await addLibraryCharacter(base, snapshot, id);
  }
  if (snapshot) assertCurrentLibrary(snapshot);
  const skipped = new Set<string>();
  const next = addProductionWavs(base, data.wavs.map(({ track, volumeSkipped, ...row }) => {
    if (!chosen.has(track)) throw new Error("選択したトラックと読み込み結果が一致しません。");
    const speaker = chosen.get(track);
    const id = crypto.randomUUID();
    if (volumeSkipped) skipped.add(id);
    return { ...row, id, speakerId: speaker ?? null, speakerManual: speaker !== undefined };
  }));
  signal.throwIfAborted();
  const automatic = next.wavs.filter(unassigned);
  const result = automatic.length ? await inferSpeakers(next, snapshot, automatic) : { project: next, failures: [] };
  if (!fitsProjectFile(result.project)) throw new Error("制作JSONの容量上限を超えています。");
  return { ...result, numbers: data.wavs.map(row => row.track), skipped, snapshot };
}

export type TimelinePreview = Awaited<ReturnType<typeof inspectTimeline>>;
