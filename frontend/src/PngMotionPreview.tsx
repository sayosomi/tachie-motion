import { useEffect, useState } from "react";
import type { Layer } from "./LayerTree";
import type { UnifiedPreset } from "./presetModel";
import type { ThumbnailView } from "./thumbnailView";
import PresetImagePreview from "./PresetImagePreview";
import { pngFrame, type PngMotion } from "./pngMotion";
import { renderLayerPreview, type PreviewSource } from "./renderLayerPreview";
import { PreviewSourceChangedError } from "./useBrowserPreview";

type Props = PreviewSource & {
  preset: UnifiedPreset;
  layers: Layer[];
  motion: PngMotion;
  image?: string;
  error?: string;
  onThumbnailSave: (view: ThumbnailView) => boolean;
};

export default function PngMotionPreview({
  preset, layers, motion, image, error, onThumbnailSave,
  browserRenderer, verifySource, sourcePath, fingerprint, sourceIdentity,
}: Props) {
  const [playing, setPlaying] = useState(false);
  const [frames, setFrames] = useState<string[]>();
  const [failed, setFailed] = useState("");
  const [index, setIndex] = useState(0);
  const { intervalMs, paths, kind } = motion;
  const { base } = preset;
  // Compose once per image on Play. Timing never waits on a network request.
  useEffect(() => {
    if (!playing || !image || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed("");
    setFrames(undefined);
    const source = { browserRenderer, verifySource, sourcePath, fingerprint, sourceIdentity };
    void (async () => {
      const images = [image];
      for (const path of paths.slice(1)) {
        const frame = await renderLayerPreview(source, pngFrame(base, paths, path), signal);
        if (signal.aborted) return;
        images.push(frame);
      }
      setFrames(images);
    })().catch(err => {
      if (signal.aborted || err instanceof PreviewSourceChangedError) return;
      setFailed(err instanceof Error ? err.message : String(err));
      setPlaying(false);
    });
    return () => controller.abort();
  }, [playing, image, error, base, paths, browserRenderer, verifySource, sourcePath, fingerprint, sourceIdentity]);

  useEffect(() => {
    if (!playing || !frames) return;
    let timer: number;
    const period = Math.max(1000 / 60, intervalMs);
    const start = performance.now();
    function tick() {
      const elapsed = performance.now() - start;
      const step = Math.floor(elapsed / period);
      setIndex((step + (kind === "talk" ? 1 : 0)) % paths.length);
      timer = window.setTimeout(tick, Math.ceil(period - elapsed % period));
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [playing, frames, intervalMs, kind, paths.length]);

  const current = playing && frames ? index : 0;
  const name = layers.find(layer => layer.path === paths[current])?.name;
  return <>
    <div className="png-player">
      <button type="button" className="primary" disabled={!image || !!error} onClick={() => {
        setPlaying(!playing);
        setFrames(undefined);
        setIndex(0);
      }}>{playing ? "停止" : kind === "talk" ? "発話中の動きを再生" : "ループ再生"}</button>
      <small>{playing && !frames ? "準備中…" : (current + 1) + " / " + paths.length + "　" + name}</small>
    </div>
    {failed && <p className="warning" role="alert">{failed}</p>}
    <PresetImagePreview showFocusControls={false} image={playing && frames ? frames[index] : image}
      alt={preset.name + " のプレビュー"} error={error} onThumbnailSave={playing ? undefined : onThumbnailSave} />
  </>;
}
