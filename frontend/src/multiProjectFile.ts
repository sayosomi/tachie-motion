import { assertPlacement } from "./timelinePlacement";
import { parseCharacterProfile, type CharacterProfile } from "./characterProfile";
import { validateBatchNaming, type BatchNaming } from "./nameTemplate";
import { assertPresetChangePoints, type PresetChangePoint } from "./presetChangePoints";
import { PROJECT_FORMAT } from "./projectFile";
import type { Fps, LipMode, WavData } from "./utteranceItems";

/**
 * Multi-character production project v5 data contract (Issue #67, D34).
 * Legacy v4 is unsupported in this workflow; no import or migration path.
 * The existing single-character editor remains a separate implementation.
 */
export const NEXT_PROJECT_VERSION = 5;
export const MAX_NEXT_PROJECT_BYTES = 16_000_000;
const MAX_WAVS = 2000;
const MAX_CHARACTERS = 16;
const MAX_PATH_LENGTH = 8192;

export type SharedProjectWav = {
  id: string;
  wavPath: string;
  wav: WavData;
  /** Absolute frame on the imported timeline, relative to its origin. */
  timelineStart?: number;
  /** Original WAV in/out, expressed in the imported timeline's frames. */
  sourceRange?: { start: number; duration: number; rate: Fps };
  /** Fixed Resolve gain for this occurrence, independent of the source WAV. */
  clipVolumeDb?: number;
  speakerId: string | null;
  /** Preserve deliberate speaker selections across later automatic inference. */
  speakerManual: boolean;
  waitAfter: boolean;
  /** null inherits the project-wide seconds. */
  waitSecondsOverride: string | null;
};

export type CharacterWavAnimation = {
  wavId: string;
  presetId: string;
  presetChanges: PresetChangePoint[];
  /** null resolves automatically; explicit choices survive listener periods. */
  lipModeOverride: LipMode | null;
};

export type CharacterWaitOverride = { wavId: string; presetId: string };

export type ProductionCharacter = {
  id: string;
  name: string;
  profile: CharacterProfile;
  animations: CharacterWavAnimation[];
  /** null inherits the character default for the independent opening interval. */
  openingWaitPresetId: string | null;
  waitOverrides: CharacterWaitOverride[];
};

export type ProductionNaming = Omit<BatchNaming, "characterName" | "outputDir">;
export type ExportResolution = "original" | "half" | "quarter";
export type OpeningWait = { enabled: boolean; secondsOverride: string | null };

export type NextProjectFile = {
  format: typeof PROJECT_FORMAT;
  version: typeof NEXT_PROJECT_VERSION;
  fps: Fps;
  /** Exact nonnegative decimal seconds, not a floating-point frame count. */
  waitSeconds: string;
  /** Both MOV and wait PNG use the same scale; PSD and thumbnails do not. */
  exportResolution: ExportResolution;
  openingWait: OpeningWait;
  /** Array position is the current order; every reference uses the stable ID. */
  wavs: SharedProjectWav[];
  characters: ProductionCharacter[];
  selectedWavId: string | null;
  naming: ProductionNaming;
  outputDir?: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fields(value: unknown, required: readonly string[]): asserts value is Record<string, unknown> {
  if (!record(value) ||
      required.some((key) => !Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key))) {
    throw new Error("制作プロジェクトJSONの項目が不正です");
  }
}

function stableId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    value.trim().length > 0 && !Object.hasOwn(Object.prototype, value) &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function absolutePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= MAX_PATH_LENGTH && !value.includes("\0") &&
    (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\"));
}

function assertWavData(value: unknown): asserts value is WavData {
  fields(value, ["samples", "sample_rate", "duration_seconds", "source_identity"]);
  if (!Number.isSafeInteger(value.samples) || (value.samples as number) < 1 ||
      !Number.isSafeInteger(value.sample_rate) || (value.sample_rate as number) < 1 ||
      typeof value.duration_seconds !== "number" || !Number.isFinite(value.duration_seconds) ||
      Math.abs(value.duration_seconds - (value.samples as number) / (value.sample_rate as number)) > 0.001 ||
      typeof value.source_identity !== "string" ||
      !/^[0-9]+(:[0-9]+){4}$/.test(value.source_identity)) {
    throw new Error("制作プロジェクトJSONのWAV参照情報が不正です");
  }
}

