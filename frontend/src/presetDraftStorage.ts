import { validatePngMotion } from "./pngMotion";
import type { Layer } from "./LayerTree";
import type { Presets } from "./presetModel";
import { AIUEO_KEYS, withDefaultBlinkTiming } from "./presetModel";
import { validMotionGroups } from "./motionGroups";
import { validatePsdChoices } from "./psdChoice";
import { validBlinkTiming } from "./blinkTiming";
import { validThumbnailView } from "./thumbnailView";

// Crash/reload recovery for this one browser and exact site origin only.
// Not the versioned, portable character-profile format in PRODUCT_SPEC §7.
const KEY = "tachie-motion.preset-draft.v2";

export type PresetDraft = {
  version: 2;
  path: string;
  fingerprint: string;
  collection: Presets;
  nameDrafts: Record<string, string>;
  emptyLayerPaths?: string[];
};

/** Optional isolated recovery store; the old single-character path uses the default. */
export type PresetDraftStore = {
  read: () => PresetDraft | null;
  write: (draft: PresetDraft) => void;
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readPresetDraft(): PresetDraft | null {
  const text = localStorage.getItem(KEY);
  if (text === null) return null;
  return parsePresetDraft(text);
}

/** Validate a stored draft without reading or changing browser storage. */
export function parsePresetDraft(text: string): PresetDraft {
  if (text.length > 2_000_000) throw new Error("保存済みプリセットのサイズが大きすぎます");
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error("保存済みプリセットの形式が壊れています"); }
  if (!object(value) || value.version !== 2
    || typeof value.path !== "string" || !value.path.trim()
    || typeof value.fingerprint !== "string" || !value.fingerprint
    || !object(value.collection) || !Array.isArray(value.collection.items)
    || !object(value.nameDrafts)) {
    throw new Error("保存済みプリセットの形式が不正です");
  }
  const collection = value.collection as unknown as Presets;
  if (collection.blinkTiming !== undefined && !validBlinkTiming(collection.blinkTiming)) {
    throw new Error("保存済み瞬き時間設定が不正です");
  }
  if (collection.motionGroups !== undefined) {
    const motion: unknown = collection.motionGroups;
    const validGroupPaths = (value: unknown) =>
      Array.isArray(value) && value.length <= 50_000 &&
      new Set(value).size === value.length &&
      value.every((path: unknown) =>
        typeof path === "string" && /^(0|[1-9][0-9]*)(\/(0|[1-9][0-9]*))*$/.test(path)
        && path.length <= 256);
    if (!object(motion) ||
        Object.keys(motion).some((key) => key !== "mouth" && key !== "eyes") ||
        !validGroupPaths(motion.mouth) ||
        (Object.hasOwn(motion, "eyes") && !validGroupPaths(motion.eyes))) {
      throw new Error("保存済み動作対象グループが不正です");
    }
  }
  if (typeof collection.defaultId !== "string" && collection.defaultId !== null) {
    throw new Error("既定プリセットのIDが不正です");
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of collection.items) {
    if (!object(item) || typeof item.id !== "string" || !item.id
      || Object.hasOwn(Object.prototype, item.id)
      || typeof item.name !== "string" || !item.name.trim()
      || !Array.isArray(item.base) || typeof item.blinkEnabled !== "boolean"
      || (item.mouthMotionEnabled !== undefined && typeof item.mouthMotionEnabled !== "boolean")
      || Object.hasOwn(item, "aiueoRestUsesBase")
      || (Object.hasOwn(item, "thumbnail") && !validThumbnailView(item.thumbnail))) {
      throw new Error("保存済みプリセットの内容が不正です");
    }
    const name = item.name.trim().normalize("NFC").toLocaleLowerCase();
    if (ids.has(item.id) || names.has(name)) {
      throw new Error("保存済みプリセットのIDまたは名前が重複しています");
    }
    ids.add(item.id);
    names.add(name);
    for (const layer of item.base) {
      if (!object(layer) || Object.keys(layer).length !== 2 ||
          typeof layer.path !== "string" || typeof layer.visible !== "boolean") {
        throw new Error("保存済みレイヤー設定が不正です");
      }
    }
  }
  // Stored edits must be safe to render after a reload, including aiueo
  // mappings that are not yet used for video export.
  for (const item of collection.items) {
    validatePngMotion(item);
    if (item.openMouth === undefined && item.aiueoMouth === undefined && item.eyes === undefined) continue;
    const basePaths = new Set(item.base.map((layer) => layer.path));
    const parseShape = (value: unknown): Set<string> => {
      if (!Array.isArray(value) || value.length > basePaths.size) {
        throw new Error("保存済み口形レイヤーが不正です");
      }
      const paths = new Set<string>();
      for (const layer of value) {
        if (!object(layer) || Object.keys(layer).length !== 2 ||
            typeof layer.path !== "string" || typeof layer.visible !== "boolean" ||
            !basePaths.has(layer.path) || paths.has(layer.path)) {
          throw new Error("保存済み口形レイヤーが不正です");
        }
        paths.add(layer.path);
      }
      return paths;
    };
    if (item.openMouth !== undefined) {
      const mouth: unknown = item.openMouth;
      if (!object(mouth)) throw new Error("保存済み口形設定が不正です");
      const closed = parseShape(mouth.closed);
      const opened = parseShape(mouth.opened);
      if (!closed.size || closed.size !== opened.size ||
          [...closed].some((path) => !opened.has(path)) ||
          !(mouth.opened as { visible: boolean }[]).some((entry) => entry.visible)) {
        throw new Error("保存済み口形の対象レイヤーまたは明示選択が不正です");
      }
    }
    if (item.aiueoMouth !== undefined) {
      const mouth: unknown = item.aiueoMouth;
      if (!object(mouth) || Object.keys(mouth).length !== AIUEO_KEYS.length ||
          AIUEO_KEYS.some((key) => !Object.hasOwn(mouth, key))) {
        throw new Error("保存済みaiueo口形設定が不正です");
      }
      let selected = false;
      for (const key of AIUEO_KEYS) {
        parseShape(mouth[key]);
        const entries = mouth[key] as { visible: boolean }[];
        if (entries.length && !entries.some((entry) => entry.visible)) {
          throw new Error("保存済み口形に明示選択がありません");
        }
        selected ||= entries.some((entry) => entry.visible);
      }
      if (!selected) throw new Error("保存済み口形に明示選択がありません");
    }
    if (item.eyes !== undefined) {
      const eyes: unknown = item.eyes;
      if (!object(eyes) || Object.keys(eyes).length !== 2 ||
          !Object.hasOwn(eyes, "opened") || !Object.hasOwn(eyes, "closed")) {
        throw new Error("保存済み瞬き設定が不正です");
      }
      parseShape(eyes.opened);
      parseShape(eyes.closed);
      if (!(eyes.closed as { visible: boolean }[]).some((entry) => entry.visible)) {
        throw new Error("保存済み閉じ目に明示選択がありません");
      }
    }
  }
  if (collection.defaultId !== null && !ids.has(collection.defaultId)) {
    throw new Error("既定プリセットが見つかりません");
  }
  for (const [id, draft] of Object.entries(value.nameDrafts)) {
    if (!ids.has(id) || typeof draft !== "string") {
      throw new Error("保存済みの名前編集が不正です");
    }
  }
  return value as unknown as PresetDraft;
}

