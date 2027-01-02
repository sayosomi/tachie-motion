import type { Layer } from "./LayerTree";
import type { Presets, UnifiedPreset, Visibility } from "./presetModel";

export type PngMotion = {
  kind: "loop" | "talk";
  paths: string[];
  intervalMs: number;
};

export function validatePngMotion(preset: UnifiedPreset) {
  if (!Object.hasOwn(preset, "pngMotion")) return;
  const motion = preset.pngMotion;
  const base = new Map(preset.base.map(s => [s.path, s.visible]));
  if (!motion || typeof motion !== "object" || Object.keys(motion).length !== 3
    || !["loop", "talk"].includes(motion.kind)
    || !Number.isInteger(motion.intervalMs) || motion.intervalMs < 1 || motion.intervalMs > 60000
    || !Array.isArray(motion.paths) || motion.paths.length < 2 || motion.paths.length > 200
    || (motion.kind === "talk" && motion.paths.length !== 2)
    || new Set(motion.paths).size !== motion.paths.length
    || motion.paths.some((path, i) => typeof path !== "string" || !/^(0|[1-9]\d{0,2})$/.test(path)
      || base.get(path) !== (i === 0))
    || preset.blinkEnabled || preset.mouthMotionEnabled !== (motion.kind === "talk")
    || preset.openMouth !== undefined || preset.aiueoMouth !== undefined || preset.eyes !== undefined) {
    throw new Error("PNGの切り替え設定が不正です。画像と切り替え間隔を確認してください。");
  }
}

function numbered(name: string) {
  return /^(.*?)(\d+)$/.exec(name.normalize("NFKC").trim());
}

/** Suggest an ordered series once, leaving subsequent manual choices intact. */
export function suggestMotion(kind: PngMotion["kind"], preset: UnifiedPreset, layers: Layer[]): PngMotion {
  const old = preset.pngMotion;
  const visible = new Set(preset.base.filter(s => s.visible).map(s => s.path));
  const first = old?.paths[0] ?? layers.find(l => visible.has(l.path))?.path ?? layers[0].path;
  const match = numbered(layers.find(l => l.path === first)!.name);
  const series = match ? layers.flatMap(layer => {
    const other = numbered(layer.name);
    return other && other[1] === match[1] ? [{ path: layer.path, n: Number(other[2]) }] : [];
  }).sort((a,b) => a.n - b.n).map(entry => entry.path) : [];
  const start = series.indexOf(first);
  let paths = start < 0 ? [] : [...series.slice(start), ...series.slice(0, start)];
  if (kind === "talk" && old) paths = old.paths;
  if (paths.length < 2) {
    const second = layers.find(l => l.path !== first && !visible.has(l.path)) ?? layers.find(l => l.path !== first)!;
    paths = old?.paths ?? [first, second.path];
  }
  return { kind, paths: kind === "talk" ? paths.slice(0, 2) : paths,
    intervalMs: old?.intervalMs ?? (kind === "talk" ? 160 : 200) };
}

export function pngFrame(base: Visibility[], paths: string[], selected: string) {
  const targets = new Set(paths);
  return base.map(layer => targets.has(layer.path)
    ? { path: layer.path, visible: layer.path === selected } : layer);
}

export function setPngMotion(current: Presets, id: string, motion?: PngMotion): Presets {
  return { ...current, items: current.items.map(item => {
    if (item.id !== id) return item;
    const { pngMotion: old, ...preset } = item;
    if (!motion) return { ...preset, mouthMotionEnabled: false };
    if (old?.paths === motion.paths && old.kind === motion.kind) return { ...item, pngMotion: motion };
    const targets = [...(old?.paths ?? []), ...motion.paths];
    return { ...preset, pngMotion: motion, mouthMotionEnabled: motion.kind === "talk",
      base: pngFrame(item.base, targets, motion.paths[0]) };
  }) };
}
