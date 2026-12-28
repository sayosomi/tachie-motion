import { addProductionWavs } from "./multiProjectEditing";
import { fitsProjectFile, type NextProjectFile, type SharedProjectWav } from "./multiProjectFile";

type Timeline = Pick<NextProjectFile, "fps" | "openingWait"> & {
  wavs: Pick<SharedProjectWav, "wavPath" | "wav" | "waitAfter" | "waitSecondsOverride" | "sourceRange">[];
};

export async function inspectTimeline(file: File, project: NextProjectFile): Promise<NextProjectFile> {
  if (!/\.(otio|drt)$/i.test(file.name)) throw new Error("OTIOまたはDRTを選んでください。");
  if (file.size > 16_000_000) throw new Error("タイムラインは16 MBまでです。");
  const response = await fetch("/api/production/import-timeline?fps=" + project.fps, {
    method: "POST", body: file,
    headers: { "Content-Type": /\.drt$/i.test(file.name) ? "application/octet-stream" : "application/json" },
  });
  const data = await response.json() as Timeline & { detail?: string };
  if (!response.ok) throw new Error(data.detail || "タイムラインを確認できません。");
  const next = addProductionWavs({
    ...project, fps: data.fps, openingWait: data.openingWait,
    wavs: [], selectedWavId: null,
    characters: project.characters.map(c => ({
      ...c, animations: [], openingWaitPresetId: null, waitOverrides: [],
    })),
  }, data.wavs.map(row => ({
    ...row, id: crypto.randomUUID(), speakerId: null, speakerManual: false,
  })));
  if (!fitsProjectFile(next)) throw new Error("制作JSONの容量上限を超えています。");
  return next;
}