/** Decimal string permits exact frame rounding by a later integer/rational renderer. */
function assertWaitSeconds(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(value)) {
    throw new Error("共通待機秒数が不正です");
  }
  const [integer, fraction = ""] = value.split(".");
  if (BigInt(integer) > 3600n || (BigInt(integer) === 3600n && /[1-9]/.test(fraction))) {
    throw new Error("共通待機秒数が上限を超えています");
  }
}

function assertNaming(value: unknown): asserts value is ProductionNaming {
  fields(value, ["projectName", "movTemplate", "otioTemplate"]);
  validateBatchNaming({ ...value, characterName: "character", outputDir: "" });
}

function assertProject(value: unknown): asserts value is NextProjectFile {
  // Check the discriminant before shape validation so actual legacy v4 files
  // receive a clear unsupported-version error rather than a generic field error.
  if (!record(value) || value.format !== PROJECT_FORMAT ||
      value.version !== NEXT_PROJECT_VERSION) {
    throw new Error("未対応の制作プロジェクトJSON形式・バージョンです");
  }
  fields(value, ["format", "version", "fps", "waitSeconds", "exportResolution",
    "openingWait", "wavs", "characters", "selectedWavId", "naming",
    ...(Object.hasOwn(value, "outputDir") ? ["outputDir"] : [])]);
  if (Object.hasOwn(value, "outputDir") && value.outputDir !== "" && !absolutePath(value.outputDir)) {
    throw new Error("書き出し先にはフォルダの絶対パスを指定してください");
  }
  if (value.fps !== 24 && value.fps !== 30 && value.fps !== 60) {
    throw new Error("プロジェクト共通FPSが不正です");
  }
  assertWaitSeconds(value.waitSeconds);
  if (!["original", "half", "quarter"].includes(value.exportResolution as string)) {
    throw new Error("書き出し解像度が不正です");
  }
  fields(value.openingWait, ["enabled", "secondsOverride"]);
  if (typeof value.openingWait.enabled !== "boolean" ||
      (!value.openingWait.enabled && value.openingWait.secondsOverride !== null)) {
    throw new Error("冒頭のセリフ間隔が不正です");
  }
  if (value.openingWait.secondsOverride !== null) {
    assertWaitSeconds(value.openingWait.secondsOverride);
  }
  assertNaming(value.naming);
  if (!Array.isArray(value.wavs) || value.wavs.length > MAX_WAVS ||
      !Array.isArray(value.characters) || value.characters.length > MAX_CHARACTERS) {
    throw new Error("制作プロジェクトのWAV数・キャラクター数が不正です");
  }

  const wavIds = new Set<string>();
  for (const raw of value.wavs) {
    fields(raw, ["id", "wavPath", "wav", "speakerId", "speakerManual",
      "waitAfter", "waitSecondsOverride",
      ...(record(raw) && Object.hasOwn(raw, "timelineStart") ? ["timelineStart"] : []),
      ...(record(raw) && Object.hasOwn(raw, "clipVolumeDb") ? ["clipVolumeDb"] : []),
      ...(record(raw) && Object.hasOwn(raw, "sourceRange") ? ["sourceRange"] : [])]);
    if (!stableId(raw.id) || wavIds.has(raw.id) || !absolutePath(raw.wavPath) ||
        typeof raw.speakerManual !== "boolean" ||
        typeof raw.waitAfter !== "boolean" ||
        (!raw.waitAfter && raw.waitSecondsOverride !== null) ||
        (raw.speakerId !== null && !stableId(raw.speakerId))) {
      throw new Error("共通WAVのID・参照・待機設定が不正です");
    }
    assertWavData(raw.wav);
    if (Object.hasOwn(raw, "clipVolumeDb") &&
        (typeof raw.clipVolumeDb !== "number" || !Number.isFinite(raw.clipVolumeDb) ||
          raw.clipVolumeDb < -100 || raw.clipVolumeDb > 30)) {
      throw new Error("クリップ音量は −100 ～ +30 dB の数値で指定してください。");
    }
    if (Object.hasOwn(raw, "sourceRange")) {
      fields(raw.sourceRange, ["start", "duration", "rate"]);
      const { start, duration, rate } = raw.sourceRange;
      if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
          typeof duration !== "number" || !Number.isSafeInteger(duration) || duration <= 0 ||
          (rate !== 24 && rate !== 30 && rate !== 60)) {
        throw new Error("WAVの使用範囲が不正です");
      }
      const samples = BigInt(raw.wav.samples), hz = BigInt(raw.wav.sample_rate);
      const end = BigInt(start) + BigInt(duration);
      const frames = (samples * BigInt(value.fps) + hz - 1n) / hz;
      if (BigInt(start) * hz >= samples * BigInt(rate) || end * hz >= samples * BigInt(rate) + hz ||
          end * BigInt(value.fps) > frames * BigInt(rate)) {
        throw new Error("WAVの使用範囲が素材の長さを超えています");
      }
    }
    if (raw.waitSecondsOverride !== null) assertWaitSeconds(raw.waitSecondsOverride);
    wavIds.add(raw.id);
  }

  const wavById = new Map((value.wavs as SharedProjectWav[]).map((wav) => [wav.id, wav]));
  const characterIds = new Set<string>();
  const names = new Set<string>();
  for (const raw of value.characters) {
    fields(raw, ["id", "name", "profile", "animations",
      "openingWaitPresetId", "waitOverrides"]);
    if (!stableId(raw.id) || characterIds.has(raw.id) ||
        typeof raw.name !== "string" || !raw.name.trim() ||
        raw.name.length > 256 ||
        !Array.isArray(raw.animations) || !Array.isArray(raw.waitOverrides)) {
      throw new Error("キャラクターのID・名前・設定が不正です");
    }
    // The exported filename's character token must be safe and unambiguous.
    const naming = { ...(value.naming as ProductionNaming), characterName: raw.name, outputDir: "" };
    validateBatchNaming(naming);
    const nameKey = raw.name.trim().normalize("NFC").toLocaleLowerCase();
    if (names.has(nameKey)) throw new Error("重複したキャラクター名があります");
    names.add(nameKey);
    characterIds.add(raw.id);

    const profile = parseCharacterProfile(JSON.stringify(raw.profile));
    if (!absolutePath(profile.source.path)) {
      throw new Error("キャラクターのPSD参照パスが不正です");
    }
    const presetIds = new Set(profile.collection.items.map((preset) => preset.id));
    if (raw.openingWaitPresetId !== null &&
        (typeof raw.openingWaitPresetId !== "string" ||
          !presetIds.has(raw.openingWaitPresetId) || !value.openingWait.enabled)) {
      throw new Error("冒頭の待機プリセット参照が不正です");
    }
    if (raw.animations.length !== wavIds.size || raw.waitOverrides.length > wavIds.size) {
      throw new Error("キャラクターのWAV設定件数が不正です");
    }
    const editedWavs = new Set<string>();
    for (const animation of raw.animations) {
      fields(animation, ["wavId", "presetId", "presetChanges", "lipModeOverride"]);
      if (!stableId(animation.wavId) || !wavIds.has(animation.wavId) ||
          editedWavs.has(animation.wavId) ||
          typeof animation.presetId !== "string" ||
          !presetIds.has(animation.presetId) ||
          (animation.lipModeOverride !== null &&
            !["none", "open", "aiueo"].includes(animation.lipModeOverride as string))) {
        throw new Error("キャラクターのWAV設定・プリセット参照が不正です");
      }
      const wav = wavById.get(animation.wavId)!;
      // Listener output uses none; retain its manually selected mode in storage.
      assertPresetChangePoints(animation.presetChanges, wav.wav.samples, presetIds);
      editedWavs.add(animation.wavId);
    }

    const overrideWavs = new Set<string>();
    for (const entry of raw.waitOverrides) {
      fields(entry, ["wavId", "presetId"]);
      if (!stableId(entry.wavId) || overrideWavs.has(entry.wavId) ||
          !wavIds.has(entry.wavId) || typeof entry.presetId !== "string" ||
          !presetIds.has(entry.presetId) ||
          !wavById.get(entry.wavId)?.waitAfter) {
        throw new Error("待機プリセットoverrideの参照が不正です");
      }
      overrideWavs.add(entry.wavId);
    }
    if ((value.openingWait.enabled ||
        (value.wavs as SharedProjectWav[]).some((wav) => wav.waitAfter)) &&
        !profile.collection.defaultId) {
      throw new Error("待機用の既定プリセットが見つかりません");
    }
  }
  for (const wav of value.wavs as SharedProjectWav[]) {
    if (wav.speakerId !== null && !characterIds.has(wav.speakerId)) {
      throw new Error("共通WAVの話者参照先が見つかりません");
    }
  }
  assertPlacement(value as unknown as NextProjectFile);
  if (value.selectedWavId !== null &&
      (typeof value.selectedWavId !== "string" || !wavIds.has(value.selectedWavId))) {
    throw new Error("制作プロジェクトの選択WAV参照が不正です");
  }
}

