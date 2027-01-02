import { MAX_GROUPS, parseCharacterDraftCatalog, type CharacterDraftCatalog, type CharacterDraftGroup } from "./characterDraftCatalog";
import {
  CHARACTER_PROFILE_FORMAT, CHARACTER_PROFILE_VERSION, matchesCharacterProfileSource,
  parseCharacterProfile, validateCharacterProfileOpenTargets, type CharacterProfile,
} from "./characterProfile";
import type { Layer } from "./LayerTree";
import type { PresetDraft } from "./presetDraftStorage";
import { withDefaultBlinkTiming } from "./presetModel";

const FORMAT = "tachie-motion-character-library";
export const LIBRARY_BYTES = 32_000_000;

export function profileFromDraft(group: CharacterDraftGroup): CharacterProfile {
  const draft = group.draft;
  if (!draft) throw new Error(`「${group.name}」の立ち絵を読み込んでください`);
  const { collection, nameDrafts, path, fingerprint } = draft;
  if (collection.items.some(p => Object.hasOwn(nameDrafts, p.id) && nameDrafts[p.id] !== p.name)) {
    throw new Error(`「${group.name}」のプリセット名を確定してください`);
  }
  const layerPaths = collection.items[0]?.base.map(layer => layer.path) ?? draft.emptyLayerPaths;
  if (!layerPaths) throw new Error(`「${group.name}」にプリセットを追加してください`);
  return parseCharacterProfile(JSON.stringify({
    format: CHARACTER_PROFILE_FORMAT, version: CHARACTER_PROFILE_VERSION,
    source: { path, fingerprint, layerPaths }, collection,
  }));
}

export async function verifyProfile(profile: CharacterProfile) {
  const { path } = profile.source;
  const result = await fetch("/api/psd", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, include_preview: false }),
  });
  if (!result.ok) throw new Error("元PSDまたはPNGフォルダを開けません。場所と内容を確認してください。");
  const { layers, fingerprint, source_kind } = await result.json() as {
    layers: Layer[]; fingerprint: string; source_kind?: "png_folder";
  };
  if (!matchesCharacterProfileSource(profile, path, fingerprint, layers)) {
    const label = source_kind === "png_folder" ? "PNGフォルダ" : "PSD";
    throw new Error(label + "の内容またはレイヤー構造が保存時と一致しません。編集内容は保持しています。");
  }
  validateCharacterProfileOpenTargets(profile, layers, source_kind === "png_folder");
}

function draftFromProfile(profile: CharacterProfile): PresetDraft {
  const { path, fingerprint, layerPaths } = profile.source;
  // Visibility is keyed by path. The PSD order, not the order of the
  // imported visibility rows, must survive re-export and preset reordering.
  const items = profile.collection.items.map(item => {
    const states = new Map(item.base.map(state => [state.path, state]));
    return { ...item, base: layerPaths.map(path => states.get(path)!) };
  });
  return {
    version: 2, path, fingerprint, collection: withDefaultBlinkTiming({ ...profile.collection, items }), nameDrafts: {},
    ...(!profile.collection.items.length && { emptyLayerPaths: layerPaths }),
  };
}

export function serializeLibrary(catalog: CharacterDraftCatalog): string {
  if (!catalog.groups.length) throw new Error("保存するキャラがありません");
  const characters = catalog.groups.map(group => ({
    id: group.id, name: group.name, profile: group.draft ? profileFromDraft(group) : null,
  }));
  const text = JSON.stringify({ format: FORMAT, version: 1, selectedId: catalog.selectedId, characters });
  if (new TextEncoder().encode(text).byteLength > LIBRARY_BYTES) throw new Error("JSONが大きすぎます");
  return text;
}

function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) {
    throw new Error("全キャラ設定JSONの形式が不正です");
  }
}

export async function readLibrary(file: File): Promise<CharacterDraftCatalog> {
  if (file.size > LIBRARY_BYTES) throw new Error("全キャラ設定JSONが大きすぎます");
  let data: unknown;
  try { data = JSON.parse(await file.text()); }
  catch { throw new Error("全キャラ設定JSONを解析できません"); }
  fields(data, ["format", "version", "selectedId", "characters"]);
  if (data.format !== FORMAT || data.version !== 1 || !Array.isArray(data.characters) ||
      !data.characters.length || data.characters.length > MAX_GROUPS || typeof data.selectedId !== "string") {
    throw new Error("全キャラ設定JSONの形式・バージョン・登録数が不正です");
  }
  const checks: { name: unknown; profile: CharacterProfile }[] = [];
  const groups = data.characters.map((entry: unknown) => {
    fields(entry, ["id", "name", "profile"]);
    const { id, name } = entry;
    if (entry.profile === null) return { id, name, draft: null };
    const profile = parseCharacterProfile(JSON.stringify(entry.profile));
    checks.push({ name, profile });
    return { id, name, draft: draftFromProfile(profile) };
  });
  // Validate the complete catalog before PSD I/O. Publish only after every check succeeds.
  const catalog = parseCharacterDraftCatalog(JSON.stringify({ version: 1, selectedId: data.selectedId, groups }));
  for (const { name, profile } of checks) {
    try { await verifyProfile(profile); }
    catch (error) { throw new Error(`「${name}」: ${error instanceof Error ? error.message : error}`); }
  }
  return catalog;
}