/** An asynchronous PSD read must not rewrite another tab's newer draft. */
export class PresetDraftChangedError extends Error {
  constructor() {
    super("別のタブでプリセットが更新されました。最新の保存内容を守るため復元を中止しました。画面を再読み込みしてください。");
  }
}

/** The only tolerated change during async PSD validation is a newer blink
 * timing value. Never implicitly merge other fields from an older snapshot.
 */
function sameWithoutBlinkTiming(a: PresetDraft, b: PresetDraft): boolean {
  const withoutTiming = (draft: PresetDraft) => {
    const { blinkTiming: _timing, ...collection } = draft.collection;
    return JSON.stringify({ ...draft, collection });
  };
  return withoutTiming(a) === withoutTiming(b);
}

/** Called only after validating the original PSD snapshot. Re-read and
 * revalidate the latest storage data before migration or UI publication.
 * Rechecking at write time prevents overwriting known concurrent updates;
 * localStorage is not an atomic compare-and-swap across browser tabs.
 */
export function persistMissingBlinkTiming(
  draft: PresetDraft, fingerprint: string, layers: Layer[], store?: PresetDraftStore,
): PresetDraft {
  const latest = store ? store.read() : readPresetDraft();
  if (!latest || latest.path !== draft.path ||
      !matchesSource(latest, fingerprint, layers) ||
      !sameWithoutBlinkTiming(draft, latest)) {
    throw new PresetDraftChangedError();
  }

  // Another tab may already have saved an explicit value. Use it as-is.
  if (latest.collection.blinkTiming !== undefined) return latest;

  const collection = withDefaultBlinkTiming(latest.collection);
  const upgraded: PresetDraft = { ...latest, collection };
  // Verify that nothing changed between parsing and the final storage write.
  const expected = JSON.stringify(latest);
  if (store) {
    // The isolated store verifies its catalog generation before publishing.
    store.write(upgraded);
  } else {
    if (localStorage.getItem(KEY) !== expected) throw new PresetDraftChangedError();
    writePresetDraft(upgraded);
  }
  return upgraded;
}

export function matchesSource(draft: PresetDraft, fingerprint: string, layers: Layer[], pngFolder?: boolean): boolean {
  if (pngFolder === false && draft.collection.items.some(p => p.pngMotion)) return false;
  if (draft.fingerprint !== fingerprint) return false;
  const paths = new Set(layers.map((layer) => layer.path));
  if (paths.size !== layers.length) return false;
  const leafPaths = new Set(layers.filter((layer) => layer.kind !== "group")
    .map((layer) => layer.path));
  const sourceMatches = validMotionGroups(draft.collection, layers)
    && draft.collection.items.every((item) => {
      const savedPaths = new Set(item.base.map((layer) => layer.path));
      const openPathsValid = !item.openMouth ||
        [item.openMouth.closed, item.openMouth.opened].every((shape) =>
          shape.every(({ path }) => leafPaths.has(path)));
      const aiueoPathsValid = !item.aiueoMouth ||
        AIUEO_KEYS.every((key) => item.aiueoMouth![key].every(({ path }) =>
          leafPaths.has(path)));
      const eyePathsValid = !item.eyes ||
        [item.eyes.opened, item.eyes.closed].every((shape) =>
          shape.every(({ path }) => leafPaths.has(path)));
      return savedPaths.size === paths.size
        && item.base.length === paths.size
        && [...savedPaths].every((path) => paths.has(path))
        && openPathsValid && aiueoPathsValid && eyePathsValid;
    });
  if (!sourceMatches) return false;
  try {
    validatePsdChoices(draft.collection, layers);
    return true;
  } catch {
    // A corrupt draft stays in localStorage for explicit recovery;
    // never auto-normalize or render from conflicting saved layer states.
    return false;
  }
}

export function writePresetDraft(draft: PresetDraft): void {
  // Do not store base64 image data, PSD bytes, WAVs or exports.
  localStorage.setItem(KEY, JSON.stringify(draft));
}