/** Validation does not sort, migrate, repair or modify the supplied data. */
export function parseNextProjectFile(text: string): NextProjectFile {
  if (new TextEncoder().encode(text).byteLength > MAX_NEXT_PROJECT_BYTES) {
    throw new Error("制作プロジェクトJSONが大きすぎます");
  }
  let value: unknown;
  try { value = JSON.parse(text) as unknown; }
  catch { throw new Error("制作プロジェクトJSONを解析できません"); }
  assertProject(value);
  return value;
}

function projectJsonText(value: NextProjectFile) {
  return JSON.stringify(value, null, 2) + "\n";
}

export function fitsProjectFile(value: NextProjectFile): boolean {
  return new TextEncoder().encode(projectJsonText(value)).byteLength <= MAX_NEXT_PROJECT_BYTES;
}

/** No media bytes, prior render history or browser UI drafts enter the project file. */
export function serializeNextProjectFile(value: NextProjectFile): string {
  const text = projectJsonText(value);
  return JSON.stringify(parseNextProjectFile(text), null, 2) + "\n";
}

/** null denotes the opening interval, while the final WAV's wait is the ending. */
export function resolveWaitPreset(
  project: NextProjectFile, characterId: string, wavId: string | null,
): string | null {
  const character = project.characters.find((entry) => entry.id === characterId);
  if (!character) throw new Error("待機のキャラクターが見つかりません");
  if (wavId === null) {
    return project.openingWait.enabled ?
      character.openingWaitPresetId ?? character.profile.collection.defaultId : null;
  }
  const wav = project.wavs.find((entry) => entry.id === wavId);
  if (!wav) throw new Error("待機のWAVが見つかりません");
  if (!wav.waitAfter) return null;
  return character.waitOverrides.find((entry) => entry.wavId === wavId)?.presetId ??
    character.profile.collection.defaultId;
}

