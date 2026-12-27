import type { NextProjectFile, SharedProjectWav } from "./multiProjectFile";
import { wavFilename, type LipMode } from "./utteranceItems";

export type SortOrder = "asc" | "desc" | "cast";
const natural = new Intl.Collator("ja", { numeric: true });

export function sortWavs<T extends Pick<SharedProjectWav, "wavPath" | "speakerId">>(
  rows: readonly T[], characters: readonly { id: string }[], order: SortOrder,
): T[] {
  if (order === "cast") {
    const ranks = new Map(characters.map((c, i) => [c.id, i]));
    const rank = (w: T) => ranks.get(w.speakerId ?? "") ?? characters.length;
    return [...rows].sort((a,b) => rank(a) - rank(b));
  }
  return rows.map(row => ({ row, name: wavFilename(row.wavPath).normalize("NFC") }))
    .sort((a,b) => natural.compare(a.name, b.name) * (order === "asc" ? 1 : -1))
    .map(entry => entry.row);
}

export type BatchChange =
  | { field: "speaker"; speakerId: string | null }
  | { field: "wait"; enabled: boolean; seconds: string | null }
  | { field: "preset"; characterId: string; presetId: string }
  | { field: "lip"; characterId: string; mode: LipMode | null };

// The workspace validates this single candidate before committing any row.
export function applyBatch(project: NextProjectFile, ids: ReadonlySet<string>, change: BatchChange): NextProjectFile {
  if (change.field === "speaker") {
    return { ...project, wavs: project.wavs.map(w => ids.has(w.id)
      ? { ...w, speakerId: change.speakerId, speakerManual: true } : w) };
  }
  if (change.field === "wait") {
    return {
      ...project,
      wavs: project.wavs.map(w => ids.has(w.id) ? {
        ...w, waitAfter: change.enabled, waitSecondsOverride: change.enabled ? change.seconds : null,
      } : w),
      characters: change.enabled ? project.characters : project.characters.map(c => ({
        ...c, waitOverrides: c.waitOverrides.filter(o => !ids.has(o.wavId)),
      })),
    };
  }
  return { ...project, characters: project.characters.map(c => c.id !== change.characterId ? c : {
    ...c, animations: c.animations.map(a => {
      if (!ids.has(a.wavId)) return a;
      return change.field === "preset" ? { ...a, presetId: change.presetId }
        : { ...a, lipModeOverride: change.mode };
    }),
  }) };
}
