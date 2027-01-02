import type { Layer } from "./LayerTree";
import {
  appendPreset, availablePresetName, createPreset, type Presets, withDefaultBlinkTiming,
} from "./presetModel";

/** Seed one editable pose per PNG only on first import. Restores keep the saved layers. */
export function pngPresets(layers: Layer[]): Presets {
  let collection = withDefaultBlinkTiming({ items: [], defaultId: null });
  for (const image of layers) {
    const name = availablePresetName(collection, image.name.trim() || "PNG");
    const preset = createPreset(name, layers);
    preset.mouthMotionEnabled = false;
    preset.base = preset.base.map(({ path }) => ({ path, visible: path === image.path }));
    collection = appendPreset(collection, preset);
  }
  return collection;
}
