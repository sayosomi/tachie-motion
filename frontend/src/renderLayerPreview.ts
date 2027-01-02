import type { Visibility } from "./presetModel";
import { PreviewSourceChangedError, type BrowserPreviewRenderer } from "./useBrowserPreview";

export type PreviewSource = {
  sourcePath: string;
  fingerprint: string;
  sourceIdentity: string;
  verifySource: () => Promise<void>;
  browserRenderer?: BrowserPreviewRenderer | null;
};

/** Only an ordinary Canvas failure can fall back to server composition. */
export async function renderLayerPreview(
  source: PreviewSource, layers: Visibility[], signal: AbortSignal,
): Promise<string> {
  if (source.browserRenderer) {
    try { return await source.browserRenderer.render(layers); }
    catch (error) {
      if (signal.aborted || error instanceof PreviewSourceChangedError) throw error;
    }
  }
  await source.verifySource();
  signal.throwIfAborted();
  const response = await fetch("/api/preset-preview", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      path: source.sourcePath, fingerprint: source.fingerprint,
      source_identity: source.sourceIdentity, layers,
    }),
  });
  const result = await response.json() as { preview?: string; detail?: string };
  if (!response.ok) throw new Error(result.detail || "プレビューを取得できません");
  if (!result.preview) throw new Error("プレビューが空です");
  return result.preview;
}
