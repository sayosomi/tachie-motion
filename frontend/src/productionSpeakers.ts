import { CHARACTER_DRAFT_CATALOG_KEY, type CatalogSnapshot } from "./characterDraftCatalog";
import { profileFromDraft, verifyProfile } from "./characterLibrary";
import { addProductionCharacter, checkedProductionEdit } from "./multiProjectEditing";
import type { NextProjectFile, SharedProjectWav } from "./multiProjectFile";
import { validateOutputName } from "./nameTemplate";
import { wavFilename } from "./utteranceItems";

type Candidate = { id: string; name: string };

export function matchSpeaker(path: string, candidates: readonly Candidate[]): string | null {
  const stem = wavFilename(path).replace(/\.wav$/i, "").normalize("NFC");
  let found: string | null = null;
  for (const { id, name } of candidates) {
    if (!name || !stem.includes(name.normalize("NFC"))) continue;
    if (found !== null && found !== id) return null;
    found = id;
  }
  return found;
}

export function assertCurrentLibrary(snapshot: CatalogSnapshot) {
  if (localStorage.getItem(CHARACTER_DRAFT_CATALOG_KEY) !== snapshot.raw) {
    throw new Error("照合中にキャラ設定が更新されました。もう一度選択してください。");
  }
}

export async function addLibraryCharacter(project: NextProjectFile, snapshot: CatalogSnapshot, id: string) {
  const group = snapshot.catalog.groups.find(g => g.id === id);
  if (!group) throw new Error("キャラが見つかりません");
  try { validateOutputName(group.name); }
  catch (failure) {
    throw new Error(`「${group.name}」は制作に使用できません。「キャラクター」の「キャラ名変更」で変更してください。${failure instanceof Error ? failure.message : String(failure)}`);
  }
  const profile = profileFromDraft(group);
  try { await verifyProfile(profile); }
  catch (failure) {
    throw new Error(`「${group.name}」: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  return addProductionCharacter(project, id, group.name, profile);
}

export function unassigned(wav: SharedProjectWav) {
  return !wav.speakerManual && wav.speakerId === null;
}

/** Only inspect the requested rows. Project snapshots own their names even after a library rename. */
export async function inferSpeakers(
  project: NextProjectFile, snapshot: CatalogSnapshot | null, targets: readonly SharedProjectWav[],
) {
  if (!snapshot) return { project, count: 0, failures: ["キャラ一覧を読み込めないため話者判定を見送りました。"] };
  const cast = new Set(project.characters.map(c => c.id));
  const others = snapshot.catalog.groups.filter(g => !cast.has(g.id));
  const candidates = [...project.characters, ...others];
  const matches = new Map<string, string>();
  for (const wav of targets) {
    if (!unassigned(wav)) continue;
    const id = matchSpeaker(wav.wavPath, candidates);
    if (id !== null) matches.set(wav.id, id);
  }

  let next = project;
  const needed = new Set(matches.values());
  const failures: string[] = [];
  for (const group of others) {
    if (!needed.has(group.id) || !group.draft?.collection.defaultId) continue;
    try {
      next = await addLibraryCharacter(next, snapshot, group.id);
      cast.add(group.id);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  assertCurrentLibrary(snapshot);
  let count = 0;
  const wavs = next.wavs.map(wav => {
    const id = matches.get(wav.id);
    if (!id || !cast.has(id) || !unassigned(wav)) return wav;
    count++;
    return { ...wav, speakerId: id };
  });
  return {
    project: count ? checkedProductionEdit({ ...next, wavs }) : project,
    count, failures,
  };
}