/** One common interval setting; override follows the WAV's ID, never its row index. */
export function resolveWaitSeconds(
  project: NextProjectFile, wavId: string | null,
): string | null {
  if (wavId === null) {
    return project.openingWait.enabled ?
      project.openingWait.secondsOverride ?? project.waitSeconds : null;
  }
  const wav = project.wavs.find((entry) => entry.id === wavId);
  if (!wav) throw new Error("待機のWAVが見つかりません");
  return wav.waitAfter ? wav.waitSecondsOverride ?? project.waitSeconds : null;
}

/** PNG speech runs on a phrase clock. Only PSD lip modes consult LAB. */
export function resolveEffectiveLipMode(
  project: NextProjectFile, characterId: string, wavId: string, validLab: boolean,
): LipMode | "talk" {
  const wav = project.wavs.find((entry) => entry.id === wavId);
  const character = project.characters.find((entry) => entry.id === characterId);
  const animation = character?.animations.find((entry) => entry.wavId === wavId);
  if (!wav || !character || !animation) throw new Error("WAV×キャラ参照が見つかりません");
  if (wav.speakerId !== characterId) return "none";
  const presets = character.profile.collection.items;
  const used = new Set([animation.presetId, ...animation.presetChanges.map(p => p.presetId)]);
  const active = presets.filter(p => used.has(p.id));
  if (animation.lipModeOverride === "none" || active.every(p => p.mouthMotionEnabled === false)) return "none";
  if (active.some(p => p.pngMotion?.kind === "talk")) {
    if (animation.lipModeOverride === "aiueo") throw new Error("PNGのおしゃべりにaiueoは使えません。");
    return "talk";
  }
  return animation.lipModeOverride ?? (validLab ? "aiueo" : "open");
}

/** Reordering never transfers animation, speaker or waiting overrides to another WAV. */
export function reorderProjectWavs(
  project: NextProjectFile, sourceId: string, targetId: string, after: boolean,
): NextProjectFile {
  if (sourceId === targetId) return project;
  const original = project.wavs.findIndex((entry) => entry.id === sourceId);
  if (original < 0 || !project.wavs.some((entry) => entry.id === targetId)) return project;
  const wavs = [...project.wavs];
  const [moving] = wavs.splice(original, 1);
  const target = wavs.findIndex((entry) => entry.id === targetId);
  wavs.splice(target + (after ? 1 : 0), 0, moving);
  return { ...project, wavs };
}
